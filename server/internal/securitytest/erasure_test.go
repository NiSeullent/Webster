package securitytest

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
)

// Erasure: account deletion through the real API (data-model.md §8), end to end: during the grace period policy
// hides everything (§5.4: pending_deletion), sessions are revoked, and after the run the published bundles, the
// asset objects and the search documents are gone and the profile resolves nowhere (complements
// privacy.TestErasureCascade, which covers the SQL cascade column by column).
func init() { register("Erasure", testErasure) }

func testErasure(t *testing.T, w *World) {
	env := w.Env
	ctx := context.Background()
	victim := user(t, env.NewUser())
	other := user(t, env.NewUser())
	p := sitestest.PublishSample(t, env, victim, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Victim Zebra Site"})
	asset := victim.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.png", pngBytes()).Expect(http.StatusCreated).Str("id")
	victim.Put("/v1/me/avatar", map[string]any{"asset_id": asset}).Expect(http.StatusOK)
	other.Put("/v1/users/"+victim.ID+"/follow", nil).Expect(http.StatusOK)
	var bundleKey, assetKey string
	_ = env.Deps.DB.Pool.QueryRow(ctx, `SELECT bundle_key FROM site_builds WHERE id = $1`, p.BuildID).Scan(&bundleKey)
	_ = env.Deps.DB.Pool.QueryRow(ctx, `SELECT storage_key FROM assets WHERE id = $1`, asset).Scan(&assetKey)
	if bundleKey == "" || assetKey == "" {
		t.Fatal("fixture: no storage keys")
	}
	env.Eventually(func() bool {
		return strings.Contains(string(w.Anon.Get("/v1/explore/search?type=all&q=Zebra").Body), p.SiteID)
	}, 30*time.Second, "victim site indexed")
	bundle := "/v1/sites/" + p.SiteID + "/builds/" + p.BuildID + "/bundle"
	w.Anon.Get(bundle).Expect(http.StatusOK)

	// Grace period: everything the victim owns is hidden at once, for every viewer (§5.4, §8).
	del := victim.Post("/v1/me/deletion", map[string]any{"password": victim.Password, "confirm": true}).Expect(http.StatusAccepted).Str("id")
	for _, path := range []string{"/v1/sites/" + p.SiteID, bundle, "/v1/users/" + victim.ID + "/sites",
		"/v1/handles/" + victim.Handle} {
		for _, c := range []struct {
			name string
			r    func() int
		}{{"anonymous", func() int { return w.Anon.NoValidate().Get(path).Status }},
			{"follower", func() int { return other.NoValidate().Get(path).Status }}} {
			if st := c.r(); st != http.StatusNotFound {
				t.Errorf("pending deletion: %s for %s → %d, want 404", path, c.name, st)
			}
		}
	}
	if st := w.Anon.NoValidate().Get("/v1/users/" + victim.ID).Status; st != http.StatusNotFound {
		t.Errorf("pending deletion: getUser → %d, want 404", st)
	}
	env.Eventually(func() bool {
		return !strings.Contains(string(w.Anon.Get("/v1/explore/search?type=all&q=Zebra").Body), p.SiteID)
	}, 30*time.Second, "pending-deletion site still in search")

	// Run the erasure.
	env.Exec(`UPDATE deletion_requests SET scheduled_for = requested_at WHERE id = $1`, del)
	if err := env.App.Scheduler.RunJob(ctx, "privacy.deletion_due"); err != nil {
		t.Fatal(err)
	}
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM deletion_requests WHERE id = $1 AND status = 'completed'`, del) == 1
	}, 60*time.Second, "erasure did not complete")
	victim.NoValidate().Get("/v1/auth/me").Expect(http.StatusUnauthorized)
	for _, key := range []string{bundleKey, assetKey} {
		if rc, err := env.Deps.Storage.Get(ctx, key); err == nil {
			rc.Close()
			t.Errorf("object %s still in storage after erasure", key)
		}
	}
	w.Anon.Get(bundle).ExpectError(http.StatusNotFound, "not_found")
	w.Anon.Get("/v1/media/"+asset).ExpectError(http.StatusNotFound, "not_found")
	if b := string(w.Anon.Get("/v1/explore/search?type=all&q=" + victim.Handle).Body); strings.Contains(b, victim.ID) {
		t.Error("deleted user still in search")
	}
	og := w.Anon.Get("/v1/og?path=/s/" + p.SiteID).Map()
	if og["title"] != "WEBSTER" || og["robots"] != "noindex" {
		t.Errorf("OG of a deleted user's site: %v", og)
	}
	if n := env.QueryInt(`SELECT count(*) FROM follows WHERE followee_id = $1 OR follower_id = $1`, victim.ID); n != 0 {
		t.Errorf("follows of the deleted user: %d", n)
	}
}
