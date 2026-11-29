package sites_test

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"testing"

	"webster/server/internal/testkit"
)

// Starters whose template calls for imagery come with bundled images: createSite imports them as project assets
// through the media pipeline (processed, BlurHash placeholder, quota), so the starter compiles and publishes with real
// images, and anonymous viewers can load them once the site is public (ADR-0846).
func TestStarterImagesFlowThroughTheAssetPipeline(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	stranger := env.NewUser()

	g := create(t, owner, map[string]any{"kind": "portfolio", "title": "Studio Yeon", "starter": "gallery", "visibility": "public"})
	id := g["id"].(string)
	list := owner.Get("/v1/studio/sites/" + id + "/assets").Expect(http.StatusOK).Map()["items"].([]any)
	byPath := map[string]map[string]any{}
	for _, it := range list {
		a := it.(map[string]any)
		byPath[a["path"].(string)] = a
	}
	for _, p := range []string{"shots/moonbean.jpg", "shots/quiet-pages.jpg", "shots/han-river.jpg"} {
		a := byPath[p]
		if a == nil || a["mime"] != "image/jpeg" || a["scope"] != "site" || a["status"] != "ready" || a["width"].(float64) != 720 {
			t.Fatalf("starter image %s: %v", p, a)
		}
		if ph, _ := a["placeholder"].(string); len(ph) < 20 {
			t.Fatalf("starter image %s has no BlurHash: %v", p, a["placeholder"])
		}
	}
	// Not visible to others before publishing.
	stranger.Get("/v1/media/" + byPath["shots/moonbean.jpg"]["id"].(string) + "/content").ExpectError(http.StatusNotFound, "not_found")

	// Publish the starter as created: the release build binds the images (no WV4303) and carries their placeholders.
	ver := save(t, owner, id)
	pub := publish(owner, id, ver).Expect(http.StatusOK).Map()
	buildID, _ := pub["build_id"].(string)
	if buildID == "" {
		st := owner.Get("/v1/studio/sites/" + id).Expect(http.StatusOK).Map()
		buildID, _ = st["published_build_id"].(string)
	}
	resp := owner.Get("/v1/studio/sites/" + id + "/builds/" + buildID + "/bundle").Expect(http.StatusOK)
	zr, err := gzip.NewReader(bytes.NewReader(resp.Body))
	if err != nil {
		t.Fatal(err)
	}
	wir, _ := io.ReadAll(zr)
	for _, p := range []string{"shots/moonbean.jpg", "shots/han-river.jpg"} {
		a := byPath[p]
		if !bytes.Contains(wir, []byte(`"id":"`+a["id"].(string)+`"`)) || !bytes.Contains(wir, []byte(`"placeholder":"`+a["placeholder"].(string)+`"`)) {
			t.Fatalf("bundle lacks asset %s with its placeholder", p)
		}
	}
	// Published and public: anonymous viewers get the image (and its resized variants).
	asset := byPath["shots/moonbean.jpg"]["id"].(string)
	env.Client().Get("/v1/media/" + asset + "/content?w=320").Expect(http.StatusFound)

	// Profile starters get their photo.
	p := create(t, owner, map[string]any{"kind": "profile", "title": "Haneul", "starter": "personal"})
	items := owner.Get("/v1/studio/sites/" + p["id"].(string) + "/assets").Expect(http.StatusOK).Map()["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["path"] != "me.jpg" {
		t.Fatalf("personal starter assets %v", items)
	}
	if b := owner.Post("/v1/studio/sites/"+p["id"].(string)+"/builds", nil).Expect(http.StatusOK).Map(); b["status"] != "succeeded" {
		t.Fatalf("personal starter build %v", b["diagnostics"])
	}
	// Starters without images import nothing.
	blank := create(t, owner, map[string]any{"kind": "page", "title": "Blank", "starter": "blank"})
	if n := len(owner.Get("/v1/studio/sites/" + blank["id"].(string) + "/assets").Expect(http.StatusOK).Map()["items"].([]any)); n != 0 {
		t.Fatalf("blank starter has %d assets", n)
	}
}
