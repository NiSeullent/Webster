package db_test

import (
	"context"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"webster/server/internal/platform/db"
	"webster/server/internal/testkit"
	"webster/server/migrations"
)

// TestMigrations applies every migration to an empty database (server-modules.md §8.3), checks idempotency,
// status, concurrency safety and checksum verification.
func TestMigrations(t *testing.T) {
	ctx := context.Background()
	url := testkit.EmptyDatabase(t)
	d, err := db.Open(ctx, url, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	all, err := db.LoadMigrations(migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) < 15 || all[0].Version != 1 {
		t.Fatalf("unexpected migration set: %d files", len(all))
	}
	st, err := db.Status(ctx, d.Pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range st {
		if s.Applied {
			t.Fatal("fresh database reports applied migrations")
		}
	}

	// Two runners at once: the advisory lock serialises them and each file applies exactly once.
	var wg sync.WaitGroup
	results := make([][]int, 2)
	errs := make([]error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], errs[i] = db.Migrate(ctx, d.Pool, migrations.FS)
		}(i)
	}
	wg.Wait()
	if errs[0] != nil || errs[1] != nil {
		t.Fatal(errs)
	}
	if len(results[0])+len(results[1]) != len(all) {
		t.Fatalf("applied %d+%d, want %d", len(results[0]), len(results[1]), len(all))
	}
	again, err := db.Migrate(ctx, d.Pool, migrations.FS)
	if err != nil || len(again) != 0 {
		t.Fatalf("second run applied %v (%v)", again, err)
	}
	var tables int
	_ = d.Pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'`).Scan(&tables)
	if tables < 75 {
		t.Fatalf("only %d tables", tables)
	}
	st, _ = db.Status(ctx, d.Pool, migrations.FS)
	for _, s := range st {
		if !s.Applied || s.ChecksumMismatch {
			t.Fatalf("status %+v", s)
		}
	}

	// An edited merged migration is detected and blocks further migrations.
	if _, err := d.Pool.Exec(ctx, `UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE version = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Migrate(ctx, d.Pool, migrations.FS); err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("checksum drift not detected: %v", err)
	}
	st, _ = db.Status(ctx, d.Pool, migrations.FS)
	if !st[0].ChecksumMismatch {
		t.Fatal("status does not report the mismatch")
	}
}

func TestMigrationFailureRollsBack(t *testing.T) {
	ctx := context.Background()
	url := testkit.EmptyDatabase(t)
	d, err := db.Open(ctx, url, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	fsys := fstest.MapFS{
		"0001_ok.sql":     {Data: []byte(`CREATE TABLE a (id int);`)},
		"0002_broken.sql": {Data: []byte(`CREATE TABLE b (id int); SELECT no_such_function();`)},
		"README.md":       {Data: []byte(`ignored`)},
	}
	applied, err := db.Migrate(ctx, d.Pool, fsys)
	if err == nil || len(applied) != 1 || !strings.Contains(err.Error(), "0002_broken.sql") {
		t.Fatalf("applied %v err %v", applied, err)
	}
	var exists bool
	_ = d.Pool.QueryRow(ctx, `SELECT to_regclass('b') IS NOT NULL`).Scan(&exists)
	if exists {
		t.Fatal("failed migration was not rolled back")
	}
	if _, err := db.LoadMigrations(fstest.MapFS{"0001_a.sql": {}, "0001_b.sql": {}}); err == nil {
		t.Fatal("duplicate versions accepted")
	}
}
