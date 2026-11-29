package media_test

import (
	"bytes"
	"context"
	"image/color"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/testkit"
)

// A9.5 (images): a public-scope asset is public only while its owner is. Suspended accounts and accounts in their
// deletion grace period have their avatars, covers and product images (and the getAsset metadata, which names the
// owner) withdrawn from everyone else; a viewer the owner blocked cannot read the metadata either.
func TestPublicAssetsFollowTheOwner(t *testing.T) {
	env := testkit.Start(t)
	mod := env.Moderator()
	upload := func(u *testkit.User) string {
		return u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg",
			encJPEG(solid(800, 600, color.RGBA{R: 200, A: 255}))).Expect(http.StatusCreated).Str("id")
	}
	visible := func(t *testing.T, id string, c *testkit.Client, want bool) {
		t.Helper()
		meta, content := c.Get("/v1/media/"+id), c.Get("/v1/media/"+id+"/content?w=320")
		if want {
			meta.Expect(http.StatusOK)
			content.Expect(http.StatusFound)
			return
		}
		meta.ExpectError(http.StatusNotFound, "not_found")
		content.ExpectError(http.StatusNotFound, "not_found")
	}

	t.Run("suspended", func(t *testing.T) {
		owner, other := env.NewUser(), env.NewUser()
		id := upload(owner)
		visible(t, id, env.Client(), true)
		mod.Post("/v1/admin/actions", map[string]any{"action": "suspend_user", "target_type": "user", "target_id": owner.ID,
			"reason": "test"}).Expect(http.StatusCreated)
		visible(t, id, env.Client(), false)
		visible(t, id, other.Client, false)
	})
	t.Run("pending_deletion", func(t *testing.T) {
		owner, other := env.NewUser(), env.NewUser()
		id := upload(owner)
		visible(t, id, other.Client, true)
		owner.Post("/v1/me/deletion", map[string]any{"password": owner.Password, "confirm": true}).Expect(http.StatusAccepted)
		visible(t, id, env.Client(), false)
		visible(t, id, other.Client, false)
		owner.Get("/v1/media/" + id).Expect(http.StatusOK) // the owner still sees their own upload
		owner.Delete("/v1/me/deletion").Expect(http.StatusOK)
		visible(t, id, env.Client(), true)
	})
	t.Run("blocked", func(t *testing.T) {
		owner, blocked, other := env.NewUser(), env.NewUser(), env.NewUser()
		id := upload(owner)
		owner.Put("/v1/blocks/"+blocked.ID, nil).Expect(http.StatusNoContent)
		blocked.Get("/v1/media/" + id).ExpectError(http.StatusNotFound, "not_found")
		other.Get("/v1/media/" + id).Expect(http.StatusOK)
	})
}

// A9.5/A9.6 (takedown): nothing about a public object may outlive a takedown in shared caches by more than the
// redirect's bound — no `immutable`, and the presigned URL lives no longer than media.PublicSignedTTL.
func TestPublicObjectsAreNotImmutable(t *testing.T) {
	env := testkit.Start(t)
	owner, other := env.NewUser(), env.NewUser()
	id := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg",
		encJPEG(solid(800, 600, color.RGBA{B: 200, A: 255}))).Expect(http.StatusCreated).Str("id")
	for _, q := range []string{"", "w=320"} {
		loc := other.Get("/v1/media/" + id + "/content?" + q).Expect(http.StatusFound).Header.Get("Location")
		_, hdr := fetchResp(t, loc)
		cc := hdr.Get("Cache-Control")
		if strings.Contains(cc, "immutable") || maxAgeOf(cc) > int(media.PublicRedirectMaxAge.Seconds()) {
			t.Errorf("public object (%q) Cache-Control %q", q, cc)
		}
		before := time.Now()
		exp := other.Get("/v1/media/" + id + "/content?redirect=false&" + q).Expect(http.StatusOK).Str("expires_at")
		at, err := time.Parse(time.RFC3339Nano, exp)
		if err != nil {
			t.Fatal(err)
		}
		if at.Sub(before) > media.PublicSignedTTL+time.Second || media.PublicSignedTTL > 15*time.Minute {
			t.Errorf("public presign expires in %v (PublicSignedTTL %v)", at.Sub(before), media.PublicSignedTTL)
		}
		if media.PublicSignedTTL < media.PublicRedirectMaxAge {
			t.Errorf("a cached redirect would outlive its target URL")
		}
	}
}

func maxAgeOf(cc string) int {
	for _, p := range strings.Split(cc, ",") {
		p = strings.TrimSpace(p)
		if strings.HasPrefix(p, "max-age=") {
			n := 0
			for _, c := range p[len("max-age="):] {
				n = n*10 + int(c-'0')
			}
			return n
		}
	}
	return 0
}

// A9.5 (caches): object keys start with a per-scope prefix, so a CDN can be limited to public/ and can never fetch
// site, message or private objects by key. Rows stored with the old layout keep working.
func TestStorageKeyPrefixes(t *testing.T) {
	if k := media.StorageKeyFor("public", "usr_A", "ast_1"); k != "public/usr_A/ast_1" {
		t.Errorf("public key %q", k)
	}
	for _, scope := range []string{"site", "message", "private"} {
		if k := media.StorageKeyFor(scope, "usr_A", "ast_1"); k != "private/usr_A/ast_1" {
			t.Errorf("%s key %q", scope, k)
		}
	}
	env := testkit.Start(t)
	owner, other := env.NewUser(), env.NewUser()
	cover := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.jpg",
		encJPEG(solid(640, 480, color.RGBA{G: 120, A: 255}))).Expect(http.StatusCreated).Str("id")
	msg := owner.Upload("/v1/media", map[string]string{"purpose": "message"}, "m.png", pngBytes(8, 8)).
		Expect(http.StatusCreated).Str("id")
	if k := storageKey(t, env, cover); k != "public/"+owner.ID+"/"+cover {
		t.Errorf("cover stored at %q", k)
	}
	if k := storageKey(t, env, msg); k != "private/"+owner.ID+"/"+msg {
		t.Errorf("message upload stored at %q", k)
	}

	// A row written with the previous layout (assets/<owner>/<id>) is still served, variants included.
	ctx := context.Background()
	legacy := owner.Upload("/v1/media", map[string]string{"purpose": "cover"}, "l.jpg",
		encJPEG(solid(640, 480, color.RGBA{R: 30, G: 60, A: 255}))).Expect(http.StatusCreated).Str("id")
	oldKey, newKey := "assets/"+owner.ID+"/"+legacy, storageKey(t, env, legacy)
	rc, err := env.Deps.Storage.Get(ctx, newKey)
	if err != nil {
		t.Fatal(err)
	}
	var b bytes.Buffer
	_, _ = b.ReadFrom(rc)
	rc.Close()
	if err := env.Deps.Storage.Put(ctx, oldKey, bytes.NewReader(b.Bytes()), int64(b.Len()), "image/jpeg"); err != nil {
		t.Fatal(err)
	}
	env.Exec(`UPDATE assets SET storage_key = $2 WHERE id = $1`, legacy, oldKey)
	if err := env.Deps.Storage.Delete(ctx, newKey); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"", "w=320"} {
		loc := other.Get("/v1/media/" + legacy + "/content?" + q).Expect(http.StatusFound).Header.Get("Location")
		if body, _ := fetchResp(t, loc); len(body) == 0 {
			t.Fatalf("legacy asset %q: empty body", q)
		}
		if !strings.Contains(locationKey(t, loc), "/assets/"+owner.ID+"/"+legacy) {
			t.Errorf("legacy asset %q served from %s", q, locationKey(t, loc))
		}
	}

	// Erasure removes both layouts.
	w, err := kernel.MustLookup[media.Writer](env.Deps.Registry)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.DeleteAllOwnedBy(ctx, owner.ID); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"assets/", "public/", "private/"} {
		if objs := objectsUnder(t, env, p+owner.ID+"/"); len(objs) != 0 {
			t.Errorf("%d objects left under %s%s/", len(objs), p, owner.ID)
		}
	}
}
