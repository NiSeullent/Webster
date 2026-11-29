package testkit

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
	"webster/server/migrations"
)

// Infrastructure defaults: the shared dev compose (brief §7). Every value can be overridden with the env vars
// documented in server/README.md.
func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// agentNS is the agent namespace (WEBSTER_NAMESPACE, e.g. "a04"); test resources are prefixed with it so parallel
// agents on one host never collide.
func agentNS() string {
	ns := strings.ToLower(envOr("WEBSTER_NAMESPACE", envOr("WEBSTER_TEST_NAMESPACE", "test")))
	if len(ns) > 8 {
		ns = ns[:8]
	}
	return ns
}

var agentNum = regexp.MustCompile(`^a(\d{2})$`)

func valkeyURL() string {
	if v := os.Getenv("WEBSTER_TEST_VALKEY_URL"); v != "" {
		return v
	}
	dbIndex := 15
	if m := agentNum.FindStringSubmatch(agentNS()); m != nil {
		dbIndex, _ = strconv.Atoi(m[1])
	}
	return fmt.Sprintf("redis://%s/%d", envOr("WEBSTER_TEST_VALKEY_ADDR", "localhost:6379"), dbIndex)
}

func adminURL() string {
	return envOr("WEBSTER_TEST_PG_URL", "postgres://webster:webster@localhost:5432/webster?sslmode=disable")
}

func dbURL(name string) string {
	u, err := url.Parse(adminURL())
	if err != nil {
		panic(err)
	}
	u.Path = "/" + name
	return u.String()
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// migrationsHash identifies the schema; a new migration produces a new template database.
func migrationsHash() (string, error) {
	migs, err := db.LoadMigrations(migrations.FS)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	for _, m := range migs {
		h.Write([]byte(m.Name + ":" + m.Checksum + "\n"))
	}
	return hex.EncodeToString(h.Sum(nil))[:10], nil
}

func quoteIdent(s string) string { return pgx.Identifier{s}.Sanitize() }

// likePrefix escapes LIKE metacharacters (notably "_") and appends "%".
func likePrefix(s string) string {
	return strings.NewReplacer(`\`, `\\`, "_", `\_`, "%", `\%`).Replace(s) + "%"
}

// ensureTemplate creates (once per schema version) a template database with every migration applied.
func ensureTemplate(ctx context.Context) (string, error) {
	sum, err := migrationsHash()
	if err != nil {
		return "", err
	}
	tpl := fmt.Sprintf("webster_%s_tpl_%s", agentNS(), sum)
	admin, err := pgx.Connect(ctx, adminURL())
	if err != nil {
		return "", fmt.Errorf("testkit: connect admin db (%s): %w", adminURL(), err)
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, `SELECT pg_advisory_lock(hashtext($1))`, "testkit-template:"+tpl); err != nil {
		return "", err
	}
	defer admin.Exec(context.Background(), `SELECT pg_advisory_unlock(hashtext($1))`, "testkit-template:"+tpl) //nolint:errcheck
	var exists bool
	if err := admin.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)`, tpl).Scan(&exists); err != nil {
		return "", err
	}
	if exists {
		return tpl, nil
	}
	building := tpl + "_b" + randHex(2)
	if _, err := admin.Exec(ctx, `CREATE DATABASE `+quoteIdent(building)); err != nil {
		return "", err
	}
	d, err := db.Open(ctx, dbURL(building), 2)
	if err != nil {
		return "", err
	}
	_, merr := db.Migrate(ctx, d.Pool, migrations.FS)
	d.Close()
	if merr != nil {
		_, _ = admin.Exec(ctx, `DROP DATABASE IF EXISTS `+quoteIdent(building)+` WITH (FORCE)`)
		return "", fmt.Errorf("testkit: migrate template: %w", merr)
	}
	if _, err := admin.Exec(ctx, `ALTER DATABASE `+quoteIdent(building)+` RENAME TO `+quoteIdent(tpl)); err != nil {
		return "", err
	}
	// Drop templates of older schema versions of this namespace.
	rows, err := admin.Query(ctx, `SELECT datname FROM pg_database WHERE datname LIKE $1 AND datname <> $2`,
		likePrefix(fmt.Sprintf("webster_%s_tpl_", agentNS())), tpl)
	if err == nil {
		old, _ := pgx.CollectRows(rows, pgx.RowTo[string])
		for _, o := range old {
			_, _ = admin.Exec(ctx, `DROP DATABASE IF EXISTS `+quoteIdent(o)+` WITH (FORCE)`)
		}
	}
	return tpl, nil
}

// createPackageDB clones the template into a fresh database for this test binary.
func createPackageDB(ctx context.Context, pkg string) (string, error) {
	tpl, err := ensureTemplate(ctx)
	if err != nil {
		return "", err
	}
	admin, err := pgx.Connect(ctx, adminURL())
	if err != nil {
		return "", err
	}
	defer admin.Close(ctx)
	dropStale(ctx, admin)
	pkg = regexp.MustCompile(`[^a-z0-9]`).ReplaceAllString(strings.ToLower(pkg), "")
	if len(pkg) > 16 {
		pkg = pkg[:16]
	}
	name := fmt.Sprintf("webster_%s_t_%s_%s_%s", agentNS(), pkg, strconv.FormatInt(time.Now().Unix(), 36), randHex(2))
	for attempt := 0; ; attempt++ {
		_, err = admin.Exec(ctx, `CREATE DATABASE `+quoteIdent(name)+` TEMPLATE `+quoteIdent(tpl))
		if err == nil || attempt >= 20 || db.PgCode(err) != "55006" {
			break
		}
		time.Sleep(250 * time.Millisecond) // template briefly in use
	}
	return name, err
}

// dropStale removes package databases of this namespace left behind by interrupted runs (older than 2 h).
func dropStale(ctx context.Context, admin *pgx.Conn) {
	rows, err := admin.Query(ctx, `SELECT datname FROM pg_database WHERE datname LIKE $1`,
		likePrefix(fmt.Sprintf("webster_%s_t_", agentNS())))
	if err != nil {
		return
	}
	names, _ := pgx.CollectRows(rows, pgx.RowTo[string])
	for _, n := range names {
		parts := strings.Split(n, "_")
		if len(parts) < 3 {
			continue
		}
		ts, err := strconv.ParseInt(parts[len(parts)-2], 36, 64)
		if err != nil || time.Since(time.Unix(ts, 0)) < 2*time.Hour {
			continue
		}
		_, _ = admin.Exec(ctx, `DROP DATABASE IF EXISTS `+quoteIdent(n)+` WITH (FORCE)`)
	}
}

// EmptyDatabase creates an empty database (no migrations) and returns its URL; it is dropped at cleanup. Used by
// migration-runner tests (server-modules.md §8.3).
func EmptyDatabase(t interface {
	Helper()
	Fatal(...any)
	Cleanup(func())
}) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, err := pgx.Connect(ctx, adminURL())
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	name := fmt.Sprintf("webster_%s_t_empty_%s_%s", agentNS(), strconv.FormatInt(time.Now().Unix(), 36), randHex(3))
	if _, err := admin.Exec(ctx, `CREATE DATABASE `+quoteIdent(name)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { dropDB(name) })
	return dbURL(name)
}

func dropDB(name string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, err := pgx.Connect(ctx, adminURL())
	if err != nil {
		return
	}
	defer admin.Close(ctx)
	_, _ = admin.Exec(ctx, `DROP DATABASE IF EXISTS `+quoteIdent(name)+` WITH (FORCE)`)
}
