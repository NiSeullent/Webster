package securitytest

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"webster/server/internal/platform/search"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// ModerationPaths (A10/S1 round 2, ADR-0822): the moderation gate and the listing rules on the paths a direct GET does
// not cover — Explore search (read-time filter and the Meilisearch index), checkout and cart lines, marketplace
// installs, engagement reached through a story site's `site`/`page` target, `limit_reach` on non-site content
// (D-5.6), share QR codes of collections, public media redirects of removed assets, closed businesses, unlisted
// listings and realtime fan-out after access loss.
func init() { register("ModerationPaths", testModerationPaths) }

// searchIDs returns the ids of every hit of /v1/explore/search (all hit types).
func searchIDs(c *testkit.Client, typ, q string) map[string]bool {
	out := map[string]bool{}
	r := c.NoValidate().Get("/v1/explore/search?type=" + typ + "&q=" + url.QueryEscape(q))
	items, _ := r.Map()["items"].([]any)
	for _, x := range items {
		h, _ := x.(map[string]any)
		for _, k := range []string{"site", "story", "user", "business", "product", "service"} {
			if o, ok := h[k].(map[string]any); ok {
				if id, _ := o["id"].(string); id != "" {
					out[id] = true
				}
			}
		}
	}
	return out
}

// indexed reports whether the Meilisearch index of docType holds id (a stale document must not stay behind).
func indexed(t *testing.T, env *testkit.Env, docType, q, id string) bool {
	t.Helper()
	res, err := env.Deps.Search.Query(context.Background(), search.Query{DocType: docType, Text: q, Limit: 50})
	if err != nil {
		return false
	}
	for _, h := range res.Hits {
		if h.ID == id {
			return true
		}
	}
	return false
}

// shop is a fresh seller with an order-taking business, one product and one bookable service.
type shop struct {
	seller             *testkit.User
	biz, product, svc  string
	productTitle, word string
}

func newShop(t *testing.T, env *testkit.Env, word string) shop {
	t.Helper()
	s := shop{seller: user(t, env.NewUser()), word: word}
	s.biz = s.seller.Put("/v1/me/business", map[string]any{"name": word + " shop", "category": "ceramics",
		"accepts_orders": true, "accepts_bookings": true}).Expect(http.StatusOK).Str("id")
	s.productTitle = word + " jar"
	s.product = s.seller.Post("/v1/me/business/products", map[string]any{"title": s.productTitle, "price_amount": 1000,
		"stock": 20}).Expect(http.StatusCreated).Str("id")
	all := map[string]any{"mon": []any{map[string]any{"start": "09:00", "end": "18:00"}}}
	s.svc = s.seller.Post("/v1/me/business/services", map[string]any{"title": word + " class", "duration_minutes": 60,
		"price_amount": 1000, "capacity": 1, "availability": all}).Expect(http.StatusCreated).Str("id")
	return s
}

func checkout(c *testkit.Client, key, biz string) *testkit.Response {
	return c.NoValidate().WithHeader("Idempotency-Key", key).Post("/v1/checkout", map[string]any{"business_id": biz,
		"shipping": map[string]any{"name": "Buyer", "phone": "010-0000-0000", "address": map[string]any{"line1": "Street 1", "country": "KR"}}})
}

// templateListing publishes a template listing of a fresh seller (the ModerationFlags/listing fixture).
func templateListing(t *testing.T, env *testkit.Env, title string) (*testkit.User, string) {
	t.Helper()
	seller := user(t, env.NewUser())
	return seller, listingOf(t, env, seller, title, "published")
}

// listingOf creates a template listing of seller in status (draft stays unpublished).
func listingOf(t testing.TB, env *testkit.Env, seller *testkit.User, title, status string) string {
	t.Helper()
	files := map[string]string{
		"tpl/card.wtemplate": "webster 1.0\n\ntemplate NameCard(name: string) {\n  site { kind: page }\n  page home \"Home\" {\n" +
			"    Section(fill: viewport) {\n      Heading(level: 1) { name }\n    }\n  }\n}\n",
		"main.wview": "webster 1.0\n\nimport template NameCard from \"./tpl/card.wtemplate\"\n\nsite {\n  title: \"Card demo\"\n" +
			"  template: NameCard(name: \"Flag\")\n}\n",
	}
	p := sitestest.PublishFull(t, env, seller, files, sitestest.Options{Kind: "page", Title: "Demo"})
	lid := seller.Post("/v1/marketplace/listings", map[string]any{"kind": "template", "title": title,
		"license": "personal", "source_site_id": p.SiteID, "first_version": map[string]any{"source_version_id": p.VersionID,
			"version": "1.0.0", "entry": "NameCard", "changelog": "First"}}).Expect(http.StatusCreated).Str("id")
	if status != "draft" {
		seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": status}).Expect(http.StatusOK)
	}
	return lid
}

func testModerationPaths(t *testing.T, w *World) {
	env := w.Env

	t.Run("search_after_removal", func(t *testing.T) {
		w := w.forTest(t)
		s := newShop(t, env, "Quuxifrag")
		eventually(t, func() bool {
			return searchIDs(w.Anon, "products", s.word)[s.product] && searchIDs(w.Anon, "services", s.word)[s.svc] &&
				searchIDs(w.Anon, "businesses", s.word)[s.biz]
		}, 30*time.Second, "shop indexed")
		pa := w.moderate(t, "remove_content", "product", s.product)
		w.moderate(t, "hide_content", "service", s.svc)
		w.Anon.Get("/v1/products/"+s.product).ExpectError(http.StatusNotFound, "not_found")
		for name, c := range map[string]*testkit.Client{"anonymous": w.Anon, "stranger": w.Stranger.Client} {
			for _, typ := range []string{"products", "services", "all"} {
				got := searchIDs(c, typ, s.word)
				if got[s.product] {
					t.Errorf("removed product still returned by search type=%s for %s", typ, name)
				}
				if got[s.svc] {
					t.Errorf("hidden service still returned by search type=%s for %s", typ, name)
				}
			}
		}
		eventually(t, func() bool {
			return !indexed(t, env, "product", s.word, s.product) && !indexed(t, env, "service", s.word, s.svc)
		}, 30*time.Second, "flagged product/service still in the Meilisearch index")
		// Reversal brings the product back (index and read path).
		w.Moderator.Post("/v1/admin/actions/"+pa+"/reverse", map[string]any{"reason": "appeal"}).Expect(http.StatusOK)
		eventually(t, func() bool { return searchIDs(w.Anon, "products", s.word)[s.product] }, 30*time.Second,
			"product back in search after reversal")
		// A removed business takes its catalogue with it.
		w.moderate(t, "remove_content", "business", s.biz)
		got := searchIDs(w.Anon, "all", s.word)
		if got[s.biz] || got[s.product] {
			t.Errorf("removed business or its product still in search: %v", got)
		}
		eventually(t, func() bool { return !indexed(t, env, "business", s.word, s.biz) }, 30*time.Second,
			"removed business still in the Meilisearch index")
	})

	t.Run("limited_reach", func(t *testing.T) {
		w := w.forTest(t)
		o := user(t, env.NewUser())
		fan := user(t, env.NewUser())
		fan.Put("/v1/users/"+o.ID+"/follow", nil).Expect(http.StatusOK)
		story, _ := postStory(t, o, "public")
		s := newShop(t, env, "Zorblatt")
		seller, lid := templateListing(t, env, "Zorblatt card")
		eventually(t, func() bool {
			return searchIDs(w.Anon, "stories", o.Handle)[story] && searchIDs(w.Anon, "products", s.word)[s.product] &&
				searchIDs(w.Anon, "businesses", s.word)[s.biz]
		}, 30*time.Second, "story and shop indexed")
		if !ids(w.Anon.Get("/v1/marketplace/listings?q=Zorblatt"))[lid] {
			t.Fatal("listing not browsable before moderation")
		}
		for _, x := range [][2]string{{"story", story}, {"product", s.product}, {"service", s.svc}, {"business", s.biz},
			{"listing", lid}} {
			w.moderate(t, "limit_reach", x[0], x[1])
		}
		// D-5.6: off Explore (search, browse) for everyone, the owner included, as for sites (§5.3) …
		for name, c := range map[string]*testkit.Client{"anonymous": w.Anon, "follower": fan.Client, "owner": o.Client} {
			if searchIDs(c, "stories", o.Handle)[story] {
				t.Errorf("limited_reach story still in Explore search for %s", name)
			}
		}
		for _, typ := range []string{"products", "services", "businesses", "all"} {
			got := searchIDs(w.Anon, typ, s.word)
			for _, id := range []string{s.product, s.svc, s.biz} {
				if got[id] {
					t.Errorf("limited_reach %s still in Explore search type=%s", id, typ)
				}
			}
		}
		if ids(w.Anon.Get("/v1/marketplace/listings?q=Zorblatt"))[lid] {
			t.Error("limited_reach listing still in marketplace browse")
		}
		eventually(t, func() bool {
			return !indexed(t, env, "story", o.Handle, story) && !indexed(t, env, "product", s.word, s.product)
		}, 30*time.Second, "limited_reach story/product still in the Meilisearch index")
		// … and nowhere else: direct links and the business page keep them.
		fan.Get("/v1/stories/" + story).Expect(http.StatusOK)
		w.Anon.Get("/v1/products/" + s.product).Expect(http.StatusOK)
		w.Anon.Get("/v1/businesses/" + s.biz).Expect(http.StatusOK)
		w.Anon.Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK)
		if !ids(w.Anon.Get("/v1/businesses/" + s.biz + "/products").Expect(http.StatusOK))[s.product] {
			t.Error("limited_reach product dropped from the business page (D-5.6: Feed and Explore only)")
		}
		_ = seller
	})

	t.Run("checkout_after_removal", func(t *testing.T) {
		w := w.forTest(t)
		s := newShop(t, env, "Checkfrag")
		buyer := user(t, env.NewUser())
		buyer.Post("/v1/cart/items", map[string]any{"product_id": s.product}).Expect(http.StatusOK)
		cart := buyer.Get("/v1/carts").Expect(http.StatusOK).Map()["items"].([]any)[0].(map[string]any)
		cartID := cart["id"].(string)
		item := cart["items"].([]any)[0].(map[string]any)["id"].(string)
		w.moderate(t, "remove_content", "product", s.product)
		buyer.Get("/v1/products/"+s.product).ExpectError(http.StatusNotFound, "not_found")
		if r := checkout(buyer.Client, "chk-removed-product", s.biz); r.Status < 400 {
			t.Errorf("checkout of a removed product: %d %s", r.Status, trunc(r.Body))
		}
		for _, x := range buyer.Get("/v1/carts/" + cartID).Expect(http.StatusOK).Map()["items"].([]any) {
			if it := x.(map[string]any); it["available"] != false {
				t.Errorf("removed product still available in the cart: %v", it)
			}
		}
		if r := buyer.NoValidate().Patch("/v1/carts/"+cartID+"/items/"+item, map[string]any{"quantity": 2}); r.Status < 400 {
			t.Errorf("updateCartItem of a removed product: %d", r.Status)
		}
		// A removed business: no checkout for anyone (its products are fine).
		p2 := s.seller.Post("/v1/me/business/products", map[string]any{"title": "Second jar", "price_amount": 500}).
			Expect(http.StatusCreated).Str("id")
		buyer2 := user(t, env.NewUser())
		buyer2.Post("/v1/cart/items", map[string]any{"product_id": p2}).Expect(http.StatusOK)
		w.moderate(t, "remove_content", "business", s.biz)
		w.Anon.Get("/v1/businesses/"+s.biz).ExpectError(http.StatusNotFound, "not_found")
		if r := checkout(buyer2.Client, "chk-removed-business", s.biz); r.Status < 400 {
			t.Errorf("checkout at a removed business: %d %s", r.Status, trunc(r.Body))
		}
		if n := env.QueryInt(`SELECT count(*) FROM orders WHERE business_id = $1`, s.biz); n != 0 {
			t.Errorf("orders were created for removed content: %d", n)
		}
	})

	t.Run("closed_business", func(t *testing.T) {
		w := w.forTest(t)
		s := newShop(t, env, "Shutfrag")
		buyer := user(t, env.NewUser())
		buyer.Post("/v1/cart/items", map[string]any{"product_id": s.product}).Expect(http.StatusOK)
		eventually(t, func() bool { return searchIDs(w.Anon, "products", s.word)[s.product] }, 30*time.Second, "indexed")
		s.seller.Put("/v1/me/business", map[string]any{"name": s.word + " shop", "category": "ceramics",
			"status": "closed"}).Expect(http.StatusOK)
		for name, c := range map[string]*testkit.Client{"anonymous": w.Anon, "buyer": buyer.Client} {
			c.Get("/v1/businesses/"+s.biz).ExpectError(http.StatusNotFound, "not_found")
			c.Get("/v1/products/"+s.product).ExpectError(http.StatusNotFound, "not_found")
			c.Get("/v1/services/"+s.svc).ExpectError(http.StatusNotFound, "not_found")
			if got := searchIDs(c, "all", s.word); got[s.biz] || got[s.product] || got[s.svc] {
				t.Errorf("closed business in search for %s: %v", name, got)
			}
		}
		if r := checkout(buyer.Client, "chk-closed", s.biz); r.Status < 400 {
			t.Errorf("checkout at a closed business: %d", r.Status)
		}
		s.seller.Get("/v1/businesses/" + s.biz).Expect(http.StatusOK)
	})

	t.Run("story_via_site_target", func(t *testing.T) {
		w := w.forTest(t)
		o := user(t, env.NewUser())
		fan := user(t, env.NewUser())
		fan.Put("/v1/users/"+o.ID+"/follow", nil).Expect(http.StatusOK)
		removed, removedSite := postStory(t, o, "public")
		expired, expiredSite := postStory(t, o, "public")
		pageOf := func(site string) string {
			items := o.Get("/v1/sites/" + site + "/pages").Expect(http.StatusOK).Map()["items"].([]any)
			return items[0].(map[string]any)["id"].(string)
		}
		targets := map[string][2]string{
			"removed/site": {"site", removedSite}, "removed/page": {"page", pageOf(removedSite)},
			"expired/site": {"site", expiredSite}, "expired/page": {"page", pageOf(expiredSite)},
		}
		// Before: the site target of a live story is engageable (the test would be vacuous otherwise).
		fan.Get("/v1/comments?target_type=site&target_id=" + removedSite).Expect(http.StatusOK)
		w.moderate(t, "remove_content", "story", removed)
		env.Exec(`UPDATE stories SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1`, expired)
		fan.Get("/v1/stories/"+removed).ExpectError(http.StatusNotFound, "not_found")
		fan.Get("/v1/stories/"+expired).ExpectError(http.StatusNotFound, "not_found")
		for name, tg := range targets {
			q := "target_type=" + tg[0] + "&target_id=" + tg[1]
			for who, c := range map[string]*testkit.Client{"anonymous": w.Anon, "follower": fan.Client} {
				for _, path := range []string{"/v1/comments?" + q, "/v1/reactions/summary?" + q, "/v1/reactions?" + q} {
					if r := c.NoValidate().Get(path); r.Status != http.StatusNotFound {
						t.Errorf("%s story via %s: GET %s as %s → %d, want 404", name, tg[0], path, who, r.Status)
					}
				}
			}
			body := map[string]any{"target_type": tg[0], "target_id": tg[1]}
			if r := fan.NoValidate().Post("/v1/comments", merge(body, map[string]any{"body": "still here"})); r.Status != http.StatusNotFound {
				t.Errorf("%s story: createComment via %s → %d, want 404", name, tg[0], r.Status)
			}
			if r := fan.NoValidate().Post("/v1/reactions", merge(body, map[string]any{"kind": "like"})); r.Status != http.StatusNotFound {
				t.Errorf("%s story: react via %s → %d, want 404", name, tg[0], r.Status)
			}
			if r := fan.NoValidate().Put("/v1/bookmarks/"+tg[0]+"/"+tg[1], nil); r.Status != http.StatusNotFound {
				t.Errorf("%s story: bookmark via %s → %d, want 404", name, tg[0], r.Status)
			}
		}
		// The owner keeps the archive (P-3.1 notice, D-6.2).
		o.Get("/v1/comments?target_type=site&target_id=" + expiredSite).Expect(http.StatusOK)
	})

	t.Run("listing_install_after_removal", func(t *testing.T) {
		w := w.forTest(t)
		_, lid := templateListing(t, env, "Malicious card")
		buyer := user(t, env.NewUser())
		acq := buyer.Post("/v1/marketplace/listings/"+lid+"/acquire", nil).Expect(http.StatusCreated).Str("id")
		site := sitestest.CreateSite(t, buyer, sitestest.Sample("profile"), sitestest.Options{Kind: "page", Title: "Mine"})
		buyer.Post("/v1/marketplace/acquisitions/"+acq+"/install", map[string]any{"site_id": site}).Expect(http.StatusOK)
		w.moderate(t, "remove_content", "listing", lid)
		buyer.Get("/v1/marketplace/listings/"+lid).ExpectError(http.StatusNotFound, "not_found")
		if r := buyer.NoValidate().Post("/v1/marketplace/acquisitions/"+acq+"/install", map[string]any{"site_id": site,
			"overwrite": true}); r.Status < 400 {
			t.Errorf("install of a removed listing: %d %s", r.Status, trunc(r.Body))
		}
		if r := buyer.NoValidate().Post("/v1/studio/sites", map[string]any{"title": "From removed", "kind": "page",
			"from_acquisition_id": acq}); r.Status < 400 {
			t.Errorf("createSite from an acquisition of a removed listing: %d", r.Status)
		}
		for _, x := range buyer.Get("/v1/marketplace/acquisitions").Expect(http.StatusOK).Map()["items"].([]any) {
			a := x.(map[string]any)
			if a["id"] == acq && a["listing"] != nil {
				t.Errorf("acquisitions still render the removed listing: %v", a["listing"])
			}
		}
	})

	t.Run("collection_qr", func(t *testing.T) {
		w := w.forTest(t)
		r := w.Anon.Get("/v1/share/qr?target_type=collection&target_id=" + w.CollectionPublic)
		if r.Status != http.StatusOK || !strings.HasPrefix(string(r.Body), "<svg") {
			t.Fatalf("QR of a public collection: %d %s", r.Status, trunc(r.Body))
		}
		priv := w.Anon.NoValidate().Get("/v1/share/qr?target_type=collection&target_id=" + w.CollectionPriv)
		missing := w.Anon.NoValidate().Get("/v1/share/qr?target_type=collection&target_id=col_01J000000000000000000000ZZ")
		if priv.Status != missing.Status || priv.Code() != missing.Code() || priv.Status == http.StatusOK {
			t.Errorf("QR of a private collection %s vs unknown %s", fmtStatus(priv), fmtStatus(missing))
		}
		w.Owner.Post("/v1/share/links", map[string]any{"target_type": "collection", "target_id": w.CollectionPublic}).
			Expect(http.StatusCreated)
		// Links to invisible targets are refused exactly like links to unknown ones (createShareLink: 403 forbidden).
		lp := w.Stranger.NoValidate().Post("/v1/share/links", map[string]any{"target_type": "collection", "target_id": w.CollectionPriv})
		lm := w.Stranger.NoValidate().Post("/v1/share/links", map[string]any{"target_type": "collection",
			"target_id": "col_01J000000000000000000000ZZ"})
		if lp.Status < 400 || lp.Status != lm.Status || lp.Code() != lm.Code() {
			t.Errorf("share link of a private collection %s vs unknown %s", fmtStatus(lp), fmtStatus(lm))
		}
	})

	t.Run("public_asset_redirect_cache", func(t *testing.T) {
		w := w.forTest(t)
		o := user(t, env.NewUser())
		a := o.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.png", pngBytes()).Expect(http.StatusCreated).Str("id")
		r := w.Anon.Get("/v1/media/" + a + "/content").Expect(http.StatusFound)
		if cc := r.Header.Get("Cache-Control"); !strings.Contains(cc, "public") || maxAge(cc) > 300 {
			t.Errorf("public asset redirect: Cache-Control %q, want public with max-age ≤ 300", cc)
		}
		w.moderate(t, "remove_content", "asset", a)
		w.Anon.Get("/v1/media/"+a+"/content").ExpectError(http.StatusNotFound, "not_found")
		r = o.Get("/v1/media/" + a + "/content").Expect(http.StatusFound)
		if cc := r.Header.Get("Cache-Control"); strings.Contains(cc, "public") {
			t.Errorf("owner's redirect for a removed public asset is shared-cacheable: %q", cc)
		}
	})

	t.Run("unlisted_listing", func(t *testing.T) {
		w := w.forTest(t)
		seller, lid := templateListing(t, env, "Quietfrag card")
		seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": "unlisted"}).Expect(http.StatusOK)
		if ids(w.Anon.Get("/v1/marketplace/listings?q=Quietfrag").Expect(http.StatusOK))[lid] {
			t.Error("unlisted listing is browsable")
		}
		w.Anon.Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK) // by link
		w.moderate(t, "hide_content", "listing", lid)
		w.Anon.Get("/v1/marketplace/listings/"+lid).ExpectError(http.StatusNotFound, "not_found")
		seller.Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK)
	})

	// The message-request path (ModerationFlags/message skips it when the conversation lands in `requested`): a
	// removed first message is neither previewed in the requests inbox nor delivered after acceptance.
	t.Run("message_request", func(t *testing.T) {
		w := w.forTest(t)
		sender, rcpt := user(t, env.NewUser()), user(t, env.NewUser())
		rcpt.Patch("/v1/me/privacy", map[string]any{"who_can_dm": "friends"}).Expect(http.StatusOK)
		conv := sender.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{rcpt.ID},
			"message": map[string]any{"client_id": "mod-req-0001", "kind": "text", "body": "threatening request"}}).Map()
		cid := conv["id"].(string)
		if st := conv["viewer"].(map[string]any)["state"]; st != "active" && st != "requested" {
			t.Logf("sender state %v", st)
		}
		msgs := sender.Get("/v1/conversations/" + cid + "/messages").Expect(http.StatusOK).Map()["items"].([]any)
		mid := msgs[0].(map[string]any)["id"].(string)
		reqs := rcpt.Get("/v1/message-requests").Expect(http.StatusOK)
		if !strings.Contains(string(reqs.Body), "threatening request") {
			t.Fatalf("fixture: the request is not previewed before moderation: %s", trunc(reqs.Body))
		}
		w.moderate(t, "remove_content", "message", mid)
		reqs = rcpt.Get("/v1/message-requests").Expect(http.StatusOK)
		if strings.Contains(string(reqs.Body), "threatening request") {
			t.Errorf("removed message still previewed in the requests inbox: %s", trunc(reqs.Body))
		}
		var rid string
		for _, x := range reqs.Map()["items"].([]any) {
			if m := x.(map[string]any); m["conversation_id"] == cid {
				rid = m["id"].(string)
			}
		}
		if rid == "" {
			t.Fatal("request not listed")
		}
		rcpt.Post("/v1/message-requests/"+rid+"/accept", nil).Expect(http.StatusOK)
		if b := rcpt.Get("/v1/conversations/" + cid + "/messages").Expect(http.StatusOK).Body; strings.Contains(string(b), "threatening request") {
			t.Errorf("removed message delivered after accepting the request: %s", trunc(b))
		}
	})

	t.Run("realtime_after_access_loss", func(t *testing.T) { testRealtimeAccessLoss(t, w.forTest(t)) })
}

func merge(a, b map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range a {
		out[k] = v
	}
	for k, v := range b {
		out[k] = v
	}
	return out
}
