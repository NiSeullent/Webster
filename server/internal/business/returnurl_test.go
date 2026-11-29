package business_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// TestCheckoutReturnURLStaysOnWebster (A10 S2): `return_url` is "a WEBSTER URL to return to after a provider
// redirect" (OpenAPI CheckoutRequest). A payment provider sends the buyer there, so any other origin or scheme is an
// open redirect (phishing right after a payment) and is refused before anything is reserved or charged.
func TestCheckoutReturnURLStaysOnWebster(t *testing.T) {
	env := testkit.Start(t)
	s := newShop(t, env)
	buyer := env.NewUser()
	buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p2}).Expect(http.StatusOK)
	for i, bad := range []string{
		"https://evil.example/after-payment",
		"javascript:alert(document.cookie)",
		"//evil.example/x",
		strings.Replace(env.URL, "http://", "https://user@", 1) + "/s/x",
		env.URL + ".evil.example/",
		"data:text/html,<script>alert(1)</script>",
		"/relative/path",
	} {
		res := idem(buyer, "ret-bad-"+string(rune('a'+i))).NoValidate().Post("/v1/checkout", map[string]any{"business_id": s.businessID,
			"return_url": bad})
		if res.Status != http.StatusBadRequest || !strings.Contains(string(res.Body), `"/return_url"`) {
			t.Fatalf("return_url %q: %d %s", bad, res.Status, res.Body)
		}
	}
	if n := env.QueryInt(`SELECT count(*) FROM orders WHERE buyer_id = $1`, buyer.ID); n != 0 {
		t.Fatalf("orders after refused checkouts: %d", n)
	}
	// The web app's own URLs (public URL and allowed origins) are fine.
	for i, good := range []string{env.URL + "/orders", "http://app.test/s/sit_01JC0FFEE0000000000000000Z?x=1"} {
		idem(buyer, "ret-good-"+string(rune('a'+i))).Post("/v1/checkout", map[string]any{"business_id": s.businessID,
			"return_url": good}).Expect(http.StatusCreated)
		buyer.Post("/v1/cart/items", map[string]any{"product_id": s.p2}).Expect(http.StatusOK)
	}
}
