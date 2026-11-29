package marketplace_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// TestAcquireReturnURLStaysOnWebster (A10 S2): the provider return URL of a paid acquisition must be a WEBSTER URL;
// it is checked before the listing is even looked up.
func TestAcquireReturnURLStaysOnWebster(t *testing.T) {
	env := testkit.Start(t)
	buyer := env.NewUser()
	const lid = "lst_01JC0FFEE0000000000000000Z"
	for _, bad := range []string{"https://evil.example/", "javascript:alert(1)", "//evil.example", "vbscript:x"} {
		res := buyer.NoValidate().Post("/v1/marketplace/listings/"+lid+"/acquire", map[string]any{"return_url": bad})
		if res.Status != http.StatusBadRequest || !strings.Contains(string(res.Body), `"/return_url"`) {
			t.Fatalf("return_url %q: %d %s", bad, res.Status, res.Body)
		}
	}
	buyer.Post("/v1/marketplace/listings/"+lid+"/acquire", map[string]any{"return_url": env.URL + "/marketplace/acquisitions"}).
		ExpectError(http.StatusNotFound, "not_found")
}
