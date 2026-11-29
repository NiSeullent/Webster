package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Migration is one embedded SQL file `NNNN_name.sql`.
type Migration struct {
	Version  int
	Name     string // file name
	SQL      string
	Checksum string // sha256 hex of the file bytes
}

// MigrationStatus describes a migration's state in a database.
type MigrationStatus struct {
	Migration
	Applied   bool
	AppliedAt time.Time
	// ChecksumMismatch is set when the applied checksum differs from the embedded file (a merged migration was edited).
	ChecksumMismatch bool
	AppliedChecksum  string
}

var migrationName = regexp.MustCompile(`^(\d{4})_[a-z0-9_]+\.sql$`)

// LoadMigrations reads and orders the migrations in fsys (non-matching files are ignored).
func LoadMigrations(fsys fs.FS) ([]Migration, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, err
	}
	var out []Migration
	seen := map[int]string{}
	for _, e := range entries {
		m := migrationName.FindStringSubmatch(e.Name())
		if e.IsDir() || m == nil {
			continue
		}
		v, _ := strconv.Atoi(m[1])
		if prev, dup := seen[v]; dup {
			return nil, fmt.Errorf("migrate: duplicate version %04d (%s, %s)", v, prev, e.Name())
		}
		seen[v] = e.Name()
		b, err := fs.ReadFile(fsys, e.Name())
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(b)
		out = append(out, Migration{Version: v, Name: e.Name(), SQL: string(b), Checksum: hex.EncodeToString(sum[:])})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version < out[j].Version })
	return out, nil
}

const migrationsDDL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version     integer PRIMARY KEY,
  name        text NOT NULL,
  checksum    text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  duration_ms integer NOT NULL DEFAULT 0
)`

// migrateLockKey is the advisory lock that serialises concurrent runners (several replicas starting at once).
const migrateLockKey = int64(0x7765627374657201) // "webster\x01"

// Migrate applies all pending migrations in order, each in its own transaction, under a session advisory lock.
// It refuses to run when an applied migration's checksum differs from the embedded file. It returns the applied
// versions.
func Migrate(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) ([]int, error) {
	migs, err := LoadMigrations(fsys)
	if err != nil {
		return nil, err
	}
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return nil, fmt.Errorf("migrate: acquire: %w", err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `SELECT pg_advisory_lock($1)`, migrateLockKey); err != nil {
		return nil, fmt.Errorf("migrate: lock: %w", err)
	}
	defer conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1)`, migrateLockKey) //nolint:errcheck
	if _, err := conn.Exec(ctx, migrationsDDL); err != nil {
		return nil, fmt.Errorf("migrate: schema_migrations: %w", err)
	}
	applied, err := appliedMigrations(ctx, conn)
	if err != nil {
		return nil, err
	}
	for _, m := range migs {
		if a, ok := applied[m.Version]; ok && a.checksum != m.Checksum {
			return nil, fmt.Errorf("migrate: checksum mismatch for applied migration %s (database %s…, file %s…); "+
				"merged migrations must never be edited — add a new migration instead", m.Name, a.checksum[:12], m.Checksum[:12])
		}
	}
	var done []int
	for _, m := range migs {
		if _, ok := applied[m.Version]; ok {
			continue
		}
		start := time.Now()
		err := pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, m.SQL); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `INSERT INTO schema_migrations (version, name, checksum, duration_ms) VALUES ($1,$2,$3,$4)`,
				m.Version, m.Name, m.Checksum, time.Since(start).Milliseconds())
			return err
		})
		if err != nil {
			return done, fmt.Errorf("migrate: %s: %w", m.Name, err)
		}
		done = append(done, m.Version)
	}
	return done, nil
}

// Status lists every embedded migration with its applied state, plus applied versions unknown to this binary
// (reported with Name "(unknown)" — a newer binary migrated this database).
func Status(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) ([]MigrationStatus, error) {
	migs, err := LoadMigrations(fsys)
	if err != nil {
		return nil, err
	}
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer conn.Release()
	var exists bool
	if err := conn.QueryRow(ctx, `SELECT to_regclass('schema_migrations') IS NOT NULL`).Scan(&exists); err != nil {
		return nil, err
	}
	applied := map[int]appliedRow{}
	if exists {
		if applied, err = appliedMigrations(ctx, conn); err != nil {
			return nil, err
		}
	}
	var out []MigrationStatus
	known := map[int]bool{}
	for _, m := range migs {
		known[m.Version] = true
		s := MigrationStatus{Migration: m}
		if a, ok := applied[m.Version]; ok {
			s.Applied, s.AppliedAt, s.AppliedChecksum = true, a.at, a.checksum
			s.ChecksumMismatch = a.checksum != m.Checksum
		}
		out = append(out, s)
	}
	for v, a := range applied {
		if !known[v] {
			out = append(out, MigrationStatus{Migration: Migration{Version: v, Name: a.name + " (unknown to this binary)"},
				Applied: true, AppliedAt: a.at, AppliedChecksum: a.checksum})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version < out[j].Version })
	return out, nil
}

type appliedRow struct {
	name, checksum string
	at             time.Time
}

func appliedMigrations(ctx context.Context, q Querier) (map[int]appliedRow, error) {
	rows, err := q.Query(ctx, `SELECT version, name, checksum, applied_at FROM schema_migrations`)
	if err != nil {
		return nil, fmt.Errorf("migrate: read schema_migrations: %w", err)
	}
	defer rows.Close()
	out := map[int]appliedRow{}
	for rows.Next() {
		var v int
		var a appliedRow
		if err := rows.Scan(&v, &a.name, &a.checksum, &a.at); err != nil {
			return nil, err
		}
		out[v] = a
	}
	return out, rows.Err()
}
