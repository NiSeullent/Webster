package securitytest

import (
	"net/http"
	"testing"
	"time"

	"webster/server/internal/testkit"
)

// ModerationFlags: `remove_content` / `hide_content` on every reportable target type must take the target off every
// read path for everyone but its owner (data-model.md §4.13 "content_flags drive serving", server-modules.md P-3.1:
// content gates include flags). Sites and comments were enforced by their modules; the other types were not.
func init() { register("ModerationFlags", testModerationFlags) }

func (w *World) moderate(t *testing.T, action, targetType, targetID string) string {
	t.Helper()
	return w.Moderator.Post("/v1/admin/actions", map[string]any{"action": action, "target_type": targetType,
		"target_id": targetID, "reason": "test"}).Expect(http.StatusCreated).Str("id")
}

func ids(r *testkit.Response) map[string]bool {
	out := map[string]bool{}
	items, _ := r.Map()["items"].([]any)
	for _, x := range items {
		if m, ok := x.(map[string]any); ok {
			if id, _ := m["id"].(string); id != "" {
				out[id] = true
			}
		}
	}
	return out
}

func testModerationFlags(t *testing.T, w *World) {
	env := w.Env

	t.Run("story", func(t *testing.T) {
		w := w.forTest(t)
		o, f := w.Owner, w.Follower
		_, _ = o, f
		for _, action := range []string{"remove_content", "hide_content"} {
			id, site := postStory(t, o, "public")
			f.Get("/v1/stories/" + id).Expect(http.StatusOK)
			act := w.moderate(t, action, "story", id)
			f.Get("/v1/stories/"+id).ExpectError(http.StatusNotFound, "not_found")
			w.Anon.Get("/v1/stories/"+id).ExpectError(http.StatusNotFound, "not_found")
			w.Anon.Get("/v1/sites/"+site).ExpectError(http.StatusNotFound, "not_found") // the story's player data
			if ids(f.Get("/v1/users/" + o.ID + "/stories").Expect(http.StatusOK))[id] {
				t.Errorf("%s story still listed in listUserStories", action)
			}
			o.Get("/v1/stories/" + id).Expect(http.StatusOK) // the owner keeps it (with a notice)
			// Reversal restores it.
			w.Moderator.Post("/v1/admin/actions/"+act+"/reverse", map[string]any{"reason": "appeal"}).Expect(http.StatusOK)
			env.Eventually(func() bool { return f.NoValidate().Get("/v1/stories/"+id).Status == http.StatusOK }, 40*time.Second,
				"story visible again after reversal")
		}
	})

	t.Run("guestbook_entry", func(t *testing.T) {
		w := w.forTest(t)
		o, f := w.Owner, w.Follower
		_, _ = o, f
		host := user(t, env.NewUser())
		gb := w.Anon.Get("/v1/users/" + host.ID + "/guestbook").Expect(http.StatusOK).Str("id")
		e := f.Post("/v1/guestbooks/"+gb+"/entries", map[string]any{"body": "abusive words"}).Expect(http.StatusCreated).Str("id")
		if !ids(w.Anon.Get("/v1/guestbooks/" + gb + "/entries").Expect(http.StatusOK))[e] {
			t.Fatal("entry not listed before moderation")
		}
		w.moderate(t, "remove_content", "guestbook_entry", e)
		for name, c := range map[string]*testkit.Client{"anonymous": w.Anon, "stranger": w.Stranger.Client, "host": host.Client} {
			if ids(c.Get("/v1/guestbooks/" + gb + "/entries").Expect(http.StatusOK))[e] {
				t.Errorf("removed guestbook entry still listed for %s", name)
			}
		}
	})

	t.Run("collection", func(t *testing.T) {
		w := w.forTest(t)
		o, f := w.Owner, w.Follower
		_, _ = o, f
		c := o.Post("/v1/collections", map[string]any{"title": "Flagged list", "visibility": "public"}).Expect(http.StatusCreated).Str("id")
		w.Anon.Get("/v1/collections/" + c).Expect(http.StatusOK)
		w.moderate(t, "remove_content", "collection", c)
		w.Anon.Get("/v1/collections/"+c).ExpectError(http.StatusNotFound, "not_found")
		f.Get("/v1/collections/"+c+"/items").ExpectError(http.StatusNotFound, "not_found")
		if ids(w.Anon.Get("/v1/users/" + o.ID + "/collections").Expect(http.StatusOK))[c] {
			t.Error("removed collection still listed in listUserCollections")
		}
		o.Get("/v1/collections/" + c).Expect(http.StatusOK)
	})

	t.Run("asset", func(t *testing.T) {
		w := w.forTest(t)
		o, f := w.Owner, w.Follower
		_, _ = o, f
		a := o.Upload("/v1/media", map[string]string{"purpose": "cover"}, "c.png", pngBytes()).Expect(http.StatusCreated).Str("id")
		w.Anon.Get("/v1/media/" + a).Expect(http.StatusOK)
		w.moderate(t, "remove_content", "asset", a)
		w.Anon.Get("/v1/media/"+a).ExpectError(http.StatusNotFound, "not_found")
		w.Anon.Get("/v1/media/"+a+"/content?redirect=false").ExpectError(http.StatusNotFound, "not_found")
		o.Get("/v1/media/" + a).Expect(http.StatusOK)
	})

	t.Run("message", func(t *testing.T) {
		w := w.forTest(t)
		o, f := w.Owner, w.Follower
		_, _ = o, f
		sender := user(t, env.NewUser())
		conv := sender.Post("/v1/conversations", map[string]any{"kind": "direct", "user_ids": []string{f.ID},
			"message": map[string]any{"client_id": "mod-msg-0001", "kind": "text", "body": "threatening words"}}).Map()
		cid := conv["id"].(string)
		if conv["viewer"].(map[string]any)["state"] == "requested" {
			t.Skip("message request flow; covered by the direct case")
		}
		msgs := f.Get("/v1/conversations/" + cid + "/messages").Expect(http.StatusOK).Map()["items"].([]any)
		mid := msgs[0].(map[string]any)["id"].(string)
		w.moderate(t, "remove_content", "message", mid)
		for _, x := range f.Get("/v1/conversations/" + cid + "/messages").Expect(http.StatusOK).Map()["items"].([]any) {
			m := x.(map[string]any)
			if m["id"] == mid && m["body"] == "threatening words" {
				t.Errorf("removed message still delivered to the recipient: %v", m)
			}
		}
	})
}
