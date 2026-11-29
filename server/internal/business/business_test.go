package business_test

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"webster/server/internal/adapters/payment"
	"webster/server/internal/business"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// shop sets up a seller with an active business accepting orders and bookings, two products and one service.
type shop struct {
	owner      *testkit.User
	businessID string
	p1, p2     string // p1: ₩32,000 stock 5; p2: ₩18,000 unlimited
	service    string
}

func newShop(t *testing.T, env *testkit.Env) shop {
	t.Helper()
	s := shop{owner: env.NewUser()}
	s.businessID = s.owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics",
		"description": "Handmade", "accepts_orders": true, "accepts_bookings": true, "phone": "02-000-0000",
		"hours":   map[string]any{"tue": []any{map[string]any{"open": "11:00", "close": "19:00"}}},
		"address": map[string]any{"line1": "Seoul", "country": "KR"}}).Expect(http.StatusOK).Str("id")
	s.p1 = s.owner.Post("/v1/me/business/products", map[string]any{"title": "Moon jar", "price_amount": 32000, "stock": 5,
		"description": "White porcelain"}).Expect(http.StatusCreated).Str("id")
	s.p2 = s.owner.Post("/v1/me/business/products", map[string]any{"title": "Tea cup", "price_amount": 18000}).
		Expect(http.StatusCreated).Str("id")
	all := map[string]any{}
	for _, d := range []string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"} {
		all[d] = []any{map[string]any{"start": "09:00", "end": "18:00"}}
	}
	s.service = s.owner.Post("/v1/me/business/services", map[string]any{"title": "Wheel class", "duration_minutes": 60,
		"price_amount": 65000, "capacity": 1, "availability": all}).Expect(http.StatusCreated).Str("id")
	return s
}

// publishShopSite creates a site from the official `shop` starter, syncs the catalog block with the real product
// ids (the seeder's generator) and publishes it through the real sandboxed compiler.
func publishShopSite(t *testing.T, s shop, products []business.CatalogProduct) (siteID string) {
	t.Helper()
	site := s.owner.Post("/v1/studio/sites", map[string]any{"kind": "business", "title": "Clay & Co.", "starter": "shop",
		"visibility": "public"}).Expect(http.StatusCreated)
	siteID = site.Str("id")
	src := s.owner.Get("/v1/studio/sites/" + siteID + "/files/main.wview").Expect(http.StatusOK).Str("content")
	if !strings.Contains(src, `name: "Clay & Co.",`) || !strings.Contains(src, "@webster/templates/shop") {
		t.Fatalf("starter not personalised: %s", src)
	}
	if !business.HasCatalogBlock(src, "products") {
		t.Fatal("shop starter has no products block")
	}
	src = business.SyncCatalogBlock(src, "products", business.ProductsBlock(products))
	sitestest.PutFiles(t, s.owner, siteID, map[string]string{"main.wview": src})
	ver := sitestest.SaveVersion(t, s.owner, siteID, "catalog")
	sitestest.PublishVersion(t, s.owner, siteID, ver)
	return siteID
}

func idem(c *testkit.User, key string) *testkit.Client { return c.WithHeader("Idempotency-Key", key) }

func TestCatalogBlockMatchesTemplatesFixture(t *testing.T) {
	want, err := os.ReadFile("../../../packages/templates/test/fixtures/catalog-block.wview")
	if err != nil {
		t.Skipf("packages/templates not available: %v", err)
	}
	cmp, compare := int64(52000), int64(65000)
	got := business.ProductsBlock([]business.CatalogProduct{
		{ID: "prd_01JC0FFEE0000000000000000A", Title: "달항아리 Moon jar", Price: 48000, Currency: "KRW", CompareAt: &cmp, Badge: "NEW",
			Description: `백자 18cm {한정} "수제" \ 1점`},
		{ID: "prd_01JC0FFEE0000000000000000B", Title: "Tea cup", Price: 18000, SoldOut: true},
	}) + "\n" + business.ServicesBlock([]business.CatalogService{
		{ID: "svc_01JC0FFEE0000000000000000A", Title: "Wheel class", Minutes: 120, Price: &compare, Description: "Two hours at the wheel."},
		{ID: "svc_01JC0FFEE0000000000000000B", Title: "Studio visit", Minutes: 30},
	}) + "\n"
	if got != string(want) {
		t.Fatalf("catalog block differs from the templates fixture:\n%s\n---\n%s", got, want)
	}
	src := "a\n// webster:catalog products — x\nfill products = []\n\n// webster:end products\nb\n"
	out := business.SyncCatalogBlock(src, "products", business.ProductsBlock(nil))
	if !strings.HasPrefix(out, "a\n// webster:catalog products — generated") || !strings.HasSuffix(out, "// webster:end products\nb\n") {
		t.Fatalf("replace: %q", out)
	}
	if out := business.SyncCatalogBlock("x", "services", "B"); out != "x\n\nB\n" {
		t.Fatalf("append: %q", out)
	}
}

// TestTemplateStartersPublish: every official template starter (createSite `starter`) compiles in the sandbox and
// publishes, with the project title written into the template's `// webster:title` argument.
func TestTemplateStartersPublish(t *testing.T) {
	env := testkit.Start(t)
	kinds := map[string]string{"personal": "profile", "linkinbio": "profile", "gallery": "portfolio", "creator": "portfolio",
		"storybook": "story", "invitation": "page", "cafe": "business", "shop": "business", "service": "business", "company": "business"}
	for name, kind := range kinds {
		u := env.NewUser()
		id := u.Post("/v1/studio/sites", map[string]any{"kind": kind, "title": "My " + name + " {x}", "starter": name,
			"visibility": "public"}).Expect(http.StatusCreated).Str("id")
		src := u.Get("/v1/studio/sites/" + id + "/files/main.wview").Expect(http.StatusOK).Str("content")
		if !strings.Contains(src, `"My `+name+` \{x\}",  // webster:title`) {
			t.Fatalf("%s: title not written into the template argument:\n%s", name, src)
		}
		p := sitestest.PublishVersion(t, u, id, sitestest.SaveVersion(t, u, id, "starter"))
		if len(p.Pages) < 1 {
			t.Fatalf("%s: no pages", name)
		}
	}
}

func TestBusinessProfileAndCatalog(t *testing.T) {
	env := testkit.Start(t)
	owner, other := env.NewUser(), env.NewUser()
	owner.Get("/v1/me/business").ExpectError(http.StatusNotFound, "not_found")
	owner.Post("/v1/me/business/products", map[string]any{"title": "x", "price_amount": 1}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	env.Client().Put("/v1/me/business", map[string]any{"name": "x", "category": "shop"}).ExpectError(http.StatusUnauthorized, "unauthenticated")
	owner.Put("/v1/me/business", map[string]any{"name": "x", "category": "Bad Category"}).Expect(http.StatusBadRequest)
	owner.Put("/v1/me/business", map[string]any{"name": "x", "category": "shop", "timezone": "Mars/Base"}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Put("/v1/me/business", map[string]any{"name": "x", "category": "shop",
		"hours": map[string]any{"mon": []any{map[string]any{"open": "18:00", "close": "09:00"}}}}).ExpectError(http.StatusBadRequest, "validation_failed")

	b := owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics", "email": "hi@clay.test"}).Expect(http.StatusOK).Map()
	id := b["id"].(string)
	if b["status"] != "active" || b["accepts_orders"] != false || b["currency"] != "KRW" || b["timezone"] != "Asia/Seoul" {
		t.Fatalf("defaults: %v", b)
	}
	// Absent members keep their value; explicit null clears.
	b = owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co", "category": "ceramics", "accepts_orders": true}).Expect(http.StatusOK).Map()
	if b["id"] != id || b["email"] != "hi@clay.test" || b["accepts_orders"] != true {
		t.Fatalf("update: %v", b)
	}
	b = owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co", "category": "ceramics", "email": nil}).Expect(http.StatusOK).Map()
	if b["email"] != nil {
		t.Fatalf("clear: %v", b)
	}
	// site_id must be the owner's own site.
	foreign := sitestest.CreateSite(t, other, sitestest.Sample("business"), sitestest.Options{})
	owner.Put("/v1/me/business", map[string]any{"name": "Clay", "category": "ceramics", "site_id": foreign}).ExpectError(http.StatusBadRequest, "validation_failed")
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.search.index' AND payload->'data'->>'doc_id' = $1`, id); n != 3 {
		t.Fatalf("search.index events: %d", n)
	}

	env.Client().Get("/v1/businesses/" + id).Expect(http.StatusOK)
	p := owner.Post("/v1/me/business/products", map[string]any{"title": "Moon jar", "price_amount": 32000, "stock": 0,
		"variants": []any{map[string]any{"name": "Small", "price_amount": 30000, "stock": 2}, map[string]any{"name": "Large"}}}).Expect(http.StatusCreated).Map()
	pid := p["id"].(string)
	if p["in_stock"] != false || len(p["variants"].([]any)) != 2 || p["price"].(map[string]any)["amount"].(float64) != 32000 {
		t.Fatalf("product: %v", p)
	}
	draft := owner.Post("/v1/me/business/products", map[string]any{"title": "Draft", "price_amount": 1, "status": "draft"}).Expect(http.StatusCreated).Str("id")
	// Public listing shows active products only; drafts are owner-only.
	list := env.Client().Get("/v1/businesses/" + id + "/products").Expect(http.StatusOK).Map()["items"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["id"] != pid {
		t.Fatalf("public list: %v", list)
	}
	env.Client().Get("/v1/businesses/"+id+"/products?status=draft").ExpectError(http.StatusForbidden, "forbidden")
	if items := owner.Get("/v1/businesses/" + id + "/products?status=draft").Expect(http.StatusOK).Map()["items"].([]any); len(items) != 1 {
		t.Fatalf("draft list: %v", items)
	}
	env.Client().Get("/v1/products/"+draft).ExpectError(http.StatusNotFound, "not_found")
	other.Patch("/v1/products/"+pid, map[string]any{"title": "hijack"}).ExpectError(http.StatusForbidden, "forbidden")
	// Variants are replaced as a set; ids keep rows.
	v0 := p["variants"].([]any)[0].(map[string]any)["id"].(string)
	p = owner.Patch("/v1/products/"+pid, map[string]any{"stock": 3, "variants": []any{map[string]any{"id": v0, "name": "Small", "stock": 1}}}).Expect(http.StatusOK).Map()
	if p["in_stock"] != true || len(p["variants"].([]any)) != 1 || p["variants"].([]any)[0].(map[string]any)["id"] != v0 {
		t.Fatalf("variants: %v", p)
	}
	owner.Patch("/v1/products/"+pid, map[string]any{"variants": []any{map[string]any{"id": "prv_01JC0FFEE0000000000000000A", "name": "x"}}}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	// Pagination.
	for i := 0; i < 3; i++ {
		owner.Post("/v1/me/business/products", map[string]any{"title": fmt.Sprintf("Cup %d", i), "price_amount": 1000}).Expect(http.StatusCreated)
	}
	page := env.Client().Get("/v1/businesses/" + id + "/products?limit=2").Expect(http.StatusOK).Map()
	cur := page["next_cursor"].(string)
	page2 := env.Client().Get("/v1/businesses/" + id + "/products?limit=2&cursor=" + url.QueryEscape(cur)).Expect(http.StatusOK).Map()
	if len(page["items"].([]any))+len(page2["items"].([]any)) != 4 || page2["next_cursor"] != nil {
		t.Fatalf("pages: %v %v", page, page2)
	}
	owner.Delete("/v1/products/" + pid).Expect(http.StatusNoContent)
	env.Client().Get("/v1/products/"+pid).ExpectError(http.StatusNotFound, "not_found")
	if owner.Get("/v1/products/"+pid).Expect(http.StatusOK).Str("status") != "archived" {
		t.Fatal("archived")
	}

	// Services and availability.
	owner.Post("/v1/me/business/services", map[string]any{"title": "x", "duration_minutes": 30,
		"availability": map[string]any{"mon": []any{map[string]any{"start": "18:00", "end": "09:00"}}}}).ExpectError(http.StatusBadRequest, "validation_failed")
	sid := owner.Post("/v1/me/business/services", map[string]any{"title": "Wheel class", "duration_minutes": 90, "capacity": 2,
		"availability": map[string]any{"sat": []any{map[string]any{"start": "10:00", "end": "13:00"}},
			"exceptions": []any{map[string]any{"date": "2099-01-03", "closed": true}}}}).Expect(http.StatusCreated).Str("id")
	if items := env.Client().Get("/v1/businesses/" + id + "/services").Expect(http.StatusOK).Map()["items"].([]any); len(items) != 1 {
		t.Fatalf("services: %v", items)
	}
	from := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339)
	to := time.Now().UTC().Add(15 * 24 * time.Hour).Format(time.RFC3339)
	av := env.Client().Get("/v1/services/" + sid + "/availability?from=" + url.QueryEscape(from) + "&to=" + url.QueryEscape(to)).Expect(http.StatusOK).Map()
	slots := av["items"].([]any)
	if len(slots) < 2*2 || len(slots) > 3*2 || av["timezone"] != "Asia/Seoul" {
		t.Fatalf("slots: %d %v", len(slots), av)
	}
	first := slots[0].(map[string]any)
	st, _ := time.Parse(time.RFC3339, first["start"].(string))
	if loc, _ := time.LoadLocation("Asia/Seoul"); st.In(loc).Weekday() != time.Saturday || st.In(loc).Hour() != 10 || first["remaining"].(float64) != 2 {
		t.Fatalf("slot: %v", first)
	}
	env.Client().Get("/v1/services/"+sid+"/availability?from="+url.QueryEscape(from)+"&to="+
		url.QueryEscape(time.Now().Add(60*24*time.Hour).UTC().Format(time.RFC3339))).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Delete("/v1/services/" + sid).Expect(http.StatusNoContent)
	env.Client().Get("/v1/services/"+sid).ExpectError(http.StatusNotFound, "not_found")

	// A viewer blocked by the owner does not see the business.
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, other.ID)
	other.Get("/v1/businesses/"+id).ExpectError(http.StatusNotFound, "not_found")
	other.Get("/v1/businesses/"+id+"/products").ExpectError(http.StatusNotFound, "not_found")
}

// TestShopCrossAccount is the end-to-end commerce flow across accounts: the owner publishes a shop from the official
// template with the real product ids, a buyer adds to cart through the platform-action endpoint (with via_site_id),
// checks out with the fake provider, replays the checkout idempotently, hits out-of-stock and a decline; the owner
// sees and fulfils the order.
func TestShopCrossAccount(t *testing.T) {
	env := testkit.Start(t)
	s := newShop(t, env)
	buyer, stranger := env.NewUser(), env.NewUser()
	siteID := publishShopSite(t, s, []business.CatalogProduct{{ID: s.p1, Title: "Moon jar", Price: 32000}, {ID: s.p2, Title: "Tea cup", Price: 18000}})
	s.owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics", "site_id": siteID}).Expect(http.StatusOK)
	strangerSite, _ := sitestest.Publish(t, env, stranger, sitestest.Sample("business"))

	env.Client().Post("/v1/cart/items", map[string]any{"product_id": s.p1}).ExpectError(http.StatusUnauthorized, "unauthenticated")
	// R-7.7: the product must belong to the business of the site's owner.
	buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p1, "via_site_id": strangerSite}).ExpectError(http.StatusForbidden, "forbidden")
	buyer.Post("/v1/cart/items", map[string]any{"product_id": "prd_01JC0FFEE0000000000000000Z"}).ExpectError(http.StatusBadRequest, "validation_failed")

	add := buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p1, "quantity": 2, "via_site_id": siteID}).Expect(http.StatusOK).Map()
	if add["quantity"].(float64) != 2 || add["item_count"].(float64) != 2 {
		t.Fatalf("add: %v", add)
	}
	add = buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p2, "via_site_id": siteID}).Expect(http.StatusOK).Map()
	cart := add["cart"].(map[string]any)
	cartID := cart["id"].(string)
	if add["item_count"].(float64) != 3 || cart["subtotal"].(map[string]any)["amount"].(float64) != 82000 ||
		cart["business"].(map[string]any)["site_id"] != siteID {
		t.Fatalf("cart: %v", add)
	}
	// Out of stock: 2 in the cart + 4 more > 5.
	buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p1, "quantity": 4}).ExpectError(http.StatusUnprocessableEntity, "out_of_stock")
	if n := len(buyer.Get("/v1/carts").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("carts: %d", n)
	}
	stranger.Get("/v1/carts/"+cartID).ExpectError(http.StatusNotFound, "not_found")
	items := buyer.Get("/v1/carts/" + cartID).Expect(http.StatusOK).Map()["items"].([]any)
	line2 := items[1].(map[string]any)["id"].(string)
	buyer.Patch("/v1/carts/"+cartID+"/items/"+line2, map[string]any{"quantity": 3}).Expect(http.StatusOK)
	c := buyer.Delete("/v1/carts/" + cartID + "/items/" + line2).Expect(http.StatusOK).Map()
	if c["item_count"].(float64) != 2 {
		t.Fatalf("after remove: %v", c)
	}
	buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p2, "via_site_id": siteID}).Expect(http.StatusOK)

	// Checkout: Idempotency-Key is required.
	buyer.Post("/v1/checkout", map[string]any{"business_id": s.businessID}).ExpectError(http.StatusBadRequest, "validation_failed")
	key := "chk-" + buyer.ID
	res := idem(buyer, key).Post("/v1/checkout", map[string]any{"business_id": s.businessID, "via_site_id": siteID,
		"shipping":   map[string]any{"name": "Buyer", "phone": "010-0000-0000", "address": map[string]any{"line1": "Seoul", "country": "KR"}},
		"buyer_note": "Gift wrap please"}).Expect(http.StatusCreated)
	out := res.Map()
	order := out["order"].(map[string]any)
	orderID := order["id"].(string)
	if out["status"] != "completed" || order["status"] != "paid" || order["total"].(map[string]any)["amount"].(float64) != 82000 ||
		out["payment"].(map[string]any)["status"] != "succeeded" || out["payment"].(map[string]any)["provider"] != "fake" {
		t.Fatalf("checkout: %v", out)
	}
	if n := env.QueryInt(`SELECT stock FROM products WHERE id = $1`, s.p1); n != 3 {
		t.Fatalf("stock after checkout: %d", n)
	}
	// Replay: same response, no second order or charge.
	rep := idem(buyer, key).Post("/v1/checkout", map[string]any{"business_id": s.businessID, "via_site_id": siteID,
		"shipping":   map[string]any{"name": "Buyer", "phone": "010-0000-0000", "address": map[string]any{"line1": "Seoul", "country": "KR"}},
		"buyer_note": "Gift wrap please"}).Expect(http.StatusCreated)
	if rep.Header.Get("Idempotent-Replayed") != "true" || rep.Map()["order"].(map[string]any)["id"] != orderID {
		t.Fatalf("replay: %v %s", rep.Header, rep.Body)
	}
	idem(buyer, key).Post("/v1/checkout", map[string]any{"business_id": s.businessID}).ExpectError(http.StatusConflict, "idempotency_conflict")
	if n := env.QueryInt(`SELECT count(*) FROM orders WHERE buyer_id = $1`, buyer.ID); n != 1 {
		t.Fatalf("orders: %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.buyer_id = $1`, buyer.ID); n != 1 {
		t.Fatalf("payments: %d", n)
	}
	// The cart is gone; checking out again has nothing to buy.
	idem(buyer, key+"-2").Post("/v1/checkout", map[string]any{"business_id": s.businessID}).ExpectError(http.StatusUnprocessableEntity, "not_supported")

	// The owner sees and fulfils the order; the buyer cannot change it.
	orders := s.owner.Get("/v1/me/business/orders").Expect(http.StatusOK).Map()["items"].([]any)
	if len(orders) != 1 || orders[0].(map[string]any)["id"] != orderID || orders[0].(map[string]any)["buyer"].(map[string]any)["id"] != buyer.ID {
		t.Fatalf("seller orders: %v", orders)
	}
	if n := len(s.owner.Get("/v1/me/business/orders?status=fulfilled").Expect(http.StatusOK).Map()["items"].([]any)); n != 0 {
		t.Fatalf("status filter: %d", n)
	}
	buyer.Patch("/v1/orders/"+orderID, map[string]any{"status": "fulfilled"}).ExpectError(http.StatusForbidden, "forbidden")
	stranger.Get("/v1/orders/"+orderID).ExpectError(http.StatusNotFound, "not_found")
	buyer.Post("/v1/orders/"+orderID+"/cancel", nil).ExpectError(http.StatusConflict, "conflict")
	if s.owner.Patch("/v1/orders/"+orderID, map[string]any{"status": "fulfilled"}).Expect(http.StatusOK).Str("status") != "fulfilled" {
		t.Fatal("fulfil")
	}
	s.owner.Patch("/v1/orders/"+orderID, map[string]any{"status": "fulfilled"}).ExpectError(http.StatusConflict, "conflict")
	if mine := buyer.Get("/v1/orders").Expect(http.StatusOK).Map()["items"].([]any); len(mine) != 1 || mine[0].(map[string]any)["status"] != "fulfilled" {
		t.Fatalf("buyer orders: %v", mine)
	}
	payID := out["payment"].(map[string]any)["id"].(string)
	buyer.Get("/v1/payments/" + payID).Expect(http.StatusOK)
	s.owner.Get("/v1/payments/" + payID).Expect(http.StatusOK)
	stranger.Get("/v1/payments/"+payID).ExpectError(http.StatusNotFound, "not_found")
	// Refund through the adapter.
	if s.owner.Patch("/v1/orders/"+orderID, map[string]any{"status": "refunded"}).Expect(http.StatusOK).Str("status") != "refunded" {
		t.Fatal("refund")
	}
	if buyer.Get("/v1/payments/"+payID).Expect(http.StatusOK).Str("status") != "refunded" {
		t.Fatal("payment refunded")
	}

	// A provider decline (the fake declines amounts ending in 99) rolls the checkout back: no order, stock kept,
	// the cart stays open.
	dp := s.owner.Post("/v1/me/business/products", map[string]any{"title": "Seconds", "price_amount": 10099, "stock": 2}).Expect(http.StatusCreated).Str("id")
	buyer.Post("/v1/cart/items", map[string]any{"product_id": dp}).Expect(http.StatusOK)
	idem(buyer, key+"-3").Post("/v1/checkout", map[string]any{"business_id": s.businessID}).ExpectError(http.StatusUnprocessableEntity, "payment_failed")
	if n := env.QueryInt(`SELECT stock FROM products WHERE id = $1`, dp); n != 2 {
		t.Fatalf("stock after decline: %d", n)
	}
	if n := len(buyer.Get("/v1/carts").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("cart after decline: %d", n)
	}
	// Orders paused: cart.add is refused.
	s.owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics", "accepts_orders": false}).Expect(http.StatusOK)
	buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p2}).ExpectError(http.StatusUnprocessableEntity, "not_supported")

	// Events for notifications and search.
	for _, subj := range []string{"webster.business.order_placed", "webster.business.order_updated", "webster.business.payment_updated"} {
		if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = $1`, subj); n == 0 {
			t.Errorf("no %s event", subj)
		}
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.business.order_placed'
		AND payload->'data'->>'seller_id' = $1 AND payload->'data'->>'buyer_id' = $2`, s.owner.ID, buyer.ID); n != 1 {
		t.Fatalf("order_placed payload")
	}
}

func TestBookingsAndInquiries(t *testing.T) {
	env := testkit.Start(t)
	s := newShop(t, env)
	buyer, buyer2 := env.NewUser(), env.NewUser()
	from := time.Now().UTC().Add(48 * time.Hour)
	av := env.Client().Get("/v1/services/" + s.service + "/availability?from=" + url.QueryEscape(from.Format(time.RFC3339)) +
		"&to=" + url.QueryEscape(from.Add(72*time.Hour).Format(time.RFC3339))).Expect(http.StatusOK).Map()["items"].([]any)
	slot := av[0].(map[string]any)["start"].(string)

	buyer.Post("/v1/services/"+s.service+"/bookings", map[string]any{"slot": "2020-01-01T10:00:00Z"}).ExpectError(http.StatusUnprocessableEntity, "slot_unavailable")
	res := buyer.Post("/v1/services/"+s.service+"/bookings", map[string]any{"slot": slot, "note": "First time!"}).Expect(http.StatusCreated).Map()
	bk := res["booking"].(map[string]any)
	if res["status"] != "requested" || bk["status"] != "requested" || bk["service"].(map[string]any)["id"] != s.service {
		t.Fatalf("booking: %v", res)
	}
	buyer.Post("/v1/services/"+s.service+"/bookings", map[string]any{"slot": slot}).ExpectError(http.StatusConflict, "conflict")
	// "Please propose a time": no slot, no body.
	buyer2.Post("/v1/services/"+s.service+"/bookings", nil).Expect(http.StatusCreated)
	b2 := buyer2.Post("/v1/services/"+s.service+"/bookings", map[string]any{"slot": slot}).Expect(http.StatusCreated).Map()["booking"].(map[string]any)

	list := s.owner.Get("/v1/me/business/bookings?status=requested").Expect(http.StatusOK).Map()["items"].([]any)
	if len(list) != 3 {
		t.Fatalf("owner bookings: %d", len(list))
	}
	if n := len(s.owner.Get("/v1/me/business/bookings?from=" + url.QueryEscape(slot)).Expect(http.StatusOK).Map()["items"].([]any)); n != 2 {
		t.Fatalf("from filter: %d", n)
	}
	buyer.Patch("/v1/bookings/"+bk["id"].(string), map[string]any{"status": "confirmed"}).ExpectError(http.StatusForbidden, "forbidden")
	if s.owner.Patch("/v1/bookings/"+bk["id"].(string), map[string]any{"status": "confirmed", "owner_note": "See you!"}).
		Expect(http.StatusOK).Str("status") != "confirmed" {
		t.Fatal("confirm")
	}
	// Capacity 1: the second request for the same slot cannot be confirmed, and new requests are refused.
	s.owner.Patch("/v1/bookings/"+b2["id"].(string), map[string]any{"status": "confirmed"}).ExpectError(http.StatusUnprocessableEntity, "slot_unavailable")
	env.NewUser().Post("/v1/services/"+s.service+"/bookings", map[string]any{"slot": slot}).ExpectError(http.StatusUnprocessableEntity, "slot_unavailable")
	s.owner.Patch("/v1/bookings/"+b2["id"].(string), map[string]any{"status": "declined"}).Expect(http.StatusOK)
	s.owner.Patch("/v1/bookings/"+b2["id"].(string), map[string]any{"status": "confirmed"}).ExpectError(http.StatusConflict, "conflict")
	mine := buyer.Get("/v1/me/bookings").Expect(http.StatusOK).Map()["items"].([]any)
	if len(mine) != 1 || mine[0].(map[string]any)["owner_note"] != "See you!" {
		t.Fatalf("my bookings: %v", mine)
	}
	if buyer.Post("/v1/bookings/"+bk["id"].(string)+"/cancel", nil).Expect(http.StatusOK).Str("status") != "cancelled" {
		t.Fatal("cancel")
	}
	buyer.Post("/v1/bookings/"+bk["id"].(string)+"/cancel", nil).ExpectError(http.StatusConflict, "conflict")
	// Bookings off.
	s.owner.Put("/v1/me/business", map[string]any{"name": "Clay & Co.", "category": "ceramics", "accepts_bookings": false}).Expect(http.StatusOK)
	buyer.Post("/v1/services/"+s.service+"/bookings", nil).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject IN ('webster.business.booking_requested', 'webster.business.booking_updated')`); n < 6 {
		t.Fatalf("booking events: %d", n)
	}

	// Inquiries.
	env.Client().Post("/v1/businesses/"+s.businessID+"/inquiries", map[string]any{"subject": "x", "body": "y"}).ExpectError(http.StatusUnauthorized, "unauthenticated")
	inq := buyer.Post("/v1/businesses/"+s.businessID+"/inquiries", map[string]any{"subject": "Wholesale?", "body": "Do you sell 50 cups?",
		"product_id": s.p2, "contact": map[string]any{"email": "buyer@example.test"}}).Expect(http.StatusCreated).Map()
	buyer.Post("/v1/businesses/"+s.businessID+"/inquiries", map[string]any{"subject": "x", "body": "y", "product_id": "prd_01JC0FFEE0000000000000000Z"}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	inqs := s.owner.Get("/v1/me/business/inquiries?status=open").Expect(http.StatusOK).Map()["items"].([]any)
	if len(inqs) != 1 || inqs[0].(map[string]any)["user"].(map[string]any)["id"] != buyer.ID {
		t.Fatalf("inquiries: %v", inqs)
	}
	buyer.Patch("/v1/inquiries/"+inq["id"].(string), map[string]any{"status": "closed"}).ExpectError(http.StatusForbidden, "forbidden")
	s.owner.Patch("/v1/inquiries/"+inq["id"].(string), map[string]any{"status": "answered"}).Expect(http.StatusOK)
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.business.inquiry_created'`); n != 1 {
		t.Fatalf("inquiry events: %d", n)
	}
}

// TestPaymentWebhooks: signed fake-provider webhooks move payments and orders; bad signatures are 403; duplicates are
// ignored. The pending order is created directly (the fake provider needs a client token for 3-D Secure).
func TestPaymentWebhooks(t *testing.T) {
	env := testkit.Start(t)
	s := newShop(t, env)
	buyer := env.NewUser()
	fake, ok := env.Deps.Payment.(*payment.Fake)
	if !ok {
		t.Fatalf("payment provider %T", env.Deps.Payment)
	}
	env.Exec(`UPDATE products SET stock = 3 WHERE id = $1`, s.p1)
	env.Exec(`INSERT INTO orders (id, business_id, buyer_id, status, currency, subtotal_amount, total_amount, seller_snapshot,
		buyer_snapshot, placed_at) VALUES ('ord_01JC0FFEE0000000000000000A', $1, $2, 'pending_payment', 'KRW', 32000, 32000,
		'{"name":"Clay"}', '{"name":"B"}', now() - interval '1 hour')`, s.businessID, buyer.ID)
	env.Exec(`INSERT INTO order_items (order_id, product_id, title, unit_price, quantity, line_total)
		VALUES ('ord_01JC0FFEE0000000000000000A', $1, 'Moon jar', 32000, 1, 32000)`, s.p1)
	ref := fake.Ref("pay_01JC0FFEE0000000000000000A")
	env.Exec(`INSERT INTO payments (id, order_id, provider, provider_ref, status, amount, currency, next_action)
		VALUES ('pay_01JC0FFEE0000000000000000A', 'ord_01JC0FFEE0000000000000000A', 'fake', $1, 'requires_action', 32000, 'KRW',
		'{"type":"redirect","url":"https://fake-payments.invalid/3ds"}')`, ref)

	body := []byte(`{"id":"evt_fake_1","provider_ref":"` + ref + `","status":"succeeded","amount":32000}`)
	hook := func(sig string, b []byte) *testkit.Response {
		return env.Client().WithHeader("X-Fake-Signature", sig).Post("/v1/payments/webhooks/fake", rawJSON(b))
	}
	hook("bad", body).ExpectError(http.StatusForbidden, "forbidden")
	env.Client().WithHeader("X-Fake-Signature", fake.Sign(body)).Post("/v1/payments/webhooks/stripe", rawJSON(body)).ExpectError(http.StatusNotFound, "not_found")
	hook(fake.Sign(body), body).Expect(http.StatusNoContent)
	hook(fake.Sign(body), body).Expect(http.StatusNoContent) // duplicate delivery
	if st := buyer.Get("/v1/orders/ord_01JC0FFEE0000000000000000A").Expect(http.StatusOK).Str("status"); st != "paid" {
		t.Fatalf("order after webhook: %s", st)
	}
	if n := env.QueryInt(`SELECT count(*) FROM payment_webhook_events WHERE provider = 'fake'`); n != 1 {
		t.Fatalf("dedupe rows: %d", n)
	}
	// The stale-order job cancels unpaid orders older than 30 minutes and releases their stock.
	env.Exec(`INSERT INTO orders (id, business_id, buyer_id, status, currency, subtotal_amount, total_amount, seller_snapshot,
		buyer_snapshot, placed_at) VALUES ('ord_01JC0FFEE0000000000000000B', $1, $2, 'pending_payment', 'KRW', 32000, 32000,
		'{"name":"Clay"}', '{"name":"B"}', now() - interval '1 hour')`, s.businessID, buyer.ID)
	env.Exec(`INSERT INTO order_items (order_id, product_id, title, unit_price, quantity, line_total)
		VALUES ('ord_01JC0FFEE0000000000000000B', $1, 'Moon jar', 32000, 2, 64000)`, s.p1)
	if err := env.App.Scheduler.RunJob(context.Background(), "business.cancel_stale_orders"); err != nil {
		t.Fatal(err)
	}
	if st := buyer.Get("/v1/orders/ord_01JC0FFEE0000000000000000B").Expect(http.StatusOK).Str("status"); st != "cancelled" {
		t.Fatalf("stale order: %s", st)
	}
	if n := env.QueryInt(`SELECT stock FROM products WHERE id = $1`, s.p1); n != 5 {
		t.Fatalf("stock released: %d", n)
	}
}

type rawJSON []byte

func (r rawJSON) MarshalJSON() ([]byte, error) { return r, nil }
