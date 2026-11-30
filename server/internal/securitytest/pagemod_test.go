package securitytest

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"testing"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

// ModerationPages (A9.6): `remove_content` on a page takes it off listSitePages, getPublicSite.pages and the bundle
// served to everyone but the owner; the owner keeps it, marked `moderated`; reversing the action restores it.
func init() { register("ModerationPages", testModerationPages) }

// bundlePageKeys verifies a downloaded bundle against the build ref the same viewer got and returns its page keys.
func bundlePageKeys(t *testing.T, c *testkit.Client, site map[string]any) []string {
	t.Helper()
	build := site["build"].(map[string]any)
	res := c.NoValidate().Get(pathOf(t, build["bundle_url"].(string))).Expect(http.StatusOK)
	if _, err := compile.DecodeBundle(res.Body, compile.DecodeOptions{ExpectSiteID: site["id"].(string),
		ExpectBuildID: build["build_id"].(string), ExpectContentHash: build["integrity"].(string)}); err != nil {
		t.Fatalf("bundle does not verify against build.integrity: %v", err)
	}
	if build["bytes"].(float64) != float64(len(res.Body)) {
		t.Errorf("build.bytes %v, bundle %d bytes", build["bytes"], len(res.Body))
	}
	zr, err := gzip.NewReader(bytes.NewReader(res.Body))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(zr)
	var env struct {
		WIR struct {
			Pages []struct {
				ID string `json:"id"`
			} `json:"pages"`
		} `json:"wir"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, p := range env.WIR.Pages {
		keys = append(keys, p.ID)
	}
	return keys
}

func pathOf(t *testing.T, raw string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.RequestURI()
}

func has(xs []string, x string) bool {
	for _, s := range xs {
		if s == x {
			return true
		}
	}
	return false
}

func pageIDs(r *testkit.Response) map[string]map[string]any {
	out := map[string]map[string]any{}
	var items []any
	if m := r.Map(); m["items"] != nil {
		items, _ = m["items"].([]any)
	} else {
		items, _ = m["pages"].([]any)
	}
	for _, x := range items {
		p := x.(map[string]any)
		out[p["id"].(string)] = p
	}
	return out
}

func testModerationPages(t *testing.T, w *World) {
	env, o := w.Env, w.Owner
	p := sitestest.PublishSample(t, env, o, "business", sitestest.Options{Visibility: "public", Kind: "page", Title: "Moderated pages"})
	if len(p.Pages) < 2 {
		t.Fatalf("sample has %d pages", len(p.Pages))
	}
	page := p.Pages[1]
	pid, pkey := page["id"].(string), page["key"].(string)
	viewers := map[string]*testkit.Client{"anonymous": w.Anon, "follower": w.Follower.Client}

	check := func(t *testing.T, removed bool) {
		t.Helper()
		for name, c := range viewers {
			list := pageIDs(c.Get("/v1/sites/" + p.SiteID + "/pages").Expect(http.StatusOK))
			site := c.Get("/v1/sites/" + p.SiteID).Expect(http.StatusOK)
			inSite := pageIDs(site)
			keys := bundlePageKeys(t, c, site.Map())
			if _, ok := list[pid]; ok == removed {
				t.Errorf("%s: listSitePages has the page = %v", name, ok)
			}
			if _, ok := inSite[pid]; ok == removed {
				t.Errorf("%s: getPublicSite.pages has the page = %v", name, ok)
			}
			if has(keys, pkey) == removed {
				t.Errorf("%s: bundle pages %v (removed=%v)", name, keys, removed)
			}
			if len(keys) != len(p.Pages)-map[bool]int{true: 1, false: 0}[removed] {
				t.Errorf("%s: bundle has %d pages", name, len(keys))
			}
		}
		// The owner keeps the page in every view, marked while it is moderated.
		ol := pageIDs(o.Get("/v1/sites/" + p.SiteID + "/pages").Expect(http.StatusOK))
		if ol[pid] == nil || (ol[pid]["moderated"] == true) != removed {
			t.Errorf("owner page entry %v (removed=%v)", ol[pid], removed)
		}
		site := o.Get("/v1/sites/" + p.SiteID).Expect(http.StatusOK)
		if !has(bundlePageKeys(t, o.Client, site.Map()), pkey) {
			t.Error("the owner's bundle lost the moderated page")
		}
	}

	check(t, false)
	act := w.moderate(t, "remove_content", "page", pid)
	eventually(t, func() bool {
		_, ok := pageIDs(w.Anon.Get("/v1/sites/" + p.SiteID + "/pages"))[pid]
		return !ok
	}, 20*time.Second, "page removed from listSitePages")
	check(t, true)
	// While a page is moderated the bundle URL is never shared-cacheable (owner and others get different bytes).
	build := w.Anon.Get("/v1/sites/" + p.SiteID).Map()["build"].(map[string]any)
	res := w.Anon.NoValidate().Get(pathOf(t, build["bundle_url"].(string))).Expect(http.StatusOK)
	if cc := res.Header.Get("Cache-Control"); cc != "private, no-cache" {
		t.Errorf("bundle Cache-Control while moderated: %q", cc)
	}

	w.Moderator.Post("/v1/admin/actions/"+act+"/reverse", map[string]any{"reason": "appeal"}).Expect(http.StatusOK)
	eventually(t, func() bool {
		_, ok := pageIDs(w.Anon.Get("/v1/sites/" + p.SiteID + "/pages"))[pid]
		return ok
	}, 40*time.Second, "page restored after reversal")
	check(t, false)
}
