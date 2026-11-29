package securitytest

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
)

// AccountStatus: a suspended owner's content disappears for everyone (D-5.4) — including shared caches — and comes
// back on unsuspension; the suspension revokes the account's sessions. SignedURLs: non-public media is only ever
// handed out as short-lived (≤ 10 min, data-model.md §5.6) presigned URLs for that one object.
func init() {
	register("AccountStatus", testAccountStatus)
	register("SignedURLs", testSignedURLs)
}

func testAccountStatus(t *testing.T, w *World) {
	env := w.Env
	o := user(t, env.NewUser())
	p := sitestest.PublishSample(t, env, o, "profile", sitestest.Options{Visibility: "public", Kind: "page", Title: "Soon suspended"})
	bundle := "/v1/sites/" + p.SiteID + "/builds/" + p.BuildID + "/bundle"
	w.Anon.Get(bundle).Expect(http.StatusOK)
	act := w.moderate(t, "suspend_user", "user", o.ID)
	o.NoValidate().Get("/v1/auth/me").Expect(http.StatusUnauthorized) // sessions revoked
	for _, path := range []string{"/v1/sites/" + p.SiteID, bundle, "/v1/users/" + o.ID + "/sites", "/v1/users/" + o.ID,
		"/v1/handles/" + o.Handle} {
		for name, c := range map[string]func() int{
			"anonymous": func() int { return w.Anon.NoValidate().Get(path).Status },
			"follower":  func() int { return w.Follower.NoValidate().Get(path).Status }} {
			if st := c(); st != http.StatusNotFound {
				t.Errorf("suspended owner: %s for %s → %d, want 404", path, name, st)
			}
		}
	}
	w.Moderator.Post("/v1/admin/actions/"+act+"/reverse", map[string]any{"reason": "appeal"}).Expect(http.StatusOK)
	eventually(t, func() bool { return w.Anon.NoValidate().Get(bundle).Status == http.StatusOK }, 10*time.Second, "visible again")
}

func testSignedURLs(t *testing.T, w *World) {
	// The Friend is a member of the Owner ↔ Friend conversation; a message attachment is a `message`-scope asset.
	a := w.Friend.Upload("/v1/media", map[string]string{"purpose": "message"}, "m.png", pngBytes()).Expect(http.StatusCreated).Str("id")
	w.Friend.Post("/v1/conversations/"+w.Conversation+"/messages", map[string]any{"client_id": "signed-url-01", "kind": "attachment",
		"attachment_ids": []string{a}}).Expect(http.StatusCreated)
	res := w.Owner.Get("/v1/media/" + a + "/content?redirect=false").Expect(http.StatusOK).Map()
	exp, _ := time.Parse(time.RFC3339Nano, res["expires_at"].(string))
	if d := time.Until(exp); d > 10*time.Minute+5*time.Second || d <= 0 {
		t.Errorf("message asset URL lifetime %v", d)
	}
	u, err := url.Parse(res["url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	if s, _ := strconv.Atoi(q.Get("X-Amz-Expires")); s <= 0 || s > 600 {
		t.Errorf("presigned X-Amz-Expires=%q", q.Get("X-Amz-Expires"))
	}
	if !strings.Contains(u.Path, a) || strings.HasSuffix(u.Path, "/") {
		t.Errorf("presigned URL is not for the single object: %s", u.Path)
	}
	r := w.Owner.Get("/v1/media/" + a + "/content")
	if r.Status != http.StatusFound || !strings.Contains(r.Header.Get("Cache-Control"), "no-store") {
		t.Errorf("message asset redirect: %d Cache-Control %q", r.Status, r.Header.Get("Cache-Control"))
	}
	// Non-members never get one.
	for _, c := range []actor{{"stranger", w.Stranger.Client, ""}, {"anonymous", w.Anon, ""}, {"follower", w.Follower.Client, ""}} {
		c.C.NoValidate().Get("/v1/media/"+a+"/content?redirect=false").ExpectError(http.StatusNotFound, "not_found")
	}
}
