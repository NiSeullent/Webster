package stories_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"webster/server/internal/sites/sitestest"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

// postStory creates a story-kind site from the sample, saves a version and posts it (ADR-0306).
func postStory(t *testing.T, owner *testkit.User, visibility string, body map[string]any) map[string]any {
	t.Helper()
	siteID := sitestest.CreateSite(t, owner, sitestest.Sample("story"), sitestest.Options{Visibility: visibility})
	ver := sitestest.SaveVersion(t, owner, siteID, "story")
	b := map[string]any{"site_id": siteID, "version_id": ver}
	for k, v := range body {
		b[k] = v
	}
	return owner.Post("/v1/stories", b).Expect(http.StatusCreated).Map()
}

func ringOwners(t *testing.T, u *testkit.User) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	for _, e := range u.Get("/v1/stories/ring").Expect(http.StatusOK).Map()["items"].([]any) {
		m := e.(map[string]any)
		out[m["user"].(map[string]any)["id"].(string)] = m["has_unseen"].(bool)
	}
	return out
}

func TestStoryLifecycle(t *testing.T) {
	env := testkit.Start(t)
	b, a, c := env.NewUser(), env.NewUser(), env.NewUser()
	st := postStory(t, b, "public", map[string]any{"hours": 12})
	id := st["id"].(string)
	created, _ := time.Parse(time.RFC3339, st["created_at"].(string))
	expires, _ := time.Parse(time.RFC3339, st["expires_at"].(string))
	if d := expires.Sub(created); d < 12*time.Hour-time.Second || d > 12*time.Hour+time.Second {
		t.Fatalf("lifetime %v", d)
	}
	if st["view_count"].(float64) != 0 || st["build"].(map[string]any)["integrity"] == "" || len(st["pages"].([]any)) != 3 ||
		st["share_url"] != env.Config.PublicURL+"/st/"+id {
		t.Fatalf("story: %v", st)
	}
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.story.posted'`) != 1 ||
		env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'story.post'`) != 1 {
		t.Fatal("story.posted event / audit missing")
	}
	// Default lifetime from WIR site.storyHours (24) when hours is omitted.
	st2 := postStory(t, b, "public", nil)
	c2, _ := time.Parse(time.RFC3339, st2["created_at"].(string))
	e2, _ := time.Parse(time.RFC3339, st2["expires_at"].(string))
	if e2.Sub(c2).Round(time.Minute) != 24*time.Hour {
		t.Fatalf("default lifetime %v", e2.Sub(c2))
	}

	// Errors: non-story site (422), reposting the same site (409), someone else's site (404).
	pageSite := sitestest.CreateSite(t, b, sitestest.Sample("profile"), sitestest.Options{Kind: "page"})
	ver := sitestest.SaveVersion(t, b, pageSite, "x")
	b.Post("/v1/stories", map[string]any{"site_id": pageSite, "version_id": ver}).ExpectError(http.StatusUnprocessableEntity, "not_supported")
	b.Post("/v1/stories", map[string]any{"site_id": st["site_id"], "version_id": ver}).ExpectError(http.StatusConflict, "conflict")
	a.Post("/v1/stories", map[string]any{"site_id": st["site_id"], "version_id": ver}).ExpectError(http.StatusNotFound, "not_found")

	// Ring: followed users with active stories, unseen first.
	if r := ringOwners(t, a); len(r) != 0 {
		t.Fatalf("ring before follow: %v", r)
	}
	a.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	if r := ringOwners(t, a); !r[b.ID] {
		t.Fatalf("ring: %v", r)
	}
	if prof := a.Get("/v1/users/" + b.ID).Expect(http.StatusOK).Map(); prof["has_active_story"] != true {
		t.Fatalf("has_active_story: %v", prof["has_active_story"])
	}
	// Views: viewer list is owner-only; the owner's own views are not recorded.
	a.Post("/v1/stories/"+id+"/views", map[string]any{"page_index": 2, "completed": true}).Expect(http.StatusNoContent)
	a.Post("/v1/stories/"+id+"/views", nil).Expect(http.StatusNoContent)
	b.Post("/v1/stories/"+id+"/views", nil).Expect(http.StatusNoContent)
	a.Post("/v1/stories/"+st2["id"].(string)+"/views", nil).Expect(http.StatusNoContent)
	if r := ringOwners(t, a); r[b.ID] {
		t.Fatalf("all seen, has_unseen should be false: %v", r)
	}
	if g := a.Get("/v1/stories/" + id).Expect(http.StatusOK).Map(); g["seen"] != true || g["view_count"] != nil {
		t.Fatalf("viewer story: %v", g)
	}
	vs := b.Get("/v1/stories/" + id + "/viewers").Expect(http.StatusOK).Map()["items"].([]any)
	if len(vs) != 1 || vs[0].(map[string]any)["user"].(map[string]any)["id"] != a.ID || vs[0].(map[string]any)["view_count"].(float64) != 2 ||
		vs[0].(map[string]any)["completed"] != true {
		t.Fatalf("viewers: %v", vs)
	}
	if g := b.Get("/v1/stories/" + id).Expect(http.StatusOK).Map(); g["view_count"].(float64) != 1 {
		t.Fatalf("owner view_count: %v", g["view_count"])
	}
	a.Get("/v1/stories/"+id+"/viewers").ExpectError(http.StatusNotFound, "not_found")
	// show_story_views = false: counted but not listed.
	shy := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"show_story_views": false}})
	shy.Post("/v1/stories/"+id+"/views", nil).Expect(http.StatusNoContent)
	if vs := b.Get("/v1/stories/" + id + "/viewers").Expect(http.StatusOK).Map()["items"].([]any); len(vs) != 1 {
		t.Fatalf("hidden viewer listed: %v", vs)
	}
	// Anonymous can open a public story; stories of a user (playback order) and the archive.
	env.Client().Get("/v1/stories/" + id).Expect(http.StatusOK)
	us := c.Get("/v1/users/" + b.ID + "/stories").Expect(http.StatusOK).Map()["items"].([]any)
	if len(us) != 2 || us[0].(map[string]any)["id"] != id {
		t.Fatalf("user stories: %v", us)
	}

	// Mute stories hides the ring entry only.
	a.Put("/v1/mutes/"+b.ID, map[string]any{"mute_sites": false}).Expect(http.StatusOK)
	if r := ringOwners(t, a); len(r) != 0 {
		t.Fatalf("muted ring: %v", r)
	}
	a.Get("/v1/stories/" + id).Expect(http.StatusOK)
	a.Delete("/v1/mutes/" + b.ID).Expect(http.StatusNoContent)

	// Expiry: read-time predicate first, then the job marks it expired and emits story.expired.
	env.Exec(`UPDATE stories SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = $1`, id)
	a.Get("/v1/stories/"+id).ExpectError(http.StatusNotFound, "not_found")
	if g := b.Get("/v1/stories/" + id).Expect(http.StatusOK).Map(); g["expired"] != true {
		t.Fatalf("owner expired story: %v", g)
	}
	if err := env.App.Scheduler.RunJob(context.Background(), "stories.expire"); err != nil {
		t.Fatal(err)
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.story.expire'`); n != 1 {
		t.Fatalf("expire jobs: %d", n)
	}
	if err := env.App.Scheduler.RunJob(context.Background(), "stories.expire"); err != nil { // idempotent ids
		t.Fatal(err)
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.story.expire'`); n != 1 {
		t.Fatalf("expire jobs after a second run: %d", n)
	}
	arch := b.Get("/v1/me/stories/archive").Expect(http.StatusOK).Map()["items"].([]any)
	if len(arch) != 2 {
		t.Fatalf("archive: %v", arch)
	}

	// Delete: owner only; the backing site stops being served.
	a.Delete("/v1/stories/"+st2["id"].(string)).ExpectError(http.StatusForbidden, "forbidden")
	b.Delete("/v1/stories/" + st2["id"].(string)).Expect(http.StatusNoContent)
	a.Get("/v1/stories/"+st2["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
	if env.QueryInt(`SELECT count(*) FROM sites WHERE id = $1 AND state = 'unpublished'`, st2["site_id"]) != 1 {
		t.Fatal("backing site still published")
	}
	b.Delete("/v1/stories/"+st2["id"].(string)).ExpectError(http.StatusNotFound, "not_found")
}

func TestStoryAudience(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	b, follower, friend, other := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	follower.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	id := friend.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)
	b.Post("/v1/friend-requests/"+id+"/accept", nil).Expect(http.StatusOK)
	fol := postStory(t, b, "followers", nil)["id"].(string)
	fri := postStory(t, b, "friends", nil)["id"].(string)
	follower.Get("/v1/stories/" + fol).Expect(http.StatusOK)
	friend.Get("/v1/stories/" + fol).Expect(http.StatusOK)
	other.Get("/v1/stories/"+fol).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/stories/"+fol).ExpectError(http.StatusNotFound, "not_found")
	friend.Get("/v1/stories/" + fri).Expect(http.StatusOK)
	follower.Get("/v1/stories/"+fri).ExpectError(http.StatusNotFound, "not_found")
	if r := ringOwners(t, friend); !r[b.ID] {
		t.Fatalf("friend ring: %v", r)
	}
	// Blocked either way ⇒ not found and absent from the ring.
	b.Put("/v1/blocks/"+friend.ID, nil).Expect(http.StatusNoContent)
	friend.Get("/v1/stories/"+fol).ExpectError(http.StatusNotFound, "not_found")
	if r := ringOwners(t, friend); len(r) != 0 {
		t.Fatalf("ring after block: %v", r)
	}
	// Unpublishing the backing site soft-deletes the story (stories-cleanup consumer).
	var siteID string
	_ = env.Deps.DB.Pool.QueryRow(context.Background(), `SELECT site_id FROM stories WHERE id = $1`, fol).Scan(&siteID)
	b.Post("/v1/studio/sites/"+siteID+"/unpublish", map[string]any{"confirm": true}).Expect(http.StatusOK)
	env.Eventually(func() bool {
		return env.QueryInt(`SELECT count(*) FROM stories WHERE id = $1 AND deleted_at IS NOT NULL`, fol) == 1
	}, 20*time.Second, "story soft-deleted after unpublish")
	b.Get("/v1/stories/"+fol).ExpectError(http.StatusNotFound, "not_found")
}

// TestStoryEngagement: comments and reactions on a story target; the owner sees viewers' reactions.
func TestStoryEngagement(t *testing.T) {
	env := testkit.Start(t)
	b, a := env.NewUser(), env.NewUser()
	id := postStory(t, b, "public", nil)["id"].(string)
	a.Post("/v1/stories/"+id+"/views", nil).Expect(http.StatusNoContent)
	a.Post("/v1/reactions", map[string]any{"target_type": "story", "target_id": id, "kind": "fire"}).Expect(http.StatusOK)
	a.Post("/v1/comments", map[string]any{"target_type": "story", "target_id": id, "body": "Nice day"}).Expect(http.StatusCreated)
	if g := a.Get("/v1/stories/" + id).Expect(http.StatusOK).Map(); len(g["viewer_reactions"].([]any)) != 1 {
		t.Fatalf("viewer_reactions: %v", g["viewer_reactions"])
	}
	vs := b.Get("/v1/stories/" + id + "/viewers").Expect(http.StatusOK).Map()["items"].([]any)
	if len(vs) != 1 || vs[0].(map[string]any)["reactions"].([]any)[0] != "fire" {
		t.Fatalf("viewer reactions: %v", vs)
	}
	if n := len(env.Client().Get("/v1/comments?target_type=story&target_id=" + id).Expect(http.StatusOK).Map()["items"].([]any)); n != 1 {
		t.Fatalf("story comments: %d", n)
	}
	// After expiry the story's engagement is no longer visible to others (D-6.4).
	env.Exec(`UPDATE stories SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = $1`, id)
	a.Get("/v1/comments?target_type=story&target_id="+id).ExpectError(http.StatusNotFound, "not_found")
	a.Post("/v1/reactions", map[string]any{"target_type": "story", "target_id": id, "kind": "clap"}).ExpectError(http.StatusNotFound, "not_found")
}
