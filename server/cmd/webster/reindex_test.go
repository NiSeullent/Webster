package main

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"webster/server/internal/explore"
	"webster/server/internal/kernel"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func siteSource(title string) map[string]string {
	return map[string]string{"main.wview": fmt.Sprintf(`webster 1.0

site {
  title: %q
  description: "Reindex test"
  kind: page
}

page home "Home" {
  Section(fill: viewport) {
    Heading(level: 1) { %q }
  }
}
`, title, title)}
}

func hits(t *testing.T, c *testkit.Client, q, typ string) []string {
	t.Helper()
	var out []string
	for _, h := range c.Get("/v1/explore/search?q=" + testkit.Q(q) + "&type=" + typ).Expect(http.StatusOK).Map()["items"].([]any) {
		m := h.(map[string]any)
		switch m["type"] {
		case "user":
			out = append(out, "user:"+m["user"].(map[string]any)["id"].(string))
		case "site":
			out = append(out, "site:"+m["site"].(map[string]any)["id"].(string))
		case "tag":
			out = append(out, "tag:"+m["tag"].(map[string]any)["name"].(string))
		}
	}
	return out
}

// A12.ops: after a restore that lost the Meilisearch volume, `webster admin reindex` rebuilds every index from
// Postgres; the listing rules still apply (private and friends-only sites stay out).
func TestAdminReindexRebuildsLostIndexes(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	viewer := env.NewUser()
	owner := env.NewUser(testkit.UserOptions{DisplayName: "Wombat Restorer"})
	pub := sitestest.PublishFull(t, env, owner, siteSource("Wombat Harbour Walk"),
		sitestest.Options{Settings: map[string]any{"tags": []any{"wombat"}}})
	priv := sitestest.PublishFull(t, env, owner, siteSource("Wombat Private Diary"), sitestest.Options{Visibility: "private"})
	friends := sitestest.PublishFull(t, env, owner, siteSource("Wombat Friends Corner"), sitestest.Options{Visibility: "friends"})
	wantUser, wantSite := "user:"+owner.ID, "site:"+pub.SiteID
	env.Eventually(func() bool {
		return slices.Contains(hits(t, viewer.Client, "Wombat", "users"), wantUser) &&
			slices.Contains(hits(t, viewer.Client, "Wombat Harbour", "sites"), wantSite)
	}, 30*time.Second, "indexed by the explore-indexer")

	// The Meilisearch volume is lost: every index of this namespace disappears.
	rx, err := kernel.MustLookup[explore.Reindexer](env.Deps.Registry)
	if err != nil {
		t.Fatal(err)
	}
	env.Deps.Search.DeleteIndexes(context.Background(), rx.DocTypes()...)
	env.Eventually(func() bool {
		return len(hits(t, viewer.Client, "Wombat", "users")) == 0 && len(hits(t, viewer.Client, "Wombat", "sites")) == 0
	}, 20*time.Second, "indexes gone")

	var out bytes.Buffer
	if err := reindexAll(context.Background(), env.App, &out); err != nil {
		t.Fatalf("reindex: %v\n%s", err, out.String())
	}
	for _, line := range []string{"user", "site", "story", "business", "product", "service", "tags"} {
		if !strings.Contains(out.String(), line) {
			t.Errorf("reindex output lacks %q:\n%s", line, out.String())
		}
	}
	env.Eventually(func() bool {
		return slices.Contains(hits(t, viewer.Client, "Wombat", "users"), wantUser) &&
			slices.Contains(hits(t, viewer.Client, "Wombat Harbour", "sites"), wantSite) &&
			slices.Contains(hits(t, viewer.Client, "wombat", "tags"), "tag:wombat")
	}, 30*time.Second, "user, site and tag found again after reindex")
	for _, q := range []string{"Wombat", "Private Diary", "Friends Corner"} {
		got := hits(t, viewer.Client, q, "sites")
		if slices.Contains(got, "site:"+priv.SiteID) || slices.Contains(got, "site:"+friends.SiteID) {
			t.Fatalf("reindex indexed a private or friends-only site for %q: %v", q, got)
		}
	}
	// Running it twice is harmless.
	if err := reindexAll(context.Background(), env.App, &out); err != nil {
		t.Fatal(err)
	}
	env.Eventually(func() bool { return slices.Contains(hits(t, viewer.Client, "Wombat Harbour", "sites"), wantSite) },
		30*time.Second, "site found after the second reindex")
}
