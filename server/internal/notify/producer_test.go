package notify_test

import (
	"net/http"
	"testing"
	"time"

	"webster/server/internal/testkit"
)

// These tests drive the real producers (engage, social HTTP handlers → transactional outbox → JetStream) instead of
// injecting synthetic events, so the event payloads the consumers see are the ones the producers really write.

func notes(u *testkit.User, kind string) []map[string]any {
	var out []map[string]any
	for _, n := range items(u.Get("/v1/notifications?limit=50").Expect(http.StatusOK)) {
		if kind == "" || n["kind"] == kind {
			out = append(out, n)
		}
	}
	return out
}

// G4.Notifications: a reaction notifies the owner of the reacted object — the comment author for a comment, the site
// owner for a site — never the site owner for somebody else's comment, and never the reactor themself.
func TestReactionRecipientsFromTheRealProducer(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	jiwoo, d, e := env.NewUser(), env.NewUser(), env.NewUser()
	site := publishSite(env, jiwoo.ID, "public")
	comment := d.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "lovely work"}).
		Expect(http.StatusCreated).Str("id")
	// jiwoo hears about the comment (positive control that the consumers run).
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'comment'`, jiwoo.ID), 1, "comment notification")

	// E reacts to D's comment: D is notified, about the comment; jiwoo is not.
	e.Post("/v1/reactions", map[string]any{"target_type": "comment", "target_id": comment, "kind": "like"}).Expect(http.StatusOK)
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'reaction'`, d.ID), 1, "comment author notified")
	n := notes(d, "reaction")
	if len(n) != 1 {
		t.Fatalf("D's reaction notifications: %v", n)
	}
	subj, _ := n[0]["subject"].(map[string]any)
	if subj["type"] != "comment" || subj["id"] != comment || n[0]["actor"].(map[string]any)["id"] != e.ID ||
		n[0]["data"].(map[string]any)["reaction"] != "like" {
		t.Fatalf("reaction notification: %v", n[0])
	}

	// D reacts to their own comment: nobody is notified (not D, not jiwoo).
	d.Post("/v1/reactions", map[string]any{"target_type": "comment", "target_id": comment, "kind": "fire"}).Expect(http.StatusOK)

	// E reacts to the site: jiwoo (the site owner) is notified about the site. This also orders the queue: once it
	// is processed, the earlier events are too.
	e.Post("/v1/reactions", map[string]any{"target_type": "site", "target_id": site, "kind": "clap"}).Expect(http.StatusOK)
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'reaction'`, jiwoo.ID), 1, "site owner notified")
	n = notes(jiwoo, "reaction")
	if subj, _ := n[0]["subject"].(map[string]any); len(n) != 1 || subj["type"] != "site" || subj["id"] != site {
		t.Fatalf("jiwoo's reaction notifications: %v", n)
	}
	time.Sleep(300 * time.Millisecond)
	// (Scoped to this test's users: the package database is shared with tests that inject synthetic events.)
	if c := env.QueryInt(`SELECT count(*) FROM notifications WHERE kind = 'reaction' AND subject_type = 'comment'
		AND subject_id = $1 AND recipient_id <> $2`, comment, d.ID); c != 0 {
		t.Fatalf("%d comment reaction notifications went to someone other than the comment author", c)
	}
	if c := env.QueryInt(`SELECT count(*) FROM notifications WHERE kind = 'reaction' AND actor_id = $1`, d.ID); c != 0 {
		t.Fatalf("D's self-reaction notified %d recipients", c)
	}
	if c := env.QueryInt(`SELECT actor_count FROM notifications WHERE recipient_id = $1 AND kind = 'reaction'`, d.ID); c != 1 {
		t.Fatalf("D's reaction notification counts %d actors, want 1 (E)", c)
	}
}

// G4.Activity: an activity on a site (or on a comment on a site) carries the SiteCard; one on a user has none.
func TestActivitySiteCard(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, d, other := env.NewUser(), env.NewUser(), env.NewUser()
	site := publishSite(env, owner.ID, "public")
	d.Post("/v1/comments", map[string]any{"target_type": "site", "target_id": site, "body": "hello"}).Expect(http.StatusCreated)
	d.Put("/v1/users/"+other.ID+"/follow", nil).Expect(http.StatusOK)
	eventually(env, count(env, `SELECT count(*) FROM activities WHERE actor_id = $1`, d.ID), 2, "two activities")

	byVerb := map[string]map[string]any{}
	for _, a := range items(d.Get("/v1/me/activity").Expect(http.StatusOK)) {
		byVerb[a["verb"].(string)] = a
	}
	c, f := byVerb["commented"], byVerb["followed"]
	if c == nil || f == nil {
		t.Fatalf("activities: %v", byVerb)
	}
	card, _ := c["site"].(map[string]any)
	if card == nil || card["id"] != site || card["title"] != "Fresh work" {
		t.Fatalf("commented activity site: %v", c["site"])
	}
	if f["site"] != nil {
		t.Fatalf("followed activity site: %v", f["site"])
	}
	// A site the actor may no longer see is not rendered (the activity stays, without its card).
	env.Exec(`UPDATE sites SET visibility = 'private' WHERE id = $1`, site)
	for _, a := range items(d.Get("/v1/me/activity").Expect(http.StatusOK)) {
		if a["verb"] == "commented" && a["site"] != nil {
			t.Fatalf("private site rendered in the activity of a non-owner: %v", a["site"])
		}
	}
}
