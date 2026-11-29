package media_test

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// TestUploadsNeverServedAsActiveContent (A10 S2): active formats (SVG, HTML, scripts) are refused whatever their
// declared name/type; image polyglots are re-encoded; and what is stored is served by object storage with the
// sniffed Content-Type, and — for every non-image kind — `Content-Disposition: attachment`, so opening the URL in a
// tab never renders a document (media elements still play it).
func TestUploadsNeverServedAsActiveContent(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	html := []byte("<!doctype html><html><body><script>alert(document.domain)</script></body></html>\n")
	svg := []byte(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>`)
	for name, body := range map[string][]byte{"a.svg": svg, "a.html": html, "a.png": svg, "a.js": []byte("alert(1)//" + strings.Repeat(" ", 40))} {
		u.Upload("/v1/media", map[string]string{"purpose": "message"}, name, body).
			ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
		u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, name, body).
			ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
	}
	// A GIF/HTML polyglot is not a decodable image → refused (415, or 422 when the bogus header claims huge
	// dimensions).
	if r := u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.gif", append([]byte("GIF89a"), html...)); r.Status != http.StatusUnsupportedMediaType && r.Status != http.StatusUnprocessableEntity {
		t.Fatalf("gif polyglot: %d %s", r.Status, r.Body)
	}

	// A WebM/HTML polyglot passes the signature check (video is not re-encoded): it must never render as a document.
	webm := append([]byte("\x1a\x45\xdf\xa3"), html...)
	id := u.Upload("/v1/media", map[string]string{"purpose": "message"}, "clip.html", webm).Expect(http.StatusCreated).Str("id")
	signed := u.Get("/v1/media/" + id + "/content?redirect=false").Expect(http.StatusOK).Str("url")
	res, err := http.Get(signed)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("storage GET %d", res.StatusCode)
	}
	if ct := res.Header.Get("Content-Type"); ct != "video/webm" {
		t.Errorf("Content-Type %q, want video/webm", ct)
	}
	if cd := res.Header.Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment") {
		t.Errorf("Content-Disposition %q, want attachment", cd)
	}
	// Images (re-encoded, never active) stay inline so <img> and the share cards work.
	img := u.Upload("/v1/media", map[string]string{"purpose": "message"}, "p.png", pngBytes(4, 4)).Expect(http.StatusCreated).Str("id")
	res, err = http.Get(u.Get("/v1/media/" + img + "/content?redirect=false").Expect(http.StatusOK).Str("url"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if ct, cd := res.Header.Get("Content-Type"), res.Header.Get("Content-Disposition"); ct != "image/png" || strings.HasPrefix(cd, "attachment") {
		t.Errorf("image served as %q / %q", ct, cd)
	}
}
