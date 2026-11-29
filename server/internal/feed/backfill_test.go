package feed_test

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"webster/server/internal/seed"
	"webster/server/internal/testkit"
	"webster/server/migrations"
)

// TestCatalogBackfill (A10, backlog #15): migration 0085 inserts the catalog row of every live, listable publication
// that has none — the state of sites published before feed_sites existed — so they appear in the feed again. It skips
// private/unlisted/unpublished sites, keeps existing rows and is idempotent.
func TestCatalogBackfill(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	pub := publish(t, env, owner, "Old public", "public")
	fol := publish(t, env, owner, "Old followers", "followers", map[string]any{"tags": []any{"oldtag"}})
	priv := publish(t, env, owner, "Old private", "private")
	unl := publish(t, env, owner, "Old unlisted", "unlisted")
	// No consumers ran (no workers): exactly the "published before the catalog existed" state.
	env.Exec(`DELETE FROM feed_sites`)
	if ids := feedIDs(t, env.Client(), ""); slices.Contains(ids, pub.SiteID) {
		t.Fatal("precondition: site already in the feed")
	}

	sql, err := migrations.FS.ReadFile("0085_feed_catalog_backfill.sql")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // idempotent
		env.Exec(string(sql))
	}
	if n := env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = ANY($1)`, []string{pub.SiteID, fol.SiteID}); n != 2 {
		t.Fatalf("backfilled rows: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = ANY($1)`, []string{priv.SiteID, unl.SiteID}); n != 0 {
		t.Fatal("private/unlisted sites must not be catalogued")
	}
	if n := env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = $1 AND page_count = 2 AND build_id = $2
		AND visibility = 'public' AND title = 'Old public'`, pub.SiteID, pub.BuildID); n != 1 {
		t.Fatal("backfilled row differs from what the consumer writes")
	}
	if n := env.QueryInt(`SELECT count(*) FROM feed_sites WHERE site_id = $1 AND tags = '{oldtag}'`, fol.SiteID); n != 1 {
		t.Fatal("tags not backfilled")
	}
	if ids := feedIDs(t, env.Client(), ""); !slices.Contains(ids, pub.SiteID) {
		t.Fatalf("backfilled site missing from the feed: %v", ids)
	}
	env.Client().Get("/v1/feed?limit=5").Expect(http.StatusOK)
}

// TestSeedFillsFeed: `webster seed` on a fresh database yields a non-empty anonymous /v1/feed (the sample sites are
// published through the real API; the outbox relay and the feed-catalog consumer catalogue them).
func TestSeedFillsFeed(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	if _, err := seed.Run(context.Background(), env.Deps, env.App.Modules, "", testkit.Logger()); err != nil {
		t.Fatal(err)
	}
	env.Eventually(func() bool { return len(feedIDs(t, env.Client(), "")) >= 4 }, 60*time.Second, "seeded sites in the feed")
}
