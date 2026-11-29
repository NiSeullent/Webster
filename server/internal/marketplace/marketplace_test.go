package marketplace_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"webster/server/internal/adapters/payment"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

const cardTemplate = `webster 1.0

template NameCard(name: string, tagline: string = "") {
  site { kind: page }
  page home "Home" {
    Section(fill: viewport) {
      Heading(level: 1) { name }
      Text { tagline }
    }
  }
}
`

func templateProject(name string) map[string]string {
	return map[string]string{
		"tpl/card.wtemplate": cardTemplate,
		"main.wview": "webster 1.0\n\nimport template NameCard from \"./tpl/card.wtemplate\"\n\nsite {\n  title: \"Card demo\"\n" +
			"  template: NameCard(name: \"" + name + "\", tagline: \"Hello\")\n}\n",
	}
}

const pillLib = `webster 1.0

component Pill(text: string) {
  Badge(tone: accent) { text }
}
`

// listing publishes a seller project and lists it; it returns the listing id.
func listing(t *testing.T, seller *testkit.User, env *testkit.Env, files map[string]string, body map[string]any, entry string) (string, string) {
	t.Helper()
	p := sitestest.PublishFull(t, env, seller, files, sitestest.Options{Kind: "page", Title: "Demo"})
	body["source_site_id"] = p.SiteID
	body["first_version"] = map[string]any{"source_version_id": p.VersionID, "version": "1.0.0", "entry": entry, "changelog": "First"}
	l := seller.Post("/v1/marketplace/listings", body).Expect(http.StatusCreated).Map()
	return l["id"].(string), p.SiteID
}

func TestListingLifecycleAndInstall(t *testing.T) {
	env := testkit.Start(t)
	seller, buyer, other := env.NewUser(), env.NewUser(), env.NewUser()

	lid, srcSite := listing(t, seller, env, templateProject("Mina"), map[string]any{"kind": "template", "title": "Name Card",
		"summary": "A one-page card", "tags": []any{"Card", "#profile"}, "category": "personal", "license": "commercial"}, "NameCard")
	l := seller.Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK).Map()
	cv := l["current_version"].(map[string]any)
	if l["status"] != "draft" || cv["entry"] != "NameCard" || len(cv["files"].([]any)) != 2 || l["viewer"].(map[string]any)["is_seller"] != true ||
		strings.Join(toStrings(l["tags"]), ",") != "card,profile" {
		t.Fatalf("listing: %v", l)
	}
	// Drafts are the seller's.
	buyer.Get("/v1/marketplace/listings/"+lid).ExpectError(http.StatusNotFound, "not_found")
	if n := len(env.Client().Get("/v1/marketplace/listings").Expect(http.StatusOK).Map()["items"].([]any)); n != 0 {
		t.Fatalf("browse drafts: %d", n)
	}
	buyer.Patch("/v1/marketplace/listings/"+lid, map[string]any{"title": "x"}).ExpectError(http.StatusNotFound, "not_found")
	seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": "published"}).Expect(http.StatusOK)
	other.Patch("/v1/marketplace/listings/"+lid, map[string]any{"title": "x"}).ExpectError(http.StatusForbidden, "forbidden")

	// Browse / search / filter (anonymous).
	browse := func(q string) []any {
		return env.Client().Get("/v1/marketplace/listings" + q).Expect(http.StatusOK).Map()["items"].([]any)
	}
	if len(browse("")) != 1 || len(browse("?kind=template&q=card&price=free&tag=card&category=personal")) != 1 ||
		len(browse("?kind=design")) != 0 || len(browse("?price=paid")) != 0 || len(browse("?q=nothing")) != 0 || len(browse("?sort=rating")) != 1 {
		t.Fatal("browse filters")
	}
	env.Client().Get("/v1/marketplace/listings/" + lid + "/versions").Expect(http.StatusOK)

	// Acquire (free) → install into the buyer's own project → the buyer uses it and publishes.
	env.Client().Post("/v1/marketplace/listings/"+lid+"/acquire", nil).ExpectError(http.StatusUnauthorized, "unauthenticated")
	seller.Post("/v1/marketplace/listings/"+lid+"/acquire", nil).ExpectError(http.StatusConflict, "conflict")
	acq := buyer.Post("/v1/marketplace/listings/"+lid+"/acquire", nil).Expect(http.StatusCreated).Map()
	acqID := acq["id"].(string)
	if acq["status"] != "completed" || acq["payment"] != nil || acq["listing"].(map[string]any)["id"] != lid {
		t.Fatalf("acquire: %v", acq)
	}
	buyer.Post("/v1/marketplace/listings/"+lid+"/acquire", nil).ExpectError(http.StatusConflict, "already_exists")
	if v := buyer.Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK).Map()["viewer"].(map[string]any); v["acquired"] != true || v["acquisition_id"] != acqID {
		t.Fatalf("viewer: %v", v)
	}
	mySite := sitestest.CreateSite(t, buyer, map[string]string{"main.wview": "webster 1.0\nsite { title: \"Mine\" }\npage home \"Home\" { Section(fill: viewport) { Heading(level: 1) { \"x\" } } }\n"}, sitestest.Options{})
	other.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": mySite}).ExpectError(http.StatusNotFound, "not_found")
	buyer.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": srcSite}).ExpectError(http.StatusNotFound, "not_found")
	inst := buyer.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": mySite}).Expect(http.StatusOK).Map()
	if inst["install_path"] != "vendor/name-card" || len(inst["files"].([]any)) != 1 ||
		inst["files"].([]any)[0].(map[string]any)["path"] != "vendor/name-card/tpl/card.wtemplate" {
		t.Fatalf("install: %v", inst)
	}
	buyer.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": mySite}).ExpectError(http.StatusConflict, "conflict")
	buyer.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": mySite, "overwrite": true}).Expect(http.StatusOK)
	buyer.Post("/v1/marketplace/acquisitions/"+acqID+"/install", map[string]any{"site_id": mySite, "install_path": "../x"}).Expect(http.StatusBadRequest)
	sitestest.PutFiles(t, buyer, mySite, map[string]string{"main.wview": "webster 1.0\n\nimport template NameCard from \"./vendor/name-card/tpl/card.wtemplate\"\n\n" +
		"site {\n  title: \"Mine\"\n  template: NameCard(name: \"Buyer\")\n}\n"})
	pub := sitestest.PublishVersion(t, buyer, mySite, sitestest.SaveVersion(t, buyer, mySite, "with template"))
	if len(pub.Pages) != 1 || pub.Pages[0]["key"] != "home" {
		t.Fatalf("published: %v", pub.Pages)
	}
	if n := env.QueryInt(`SELECT count(*) FROM listing_installs WHERE acquisition_id = $1`, acqID); n != 1 {
		t.Fatalf("installs: %d", n)
	}
	mine := buyer.Get("/v1/marketplace/acquisitions").Expect(http.StatusOK).Map()["items"].([]any)
	if len(mine) != 1 || len(mine[0].(map[string]any)["installs"].([]any)) != 1 {
		t.Fatalf("my acquisitions: %v", mine)
	}

	// createSite.from_acquisition_id: a new project from the listing (with its demo) compiles and publishes.
	other.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "x", "from_acquisition_id": acqID}).ExpectError(http.StatusNotFound, "not_found")
	ns := buyer.Post("/v1/studio/sites", map[string]any{"kind": "page", "title": "From the marketplace", "from_acquisition_id": acqID}).Expect(http.StatusCreated)
	nsID := ns.Str("id")
	if n := env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND template_listing_id = $2`, nsID, lid); n != 1 {
		t.Fatal("template_listing_id")
	}
	sitestest.PublishVersion(t, buyer, nsID, sitestest.SaveVersion(t, buyer, nsID, "from acquisition"))

	// Reviews: buyers only, once; seller replies; the rating aggregates.
	other.Post("/v1/marketplace/listings/"+lid+"/reviews", map[string]any{"rating": 5}).ExpectError(http.StatusForbidden, "forbidden")
	rev := buyer.Post("/v1/marketplace/listings/"+lid+"/reviews", map[string]any{"rating": 4, "body": "Clean and simple"}).Expect(http.StatusCreated).Map()
	buyer.Post("/v1/marketplace/listings/"+lid+"/reviews", map[string]any{"rating": 5}).ExpectError(http.StatusConflict, "conflict")
	rid := rev["id"].(string)
	buyer.Put("/v1/marketplace/reviews/"+rid+"/reply", map[string]any{"body": "x"}).ExpectError(http.StatusForbidden, "forbidden")
	if seller.Put("/v1/marketplace/reviews/"+rid+"/reply", map[string]any{"body": "Thank you!"}).Expect(http.StatusOK).Str("seller_reply") != "Thank you!" {
		t.Fatal("reply")
	}
	buyer.Patch("/v1/marketplace/reviews/"+rid, map[string]any{"rating": 2}).Expect(http.StatusOK)
	seller.Patch("/v1/marketplace/reviews/"+rid, map[string]any{"rating": 5}).ExpectError(http.StatusForbidden, "forbidden")
	r := env.Client().Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK).Map()["rating"].(map[string]any)
	if r["count"].(float64) != 1 || r["average"].(float64) != 2 {
		t.Fatalf("rating: %v", r)
	}
	if n := len(env.Client().Get("/v1/marketplace/listings/" + lid + "/reviews").Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("reviews: %d", n)
	}
	buyer.Delete("/v1/marketplace/reviews/" + rid).Expect(http.StatusNoContent)
	if r := env.Client().Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK).Map()["rating"].(map[string]any); r["count"].(float64) != 0 || r["average"] != nil {
		t.Fatalf("rating after delete: %v", r)
	}

	// New versions go through the compile gate; numbers are unique.
	v2 := sitestest.SaveVersion(t, seller, srcSite, "v2")
	seller.Post("/v1/marketplace/listings/"+lid+"/versions", map[string]any{"source_version_id": v2, "version": "1.0.0", "entry": "NameCard"}).
		ExpectError(http.StatusConflict, "conflict")
	if seller.Post("/v1/marketplace/listings/"+lid+"/versions", map[string]any{"source_version_id": v2, "version": "1.1.0", "entry": "NameCard"}).
		Expect(http.StatusCreated).Str("version") != "1.1.0" {
		t.Fatal("version")
	}
	if n := len(env.Client().Get("/v1/marketplace/listings/" + lid + "/versions").Expect(http.StatusOK).Map()["items"].([]any)); n != 2 {
		t.Fatalf("versions: %d", n)
	}

	// Withdrawing a listing with buyers keeps it for them (removed); others lose it.
	seller.Delete("/v1/marketplace/listings/" + lid).Expect(http.StatusNoContent)
	if buyer.Get("/v1/marketplace/listings/"+lid).Expect(http.StatusOK).Str("status") != "removed" {
		t.Fatal("removed for buyer")
	}
	other.Get("/v1/marketplace/listings/"+lid).ExpectError(http.StatusNotFound, "not_found")
	for _, subj := range []string{"webster.marketplace.listing_published", "webster.marketplace.acquired", "webster.marketplace.reviewed"} {
		if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = $1`, subj); n == 0 {
			t.Errorf("no %s event", subj)
		}
	}
}

func TestListingCompileGate(t *testing.T) {
	env := testkit.Start(t)
	seller, other := env.NewUser(), env.NewUser()
	p := sitestest.PublishFull(t, env, seller, templateProject("Mina"), sitestest.Options{Kind: "page", Title: "Demo"})
	create := func(u *testkit.User, kind, entry, version string) *testkit.Response {
		return u.Post("/v1/marketplace/listings", map[string]any{"kind": kind, "title": "T", "source_site_id": p.SiteID,
			"first_version": map[string]any{"source_version_id": version, "version": "1.0.0", "entry": entry}})
	}
	create(other, "template", "NameCard", p.VersionID).ExpectError(http.StatusForbidden, "forbidden")
	create(seller, "template", "Nope", p.VersionID).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	create(seller, "component", "NameCard", p.VersionID).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	create(seller, "template", "NameCard", "ver_01JC0FFEE0000000000000000A").ExpectError(http.StatusBadRequest, "validation_failed")

	// A component library whose demo imports but never uses the entry is refused (WV4406 from the sandbox build).
	unused := map[string]string{"ui.wcomp": pillLib, "main.wview": "webster 1.0\n\nimport { Pill } from \"./ui.wcomp\"\n\nsite { title: \"x\" }\n\n" +
		"page home \"Home\" { Section(fill: viewport) { Heading(level: 1) { \"x\" } } }\n"}
	q := sitestest.PublishFull(t, env, seller, unused, sitestest.Options{Kind: "page", Title: "Pills"})
	seller.Post("/v1/marketplace/listings", map[string]any{"kind": "component", "title": "Pills", "source_site_id": q.SiteID,
		"first_version": map[string]any{"source_version_id": q.VersionID, "version": "1.0.0", "entry": "Pill"}}).
		ExpectError(http.StatusUnprocessableEntity, "not_supported")
	// A version that does not compile (saved, never published) fails the gate with the diagnostics.
	sitestest.PutFiles(t, seller, q.SiteID, map[string]string{"main.wview": "webster 1.0\n\nimport { Pill } from \"./ui.wcomp\"\n\nsite { title: \"x\" }\n\n" +
		"page home \"Home\" { Section(fill: viewport) { Pill(text: 42) } }\n"})
	bad := sitestest.SaveVersion(t, seller, q.SiteID, "broken")
	res := seller.Post("/v1/marketplace/listings", map[string]any{"kind": "component", "title": "Pills", "source_site_id": q.SiteID,
		"first_version": map[string]any{"source_version_id": bad, "version": "1.0.0", "entry": "Pill"}}).ExpectError(http.StatusUnprocessableEntity, "compile_failed")
	if d := res.Map()["error"].(map[string]any)["details"].(map[string]any)["diagnostics"].([]any); len(d) == 0 {
		t.Fatal("diagnostics")
	}
	// The fixed version lists fine.
	sitestest.PutFiles(t, seller, q.SiteID, map[string]string{"main.wview": "webster 1.0\n\nimport { Pill } from \"./ui.wcomp\"\n\nsite { title: \"x\" }\n\n" +
		"page home \"Home\" { Section(fill: viewport) { Heading(level: 1) { \"x\" } Pill(text: \"new\") } }\n"})
	good := sitestest.SaveVersion(t, seller, q.SiteID, "fixed")
	seller.Post("/v1/marketplace/listings", map[string]any{"kind": "component", "title": "Pills", "source_site_id": q.SiteID, "price_amount": 3000,
		"first_version": map[string]any{"source_version_id": good, "version": "1.0.0", "entry": "Pill"}}).Expect(http.StatusCreated)
	if n := env.QueryInt(`SELECT count(*) FROM listing_versions v JOIN marketplace_listings l ON l.id = v.listing_id WHERE l.source_site_id = $1 AND v.check_build_id IS NOT NULL`, q.SiteID); n != 1 {
		t.Fatalf("check builds: %d", n)
	}
}

func TestPaidAcquisition(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	seller, buyer, other := env.NewUser(), env.NewUser(), env.NewUser()
	design := map[string]string{
		"brand.wdesign": "webster 1.0\n\ndesign Brand extends base {\n  color { primary: #0B2A4A, onPrimary: #FFFFFF }\n}\n",
		"main.wview": "webster 1.0\n\nimport design Brand from \"./brand.wdesign\"\n\nsite {\n  title: \"Brand\"\n  design: Brand\n}\n\n" +
			"page home \"Home\" { Section(fill: viewport) { Heading(level: 1) { \"Brand\" } } }\n",
	}
	lid, _ := listing(t, seller, env, design, map[string]any{"kind": "design", "title": "Navy Brand", "price_amount": 3000}, "Brand")
	seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"status": "published"}).Expect(http.StatusOK)
	acq := buyer.Post("/v1/marketplace/listings/"+lid+"/acquire", map[string]any{"return_url": "https://webster.test/m"}).Expect(http.StatusCreated).Map()
	pay := acq["payment"].(map[string]any)
	if acq["status"] != "completed" || pay["status"] != "succeeded" || pay["amount"].(map[string]any)["amount"].(float64) != 3000 {
		t.Fatalf("paid acquire: %v", acq)
	}
	payID := pay["id"].(string)
	buyer.Get("/v1/payments/" + payID).Expect(http.StatusOK)
	seller.Get("/v1/payments/" + payID).Expect(http.StatusOK)
	other.Get("/v1/payments/"+payID).ExpectError(http.StatusNotFound, "not_found")
	if l := env.Client().Get("/v1/marketplace/listings/" + lid).Expect(http.StatusOK).Map(); l["acquisition_count"].(float64) != 1 {
		t.Fatalf("count: %v", l)
	}
	if len(env.Client().Get("/v1/marketplace/listings?price=paid&kind=design").Expect(http.StatusOK).Map()["items"].([]any)) != 1 {
		t.Fatal("paid filter")
	}

	// Declined (the fake declines amounts ending in 99): 422 and no live acquisition.
	seller.Patch("/v1/marketplace/listings/"+lid, map[string]any{"price_amount": 3099}).Expect(http.StatusOK)
	other.Post("/v1/marketplace/listings/"+lid+"/acquire", nil).ExpectError(http.StatusUnprocessableEntity, "payment_failed")
	if n := env.QueryInt(`SELECT count(*) FROM acquisitions WHERE buyer_id = $1`, other.ID); n != 0 {
		t.Fatalf("declined acquisition rows: %d", n)
	}

	// A pending acquisition (3-D Secure) completes when the provider's webhook arrives, through the
	// marketplace-payments consumer of webster.business.payment_updated.
	fake := env.Deps.Payment.(*payment.Fake)
	env.Exec(`INSERT INTO acquisitions (id, listing_id, buyer_id, status, price_amount, currency, listing_snapshot)
		VALUES ('acq_01JC0FFEE0000000000000000A', $1, $2, 'pending_payment', 3000, 'KRW', '{}')`, lid, other.ID)
	ref := fake.Ref("pay_01JC0FFEE0000000000000000B")
	env.Exec(`INSERT INTO payments (id, acquisition_id, provider, provider_ref, status, amount, currency)
		VALUES ('pay_01JC0FFEE0000000000000000B', 'acq_01JC0FFEE0000000000000000A', 'fake', $1, 'requires_action', 3000, 'KRW')`, ref)
	other.Post("/v1/marketplace/acquisitions/acq_01JC0FFEE0000000000000000A/install", map[string]any{"site_id": "sit_01JC0FFEE0000000000000000A"}).
		ExpectError(http.StatusUnprocessableEntity, "payment_required")
	body := []byte(`{"id":"evt_fake_acq","provider_ref":"` + ref + `","status":"succeeded","amount":3000}`)
	env.Client().WithHeader("X-Fake-Signature", fake.Sign(body)).Post("/v1/payments/webhooks/fake", raw(body)).Expect(http.StatusNoContent)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM acquisitions WHERE id = 'acq_01JC0FFEE0000000000000000A' AND status = 'completed'`) == 1
	}, 20*time.Second, "acquisition completed by the consumer")
	_ = url.Values{}
}

type raw []byte

func (r raw) MarshalJSON() ([]byte, error) { return r, nil }

func toStrings(v any) []string {
	var out []string
	for _, x := range v.([]any) {
		out = append(out, x.(string))
	}
	return out
}
