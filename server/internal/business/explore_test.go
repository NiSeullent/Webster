package business_test

import (
	"net/http"
	"testing"
	"time"

	"webster/server/internal/platform/config"
	"webster/server/internal/testkit"
)

func searchHits(c interface {
	Get(string) *testkit.Response
}, q, typ string) []map[string]any {
	var page struct {
		Items []map[string]any `json:"items"`
	}
	c.Get("/v1/explore/search?q=" + testkit.Q(q) + "&type=" + typ).Expect(http.StatusOK).JSON(&page)
	return page.Items
}

func hitIDs(items []map[string]any, field string) map[string]bool {
	out := map[string]bool{}
	for _, h := range items {
		if x, ok := h[field].(map[string]any); ok {
			out[x["id"].(string)] = true
		}
	}
	return out
}

// TestExploreBusinessDocs (A10): business, product and service documents are registered with explore
// (explore.Sources.AddDocSource), indexed from `webster.search.index` and returned on the Businesses / Products /
// Services tabs and in `all`; drafts, archived items and closed businesses are not listed, blocks hide them.
func TestExploreBusinessDocs(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true}) // explore-indexer
	s := newShop(t, env)
	viewer, blocked := env.NewUser(), env.NewUser()
	draft := s.owner.Post("/v1/me/business/products", map[string]any{"title": "Moon draft", "price_amount": 1, "status": "draft"}).
		Expect(http.StatusCreated).Str("id")

	env.Eventually(func() bool {
		return hitIDs(searchHits(env.Client(), "Clay", "businesses"), "business")[s.businessID] &&
			hitIDs(searchHits(env.Client(), "Moon", "products"), "product")[s.p1] &&
			hitIDs(searchHits(env.Client(), "Wheel", "services"), "service")[s.service]
	}, 20*time.Second, "business, product and service hits")

	prods := searchHits(viewer, "Moon", "products")
	if ids := hitIDs(prods, "product"); ids[draft] {
		t.Fatal("draft product listed")
	}
	for _, h := range prods {
		if h["type"] != "product" {
			t.Fatalf("product hit type: %v", h)
		}
		if p := h["product"].(map[string]any); p["id"] == s.p1 && (p["business_id"] != s.businessID || p["in_stock"] != true) {
			t.Fatalf("product summary: %v", p)
		}
	}
	// (Other tests of this package share the database and may index similarly named shops: pick ours by id.)
	var mine map[string]any
	for _, h := range searchHits(viewer, "Clay", "businesses") {
		if b, _ := h["business"].(map[string]any); b != nil && b["id"] == s.businessID {
			mine = b
		}
	}
	if mine == nil || mine["name"] != "Clay & Co." || mine["owner"].(map[string]any)["id"] != s.owner.ID {
		t.Fatalf("business summary: %v", mine)
	}
	if !hitIDs(searchHits(viewer, "Wheel", "all"), "service")[s.service] {
		t.Fatal("service missing from the all tab")
	}

	// The owner blocks a user: nothing of the shop is found by them.
	s.owner.Put("/v1/blocks/"+blocked.ID, nil).Expect(http.StatusNoContent)
	if hitIDs(searchHits(blocked, "Clay", "businesses"), "business")[s.businessID] || hitIDs(searchHits(blocked, "Moon", "products"), "product")[s.p1] {
		t.Fatal("blocked user still finds the shop")
	}

	// Archiving a product removes it from the index; closing the business hides everything at read time.
	s.owner.Delete("/v1/products/" + s.p2).Expect(http.StatusNoContent)
	env.Eventually(func() bool { return !hitIDs(searchHits(viewer, "Tea cup", "products"), "product")[s.p2] }, 20*time.Second, "archived product gone")
	s.owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics", "status": "closed"}).Expect(http.StatusOK)
	env.Eventually(func() bool {
		return !hitIDs(searchHits(viewer, "Clay", "businesses"), "business")[s.businessID] &&
			!hitIDs(searchHits(viewer, "Moon", "products"), "product")[s.p1] &&
			!hitIDs(searchHits(viewer, "Wheel", "services"), "service")[s.service]
	}, 20*time.Second, "closed business hidden")
}

// TestExploreBusinessFallback: with Meilisearch unreachable, the business tabs answer from Postgres (the `all` tab
// keeps working for every type) with the same read-time checks.
func TestExploreBusinessFallback(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.MeiliURL = "http://127.0.0.1:1" }})
	s := newShop(t, env)
	viewer := env.NewUser()
	if !hitIDs(searchHits(viewer, "Clay", "businesses"), "business")[s.businessID] {
		t.Fatal("fallback business hit missing")
	}
	if !hitIDs(searchHits(viewer, "Moon", "products"), "product")[s.p1] || !hitIDs(searchHits(viewer, "Wheel", "all"), "service")[s.service] {
		t.Fatal("fallback product/service hits missing")
	}
	s.owner.Put("/v1/blocks/"+viewer.ID, nil).Expect(http.StatusNoContent)
	if hitIDs(searchHits(viewer, "Clay", "businesses"), "business")[s.businessID] {
		t.Fatal("blocked viewer finds the business through the fallback")
	}
}
