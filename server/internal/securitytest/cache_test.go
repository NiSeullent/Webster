package securitytest

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3filter"

	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// CacheHeaders: private data is never stored by shared caches, and a publicly cacheable response never depends on
// the viewer (a CDN would hand one viewer's answer to everyone else).
func init() {
	register("CacheHeaders", testCacheHeaders)
	openapi3filter.RegisterBodyDecoder("image/svg+xml", openapi3filter.FileBodyDecoder)
}

// publicCacheable: the only operations allowed to answer `Cache-Control: public` (their bodies are evaluated as an
// anonymous viewer or are viewer-independent).
var publicCacheable = map[string]bool{"getSiteBundle": true, "getOpenGraph": true, "getOpenGraphImage": true,
	"getShareQr": true, "getAssetContent": true, "getAppleAppSiteAssociation": true, "getAssetLinks": true}

func maxAge(cc string) int {
	for _, p := range strings.Split(cc, ",") {
		p = strings.TrimSpace(p)
		if strings.HasPrefix(p, "max-age=") {
			n, _ := strconv.Atoi(strings.TrimPrefix(p, "max-age="))
			return n
		}
	}
	return -1
}

func testCacheHeaders(t *testing.T, w *World) {
	env := w.Env

	t.Run("authenticated GET responses are private", func(t *testing.T) {
		w := w.forTest(t)
		spec, _ := testkit.Spec()
		for _, id := range spec.OperationIDs() {
			op, _ := spec.Operation(id)
			if op.Method != http.MethodGet || id == "openRealtime" {
				continue
			}
			for _, a := range []actor{{"owner", w.Owner.Client, w.Owner.ID}, {"friend", w.Friend.Client, w.Friend.ID}} {
				r, path, ok := w.callOp(t, a.C, op)
				if !ok || r.Status >= 400 {
					continue
				}
				cc := r.Header.Get("Cache-Control")
				if strings.Contains(cc, "public") && !publicCacheable[id] {
					t.Errorf("%s as %s (%s): Cache-Control %q on an authenticated response", id, a.Name, path, cc)
				}
				if cc == "" {
					t.Errorf("%s as %s: no Cache-Control", id, a.Name)
				}
				if strings.Contains(cc, "public") && publicCacheable[id] {
					// Viewer-independent: the anonymous answer must be the same.
					anon := w.Anon.NoValidate().Get(path)
					if anon.Status != r.Status || string(anon.Body) != string(r.Body) || anon.Header.Get("Location") != r.Header.Get("Location") {
						t.Errorf("%s (%s): publicly cacheable answer for %s (%d) differs from the anonymous one (%d)", id, path,
							a.Name, r.Status, anon.Status)
					}
				}
			}
		}
	})

	t.Run("age-restricted bundle is not shared-cacheable", func(t *testing.T) {
		w := w.forTest(t)
		p := sitestest.PublishSample(t, env, w.Owner, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Mature"})
		w.moderate(t, "age_restrict", "site", p.SiteID)
		path := "/v1/sites/" + p.SiteID + "/builds/" + p.BuildID + "/bundle"
		r := w.Follower.Get(path).Expect(http.StatusOK)
		if cc := r.Header.Get("Cache-Control"); strings.Contains(cc, "public") {
			t.Errorf("age-restricted bundle for a signed-in viewer: Cache-Control %q (anonymous viewers must get 401)", cc)
		}
		w.Anon.Get(path).ExpectError(http.StatusUnauthorized, "unauthenticated")
	})

	t.Run("public bundle cache lifetime is bounded", func(t *testing.T) {
		w := w.forTest(t)
		p := w.Sites["public"]
		r := w.Anon.Get("/v1/sites/" + p.SiteID + "/builds/" + p.BuildID + "/bundle").Expect(http.StatusOK)
		cc := r.Header.Get("Cache-Control")
		// Moderation removal, a visibility change or a deletion must stop shared caches within minutes (ADR-0821 §3).
		if strings.Contains(cc, "immutable") || maxAge(cc) > 300 {
			t.Errorf("public bundle Cache-Control %q: a removed or re-scoped site would stay on CDNs", cc)
		}
		if r.Header.Get("ETag") == "" {
			t.Error("public bundle without ETag (revalidation)")
		}
	})

	t.Run("QR codes of invisible targets", func(t *testing.T) {
		w := w.forTest(t)
		priv := w.Sites["private"]
		page := priv.Pages[0]["id"].(string)
		unknown := w.Stranger.NoValidate().Get("/v1/share/qr?target_type=page&target_id=pag_00000000000000000000000000")
		for _, tc := range []struct{ tt, id string }{{"page", page}, {"site", priv.SiteID}, {"story", w.StoryFriends}} {
			q := "/v1/share/qr?" + url.Values{"target_type": {tc.tt}, "target_id": {tc.id}}.Encode()
			for _, a := range []actor{{"stranger", w.Stranger.Client, ""}, {"anonymous", w.Anon, ""}, {"blocked", w.BlockedByOwner.Client, ""}} {
				r := a.C.NoValidate().Get(q)
				if r.Status != unknown.Status || r.Code() != unknown.Code() {
					// The QR of a private page encodes /s/<siteId>/<slug>: the site id and the page slug.
					t.Errorf("QR of a private %s for %s: %s, unknown target gives %s", tc.tt, a.Name, fmtStatus(r), fmtStatus(unknown))
				}
			}
			r := w.Owner.Get(q).Expect(http.StatusOK)
			if strings.Contains(r.Header.Get("Cache-Control"), "public") {
				t.Errorf("owner's QR of a private %s: Cache-Control %q", tc.tt, r.Header.Get("Cache-Control"))
			}
		}
	})
}
