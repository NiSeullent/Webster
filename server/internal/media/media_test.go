package media_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/platform/config"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func pngBytes(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{G: 255, A: 255})
	var b bytes.Buffer
	_ = png.Encode(&b, img)
	return b.Bytes()
}

// jpegWithExif builds a JPEG with an APP1 Exif segment that contains a GPS marker string.
func jpegWithExif(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	var b bytes.Buffer
	_ = jpeg.Encode(&b, img, nil)
	raw := b.Bytes()
	payload := append([]byte("Exif\x00\x00"), []byte("GPSLatitude=37.5665 SECRET-LOCATION")...)
	seg := []byte{0xFF, 0xE1, byte((len(payload) + 2) >> 8), byte((len(payload) + 2) & 0xFF)}
	seg = append(seg, payload...)
	out := append([]byte{}, raw[:2]...) // SOI
	out = append(out, seg...)
	return append(out, raw[2:]...)
}

func fetch(t *testing.T, url string) []byte {
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("GET %s: %d %s", url, resp.StatusCode, b)
	}
	b, _ := io.ReadAll(resp.Body)
	return b
}

func TestUploadSniffProbeAndStrip(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	r := u.Upload("/v1/media", map[string]string{"purpose": "avatar", "alt": "me"}, "lies.txt", jpegWithExif(40, 30)).
		Expect(http.StatusCreated).Map()
	if r["mime"] != "image/jpeg" || r["kind"] != "image" || r["width"].(float64) != 40 || r["height"].(float64) != 30 ||
		r["scope"] != "public" || r["status"] != "ready" || r["alt"] != "me" {
		t.Fatalf("asset: %v", r)
	}
	id := r["id"].(string)
	// The stored object has no EXIF and its sha256 matches the record.
	loc := u.Get("/v1/media/" + id + "/content").Expect(http.StatusFound).Header.Get("Location")
	body := fetch(t, loc)
	if bytes.Contains(body, []byte("SECRET-LOCATION")) {
		t.Fatal("EXIF/GPS metadata was not stripped")
	}
	sum := sha256.Sum256(body)
	if hex.EncodeToString(sum[:]) != r["sha256"] || int(r["bytes"].(float64)) != len(body) {
		t.Fatal("sha256/bytes do not describe the stored object")
	}
	// redirect=false returns a SignedUrl.
	su := env.Client().Get("/v1/media/" + id + "/content?redirect=false").Expect(http.StatusOK).Map()
	if !strings.HasPrefix(su["url"].(string), "http") || su["expires_at"] == nil {
		t.Fatalf("signed url: %v", su)
	}
	u.Get("/v1/media/" + id + "/content?w=8").ExpectError(http.StatusBadRequest, "validation_failed")

	// Declared type is ignored; unknown bytes are rejected.
	u.Upload("/v1/media", map[string]string{"purpose": "site"}, "x.png", []byte("#!/bin/sh\necho pwned\n")).
		ExpectError(http.StatusBadRequest, "validation_failed") // site purpose needs site_id first
	u.Upload("/v1/media", map[string]string{"purpose": "message"}, "x.png", []byte("#!/bin/sh\necho pwned\n")).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
	// Purpose/kind mismatch: avatars must be images.
	woff2 := append([]byte("wOF2"), make([]byte, 64)...)
	u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "f.woff2", woff2).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
	// Missing fields / unknown fields.
	u.Upload("/v1/media", map[string]string{}, "a.png", pngBytes(4, 4)).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "", nil).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Upload("/v1/media", map[string]string{"purpose": "avatar", "owner_id": "x"}, "a.png", pngBytes(4, 4)).
		ExpectError(http.StatusBadRequest, "invalid_json")
	env.Client().Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.png", pngBytes(4, 4)).
		ExpectError(http.StatusUnauthorized, "unauthenticated")
	// Corrupt image with a valid signature.
	u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "a.png", append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 40)...)).
		ExpectError(http.StatusUnsupportedMediaType, "unsupported_media_type")
}

func TestUploadLimitsAndQuota(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.UserQuotaBytes = 3 << 20 }})
	u := env.NewUser()
	// Font limit is 2 MB.
	big := append([]byte("wOF2"), make([]byte, 2<<20+10)...)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug) VALUES ($1, $2, 'page', 'Mine', 'mine')`, ids.New(ids.Site), u.ID)
	var siteID string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT id FROM sites WHERE owner_id = $1`, u.ID).Scan(&siteID)
	u.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": siteID}, "big.woff2", big).
		ExpectError(http.StatusRequestEntityTooLarge, "payload_too_large")
	// Quota: 3 MiB in this test.
	font := append([]byte("wOF2"), make([]byte, 1800<<10)...)
	u.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": siteID, "path": "fonts/a.woff2"}, "a.woff2", font).Expect(http.StatusCreated)
	u.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": siteID, "path": "fonts/a.woff2"}, "a.woff2", woffSmall()).
		ExpectError(http.StatusConflict, "conflict")
	u.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": siteID}, "b.woff2", font).
		ExpectError(http.StatusRequestEntityTooLarge, "quota_exceeded")
	// Someone else's site is not found.
	other := env.NewUser()
	other.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": siteID}, "c.woff2", woffSmall()).
		ExpectError(http.StatusNotFound, "not_found")
	u.Upload("/v1/media", map[string]string{"purpose": "avatar", "path": "x.png"}, "x.png", pngBytes(2, 2)).
		ExpectError(http.StatusBadRequest, "validation_failed")
}

func woffSmall() []byte { return append([]byte("wOF2"), make([]byte, 100)...) }

func TestAccessScopes(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	stranger := env.NewUser()
	pub := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.png", pngBytes(4, 4)).Expect(http.StatusCreated).Str("id")
	priv := owner.Upload("/v1/media", map[string]string{"purpose": "message"}, "m.png", pngBytes(4, 4)).Expect(http.StatusCreated).Str("id")
	env.Client().Get("/v1/media/" + pub).Expect(http.StatusOK)
	stranger.Get("/v1/media/" + pub).Expect(http.StatusOK)
	// Private (unattached) assets are owner-only and never publicly addressable.
	env.Client().Get("/v1/media/" + priv).ExpectError(http.StatusNotFound, "not_found")
	stranger.Get("/v1/media/" + priv + "/content").ExpectError(http.StatusNotFound, "not_found")
	got := owner.Get("/v1/media/" + priv).Expect(http.StatusOK).Map()
	if !strings.Contains(got["url"].(string), "X-Amz-Signature") {
		t.Fatalf("non-public URL must be signed: %v", got["url"])
	}
	// The raw bucket path without a signature is refused by the object store.
	resp, err := http.Get(strings.Split(got["url"].(string), "?")[0])
	if err == nil {
		resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			t.Fatal("private object readable without a signature")
		}
	}
	// Site-scope assets are owner-only until the sites module reports manifest membership.
	sid := ids.New(ids.Site)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, 'page', 'S', 's', 'public')`, sid, owner.ID)
	sa := owner.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": sid, "path": "img/a.png"}, "a.png", pngBytes(3, 3)).
		Expect(http.StatusCreated).Str("id")
	stranger.Get("/v1/media/" + sa).ExpectError(http.StatusNotFound, "not_found")
	owner.Get("/v1/media/" + sa).Expect(http.StatusOK)

	// Update: owner only (403 for viewers who can see it), path conflict 409.
	stranger.Patch("/v1/media/"+pub, map[string]any{"alt": "x"}).ExpectError(http.StatusForbidden, "forbidden")
	owner.Patch("/v1/media/"+pub, map[string]any{"alt": "new alt"}).Expect(http.StatusOK)
	sb := owner.Upload("/v1/media", map[string]string{"purpose": "site", "site_id": sid, "path": "img/b.png"}, "b.png", pngBytes(3, 3)).
		Expect(http.StatusCreated).Str("id")
	owner.Patch("/v1/media/"+sb, map[string]any{"path": "img/a.png"}).ExpectError(http.StatusConflict, "conflict")
	owner.Patch("/v1/media/"+sb, map[string]any{"path": "../etc/passwd"}).ExpectError(http.StatusBadRequest, "validation_failed")
	owner.Patch("/v1/media/"+pub, map[string]any{"path": "a.png"}).ExpectError(http.StatusBadRequest, "validation_failed")

	// Delete: soft delete, then not found; GC removes object and row after 7 days.
	stranger.Delete("/v1/media/" + pub).ExpectError(http.StatusForbidden, "forbidden")
	owner.Delete("/v1/media/" + pub).Expect(http.StatusNoContent)
	owner.Get("/v1/media/" + pub).ExpectError(http.StatusNotFound, "not_found")
	env.Exec(`UPDATE assets SET deleted_at = now() - interval '8 days' WHERE id = $1`, pub)
	if err := env.App.Scheduler.RunJob(context.Background(), "media.asset_gc"); err != nil {
		t.Fatal(err)
	}
	if n := env.QueryInt(`SELECT count(*) FROM assets WHERE id = $1`, pub); n != 0 {
		t.Fatal("GC did not remove the row")
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.media.deleted'`); n != 1 {
		t.Fatal("media.deleted not enqueued")
	}
}
