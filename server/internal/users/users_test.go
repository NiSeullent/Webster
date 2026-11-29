package users_test

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"testing"

	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func pngBytes(t *testing.T, w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for x := 0; x < w; x++ {
		img.Set(x, 0, color.RGBA{R: 200, A: 255})
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestProfilesAndRelationships(t *testing.T) {
	env := testkit.Start(t)
	owner := env.NewUser()
	viewer := env.NewUser()
	anon := env.Client()

	p := anon.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()
	if p["relationship"] != nil || p["restricted"] != false || p["counts"] == nil {
		t.Fatalf("anonymous view: %v", p)
	}
	rel := viewer.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if rel["self"] != false || rel["can_dm"] != true || rel["can_friend_request"] != true || rel["can_sign_guestbook"] != true {
		t.Fatalf("relationship: %v", rel)
	}
	self := owner.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if self["self"] != true {
		t.Fatalf("self relationship: %v", self)
	}
	// Follow (written directly: the social module is A05's) shows up in the relationship.
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, viewer.ID, owner.ID)
	rel = viewer.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if rel["following"] != true {
		t.Fatalf("following: %v", rel)
	}
	// profile_visibility=friends → summary only, counts hidden.
	env.Exec(`UPDATE privacy_settings SET profile_visibility = 'friends' WHERE user_id = $1`, owner.ID)
	env.Exec(`UPDATE profiles SET bio = 'secret bio' WHERE user_id = $1`, owner.ID)
	r := viewer.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()
	if r["restricted"] != true || r["bio"] != "" || r["counts"] != nil {
		t.Fatalf("restricted view: %v", r)
	}
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES (least($1::text, $2::text), greatest($1::text, $2::text))`, viewer.ID, owner.ID)
	r = viewer.Get("/v1/users/" + owner.ID).Expect(http.StatusOK).Map()
	if r["restricted"] != false || r["bio"] != "secret bio" {
		t.Fatalf("friend view: %v", r)
	}
	// Blocked in either direction ⇒ 404, by id and by handle.
	env.Exec(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)`, owner.ID, viewer.ID)
	viewer.Get("/v1/users/" + owner.ID).ExpectError(http.StatusNotFound, "not_found")
	viewer.Get("/v1/handles/" + owner.Handle).ExpectError(http.StatusNotFound, "not_found")
	rel = owner.Get("/v1/users/" + viewer.ID).Expect(http.StatusOK).Map()["relationship"].(map[string]any)
	if rel["blocking"] != true || rel["can_dm"] != false {
		t.Fatalf("blocker's view: %v", rel)
	}
	// Inactive owners are not found.
	env.Exec(`UPDATE users SET status = 'pending_deletion' WHERE id = $1`, owner.ID)
	anon.Get("/v1/users/" + owner.ID).ExpectError(http.StatusNotFound, "not_found")
	owner.Get("/v1/users/" + owner.ID).Expect(http.StatusOK)
	anon.Get("/v1/users/usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW").ExpectError(http.StatusNotFound, "not_found")
	anon.Get("/v1/users/not-an-id").ExpectError(http.StatusBadRequest, "validation_failed")
}

func TestUpdateProfile(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	r := u.Patch("/v1/me/profile", map[string]any{"display_name": "  New Name ", "bio": "hi", "pronouns": "they/them",
		"links": []map[string]any{{"label": "Site", "url": "https://example.com"}}}).Expect(http.StatusOK).Map()
	if r["display_name"] != "New Name" || r["pronouns"] != "they/them" || len(r["links"].([]any)) != 1 {
		t.Fatalf("profile: %v", r)
	}
	u.Patch("/v1/me/profile", map[string]any{"pronouns": nil}).Expect(http.StatusOK)
	u.Patch("/v1/me/profile", map[string]any{}).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/profile", map[string]any{"display_name": "   "}).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/profile", map[string]any{"links": []map[string]any{{"label": "x", "url": "javascript:alert(1)"}}}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/profile", map[string]any{"bio": string(make([]byte, 301))}).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/profile", map[string]any{"profile_site_id": "sit_01J9Z8Q4X3K7M2N5P6R8S9T0VW"}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Patch("/v1/me/profile", map[string]any{"bio": "x"}).ExpectError(http.StatusUnauthorized, "unauthenticated")
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.user.updated' AND payload->'data'->>'user_id' = $1`, u.ID); n < 2 {
		t.Fatalf("user.updated events: %d", n)
	}
}

func TestAvatar(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	other := env.NewUser()
	a := u.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "me.png", pngBytes(t, 64, 48)).Expect(http.StatusCreated).Map()
	assetID := a["id"].(string)
	cover := u.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.png", pngBytes(t, 80, 20)).Expect(http.StatusCreated).Str("id")
	foreign := other.Upload("/v1/media", map[string]string{"purpose": "avatar"}, "o.png", pngBytes(t, 8, 8)).Expect(http.StatusCreated).Str("id")

	p := u.Put("/v1/me/avatar", map[string]any{"asset_id": assetID}).Expect(http.StatusOK).Map()
	av := p["avatar"].(map[string]any)
	if av["id"] != assetID || av["width"].(float64) != 64 || av["mime"] != "image/png" {
		t.Fatalf("avatar: %v", av)
	}
	u.Put("/v1/me/avatar", map[string]any{"asset_id": foreign}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	u.Put("/v1/me/avatar", map[string]any{"asset_id": cover}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	u.Patch("/v1/me/profile", map[string]any{"cover_asset_id": cover}).Expect(http.StatusOK)
	// Anonymous viewers see the public avatar URL; it redirects to the object.
	pub := env.Client().Get("/v1/users/" + u.ID).Expect(http.StatusOK).Map()
	if pub["avatar"] == nil || pub["cover"] == nil {
		t.Fatalf("public profile media: %v", pub)
	}
	u.Delete("/v1/me/avatar").Expect(http.StatusNoContent)
	if env.Client().Get("/v1/users/"+u.ID).Map()["avatar"] != nil {
		t.Fatal("avatar not removed")
	}
}

func TestHandleChangeAndHistory(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	old := u.Handle
	nh := old + "x"
	me := u.Patch("/v1/me/account", map[string]any{"handle": nh, "timezone": "Europe/Berlin", "locale": "en-US"}).Expect(http.StatusOK).Map()
	if me["handle"] != nh || me["timezone"] != "Europe/Berlin" || me["locale"] != "en-US" {
		t.Fatalf("me: %v", me)
	}
	// Old handle redirects.
	r := env.Client().Get("/v1/handles/" + old).Expect(http.StatusOK).Map()
	if r["id"] != u.ID || r["redirected_from"] != old || r["handle"] != nh {
		t.Fatalf("redirect: %v", r)
	}
	// One change per 14 days.
	u.Patch("/v1/me/account", map[string]any{"handle": nh + "y"}).ExpectError(http.StatusForbidden, "forbidden")
	// Reserved for the former owner for 30 days.
	other := env.NewUser()
	other.Patch("/v1/me/account", map[string]any{"handle": old}).ExpectError(http.StatusConflict, "handle_taken")
	other.Patch("/v1/me/account", map[string]any{"handle": nh}).ExpectError(http.StatusConflict, "handle_taken")
	// After the reservation another user may claim it, which ends the redirect.
	env.Exec(`UPDATE handle_history SET reserved_until = now() - interval '1 second' WHERE handle = $1`, old)
	other.Patch("/v1/me/account", map[string]any{"handle": old}).Expect(http.StatusOK)
	r = env.Client().Get("/v1/handles/" + old).Expect(http.StatusOK).Map()
	if r["id"] != other.ID || r["redirected_from"] != nil {
		t.Fatalf("claimed handle: %v", r)
	}
	u.Patch("/v1/me/account", map[string]any{"timezone": "Mars/Olympus"}).ExpectError(http.StatusBadRequest, "validation_failed")
	u.Patch("/v1/me/account", map[string]any{"handle": "Bad Handle"}).ExpectError(http.StatusBadRequest, "validation_failed")
	if n := env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'user.handle_change' AND actor_id = $1`, u.ID); n != 1 {
		t.Fatalf("handle change audit: %d", n)
	}
}

func TestDevices(t *testing.T) {
	env := testkit.Start(t)
	u := env.NewUser()
	other := env.NewUser()
	d := u.Post("/v1/me/devices", map[string]any{"platform": "ios", "push_provider": "apns", "push_token": "tok-123",
		"app_version": "1.0.0"}).Expect(http.StatusCreated).Map()
	if d["has_push_token"] != true || d["platform"] != "ios" {
		t.Fatalf("device: %v", d)
	}
	// Re-registering the same token moves it to the caller.
	d2 := other.Post("/v1/me/devices", map[string]any{"platform": "ios", "push_provider": "apns", "push_token": "tok-123"}).
		Expect(http.StatusCreated).Map()
	if d2["id"] != d["id"] {
		t.Fatalf("token not moved: %v vs %v", d2, d)
	}
	if n := env.QueryInt(`SELECT count(*) FROM devices WHERE user_id = $1`, u.ID); n != 0 {
		t.Fatal("token still owned by the first user")
	}
	u.Delete("/v1/me/devices/" + d["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	other.Delete("/v1/me/devices/" + d["id"].(string)).Expect(http.StatusNoContent)
	u.Post("/v1/me/devices", map[string]any{"platform": "symbian", "push_provider": "apns"}).ExpectError(http.StatusBadRequest, "validation_failed")
}
