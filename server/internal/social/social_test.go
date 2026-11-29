package social_test

import (
	"net/http"
	"testing"

	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/policy"
	"webster/server/internal/social"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func items(t *testing.T, r *testkit.Response) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, x := range r.Map()["items"].([]any) {
		out = append(out, x.(map[string]any))
	}
	return out
}

func userIDs(list []map[string]any) []string {
	var out []string
	for _, x := range list {
		out = append(out, x["user"].(map[string]any)["id"].(string))
	}
	return out
}

func TestFollowFlow(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()

	r := a.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK).Map()
	if r["following"] != true || r["follower_count"].(float64) != 1 {
		t.Fatalf("follow: %v", r)
	}
	a.Put("/v1/users/"+b.ID+"/follow", map[string]any{}).Expect(http.StatusOK) // idempotent
	if n := env.QueryInt(`SELECT follower_count FROM profiles WHERE user_id = $1`, b.ID); n != 1 {
		t.Fatalf("follower_count %d", n)
	}
	if n := env.QueryInt(`SELECT following_count FROM profiles WHERE user_id = $1`, a.ID); n != 1 {
		t.Fatalf("following_count %d", n)
	}
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.social.followed'`); n != 1 {
		t.Fatalf("followed events %d", n)
	}
	a.Put("/v1/users/"+a.ID+"/follow", nil).ExpectError(http.StatusConflict, "conflict")
	a.Put("/v1/users/usr_00000000000000000000000000/follow", nil).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Put("/v1/users/"+b.ID+"/follow", nil).ExpectError(http.StatusUnauthorized, "unauthenticated")
	c.Put("/v1/users/"+b.ID+"/follow", map[string]any{"via_site_id": "sit_00000000000000000000000000"}).Expect(http.StatusOK)

	// Lists: anonymous and authenticated (with relationship), newest first, cursor pagination.
	fl := items(t, env.Client().Get("/v1/users/"+b.ID+"/followers").Expect(http.StatusOK))
	if got := userIDs(fl); len(got) != 2 || got[0] != c.ID || got[1] != a.ID || fl[0]["relationship"] != nil {
		t.Fatalf("followers: %v", fl)
	}
	p1 := a.Get("/v1/users/" + b.ID + "/followers?limit=1").Expect(http.StatusOK).Map()
	if p1["next_cursor"] == nil {
		t.Fatal("expected a next cursor")
	}
	rel := p1["items"].([]any)[0].(map[string]any)["relationship"].(map[string]any)
	if rel["user_id"] != c.ID || rel["self"] != false {
		t.Fatalf("relationship: %v", rel)
	}
	p2 := items(t, a.Get("/v1/users/"+b.ID+"/followers?limit=1&cursor="+testkit.Q(p1["next_cursor"].(string))).Expect(http.StatusOK))
	if got := userIDs(p2); len(got) != 1 || got[0] != a.ID {
		t.Fatalf("page 2: %v", got)
	}
	a.Get("/v1/users/"+b.ID+"/followers?cursor=bogus").ExpectError(http.StatusBadRequest, "invalid_cursor")
	if got := userIDs(items(t, b.Get("/v1/users/"+a.ID+"/following").Expect(http.StatusOK))); len(got) != 1 || got[0] != b.ID {
		t.Fatalf("following: %v", got)
	}

	// followers_list_visibility = private: only the owner.
	p := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"followers_list_visibility": "private"}})
	a.Put("/v1/users/"+p.ID+"/follow", nil).Expect(http.StatusOK)
	a.Get("/v1/users/"+p.ID+"/followers").ExpectError(http.StatusForbidden, "privacy_restricted")
	p.Get("/v1/users/" + p.ID + "/followers").Expect(http.StatusOK)

	// Unfollow.
	r = a.Delete("/v1/users/" + b.ID + "/follow").Expect(http.StatusOK).Map()
	if r["following"] != false || r["follower_count"].(float64) != 1 {
		t.Fatalf("unfollow: %v", r)
	}
	a.Delete("/v1/users/" + b.ID + "/follow").Expect(http.StatusOK)
	if n := env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.social.unfollowed'`); n != 1 {
		t.Fatalf("unfollowed events %d", n)
	}
}

func TestFriendRequests(t *testing.T) {
	env := testkit.Start(t)
	a, b, c := env.NewUser(), env.NewUser(), env.NewUser()

	r := a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID, "message": "hi"}).Expect(http.StatusCreated).Map()
	if r["status"] != "pending" {
		t.Fatalf("send: %v", r)
	}
	req := r["request"].(map[string]any)
	reqID := req["id"].(string)
	// Idempotent resend returns the pending request.
	r2 := a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()
	if r2["request"].(map[string]any)["id"] != reqID {
		t.Fatalf("resend created a new request: %v", r2)
	}
	in := items(t, b.Get("/v1/friend-requests").Expect(http.StatusOK))
	if len(in) != 1 || in[0]["id"] != reqID || in[0]["from"].(map[string]any)["id"] != a.ID {
		t.Fatalf("incoming: %v", in)
	}
	if out := items(t, a.Get("/v1/friend-requests?direction=outgoing").Expect(http.StatusOK)); len(out) != 1 {
		t.Fatalf("outgoing: %v", out)
	}
	rel := b.Get("/v1/users/" + a.ID + "/relationship").Expect(http.StatusOK).Map()
	if fr := rel["friend_request"].(map[string]any); fr["direction"] != "incoming" || rel["can_friend_request"] != false {
		t.Fatalf("relationship: %v", rel)
	}
	// Only the recipient accepts; the sender gets 403, strangers 404.
	a.Post("/v1/friend-requests/"+reqID+"/accept", nil).ExpectError(http.StatusForbidden, "forbidden")
	c.Post("/v1/friend-requests/"+reqID+"/accept", nil).ExpectError(http.StatusNotFound, "not_found")
	acc := b.Post("/v1/friend-requests/"+reqID+"/accept", nil).Expect(http.StatusOK).Map()
	if acc["user"].(map[string]any)["id"] != a.ID || acc["relationship"].(map[string]any)["friend"] != true {
		t.Fatalf("accept: %v", acc)
	}
	b.Post("/v1/friend-requests/"+reqID+"/accept", nil).ExpectError(http.StatusConflict, "conflict")
	a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).ExpectError(http.StatusConflict, "conflict")
	if n := env.QueryInt(`SELECT friend_count FROM profiles WHERE user_id = $1`, a.ID); n != 1 {
		t.Fatalf("friend_count %d", n)
	}
	if got := userIDs(items(t, c.Get("/v1/users/"+a.ID+"/friends").Expect(http.StatusOK))); len(got) != 1 || got[0] != b.ID {
		t.Fatalf("friends: %v", got)
	}

	// A pending reverse request is accepted instead (status friends).
	c.Post("/v1/friend-requests", map[string]any{"user_id": a.ID}).Expect(http.StatusCreated)
	rr := a.Post("/v1/friend-requests", map[string]any{"user_id": c.ID}).Expect(http.StatusCreated).Map()
	if rr["status"] != "friends" || rr["request"].(map[string]any)["status"] != "accepted" {
		t.Fatalf("auto-accept: %v", rr)
	}

	// Decline and cancel.
	d := env.NewUser()
	id1 := d.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)
	d.Post("/v1/friend-requests/"+id1+"/decline", nil).ExpectError(http.StatusForbidden, "forbidden")
	b.Post("/v1/friend-requests/"+id1+"/decline", nil).Expect(http.StatusNoContent)
	b.Post("/v1/friend-requests/"+id1+"/cancel", nil).ExpectError(http.StatusForbidden, "forbidden")
	id2 := d.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)
	d.Post("/v1/friend-requests/"+id2+"/cancel", nil).Expect(http.StatusNoContent)
	d.Post("/v1/friend-requests/"+id2+"/cancel", nil).ExpectError(http.StatusConflict, "conflict")

	// Privacy: who_can_friend_request.
	nobody := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_friend_request": "nobody"}})
	a.Post("/v1/friend-requests", map[string]any{"user_id": nobody.ID}).ExpectError(http.StatusForbidden, "privacy_restricted")
	fo := env.NewUser(testkit.UserOptions{Privacy: map[string]any{"who_can_friend_request": "followers"}})
	a.Post("/v1/friend-requests", map[string]any{"user_id": fo.ID}).ExpectError(http.StatusForbidden, "privacy_restricted")
	a.Put("/v1/users/"+fo.ID+"/follow", nil).Expect(http.StatusOK)
	a.Post("/v1/friend-requests", map[string]any{"user_id": fo.ID}).Expect(http.StatusCreated)
	a.Post("/v1/friend-requests", map[string]any{"user_id": a.ID}).ExpectError(http.StatusConflict, "conflict")

	// Unfriend.
	a.Delete("/v1/friends/" + b.ID).Expect(http.StatusNoContent)
	a.Delete("/v1/friends/"+b.ID).ExpectError(http.StatusNotFound, "not_found")
	if n := env.QueryInt(`SELECT friend_count FROM profiles WHERE user_id = $1`, b.ID); n != 0 {
		t.Fatalf("friend_count after unfriend %d", n)
	}
	for _, s := range []string{"friend_requested", "friend_accepted", "unfriended"} {
		if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = $1`, "webster.social."+s) == 0 {
			t.Fatalf("missing event %s", s)
		}
	}
}

func TestBlockAndMute(t *testing.T) {
	env := testkit.Start(t)
	a, b := env.NewUser(), env.NewUser()
	a.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	b.Put("/v1/users/"+a.ID+"/follow", nil).Expect(http.StatusOK)
	id := a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)
	b.Post("/v1/friend-requests/"+id+"/accept", nil).Expect(http.StatusOK)
	c := env.NewUser()
	pend := c.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).Expect(http.StatusCreated).Map()["request"].(map[string]any)["id"].(string)

	// B blocks A: follows both ways, the friendship and pending requests between them go.
	b.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent)
	b.Put("/v1/blocks/"+a.ID, nil).Expect(http.StatusNoContent) // idempotent
	b.Put("/v1/blocks/"+b.ID, nil).ExpectError(http.StatusConflict, "conflict")
	if env.QueryInt(`SELECT count(*) FROM follows WHERE follower_id IN ($1, $2)`, a.ID, b.ID) != 0 ||
		env.QueryInt(`SELECT count(*) FROM friendships WHERE user_a IN ($1, $2) OR user_b IN ($1, $2)`, a.ID, b.ID) != 0 {
		t.Fatal("block did not remove follows / friendship")
	}
	for _, u := range []string{a.ID, b.ID} {
		if env.QueryInt(`SELECT follower_count + following_count + friend_count FROM profiles WHERE user_id = $1`, u) != 0 {
			t.Fatalf("counters not reset for %s", u)
		}
	}
	if env.QueryInt(`SELECT count(*) FROM friend_requests WHERE id = $1 AND status = 'pending'`, pend) != 1 {
		t.Fatal("an unrelated pending request was touched")
	}
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'social.block' AND actor_id = $1`, b.ID) != 1 {
		t.Fatal("block not audited")
	}
	// A (blocked) sees B as not found everywhere; B (blocker) gets `blocked` on actions.
	a.Get("/v1/users/"+b.ID+"/relationship").ExpectError(http.StatusNotFound, "not_found")
	a.Get("/v1/users/"+b.ID+"/followers").ExpectError(http.StatusNotFound, "not_found")
	a.Get("/v1/users/"+b.ID).ExpectError(http.StatusNotFound, "not_found")
	a.Put("/v1/users/"+b.ID+"/follow", nil).ExpectError(http.StatusNotFound, "not_found")
	a.Post("/v1/friend-requests", map[string]any{"user_id": b.ID}).ExpectError(http.StatusNotFound, "not_found")
	b.Put("/v1/users/"+a.ID+"/follow", nil).ExpectError(http.StatusForbidden, "blocked")
	if rel := b.Get("/v1/users/" + a.ID + "/relationship").Expect(http.StatusOK).Map(); rel["blocking"] != true {
		t.Fatalf("blocker relationship: %v", rel)
	}
	// Blocked users disappear from the other's lists.
	c.Put("/v1/users/"+b.ID+"/follow", nil).Expect(http.StatusOK)
	a.Put("/v1/users/"+c.ID+"/follow", nil).Expect(http.StatusOK)
	if got := userIDs(items(t, b.Get("/v1/users/"+c.ID+"/followers").Expect(http.StatusOK))); len(got) != 0 {
		t.Fatalf("blocked user listed: %v", got)
	}
	bl := items(t, b.Get("/v1/blocks").Expect(http.StatusOK))
	if len(bl) != 1 || bl[0]["user"].(map[string]any)["id"] != a.ID {
		t.Fatalf("blocks: %v", bl)
	}
	b.Delete("/v1/blocks/" + a.ID).Expect(http.StatusNoContent)
	a.Get("/v1/users/" + b.ID + "/relationship").Expect(http.StatusOK)
	if len(items(t, b.Get("/v1/blocks").Expect(http.StatusOK))) != 0 {
		t.Fatal("unblock did not remove the block")
	}

	// Mutes.
	m := a.Put("/v1/mutes/"+b.ID, nil).Expect(http.StatusOK).Map()
	if m["mute_sites"] != true || m["mute_stories"] != true || m["user"].(map[string]any)["id"] != b.ID {
		t.Fatalf("mute: %v", m)
	}
	m = a.Put("/v1/mutes/"+b.ID, map[string]any{"mute_stories": false}).Expect(http.StatusOK).Map()
	if m["mute_stories"] != false || m["mute_sites"] != true {
		t.Fatalf("mute update: %v", m)
	}
	a.Put("/v1/mutes/"+b.ID, map[string]any{"mute_stories": false, "mute_sites": false}).ExpectError(http.StatusBadRequest, "validation_failed")
	a.Put("/v1/mutes/"+a.ID, nil).ExpectError(http.StatusConflict, "conflict")
	if rel := a.Get("/v1/users/" + b.ID + "/relationship").Expect(http.StatusOK).Map(); rel["muting"].(map[string]any)["sites"] != true {
		t.Fatalf("muting: %v", rel)
	}
	if len(items(t, a.Get("/v1/mutes").Expect(http.StatusOK))) != 1 {
		t.Fatal("mutes list")
	}
	a.Delete("/v1/mutes/" + b.ID).Expect(http.StatusNoContent)
	if len(items(t, a.Get("/v1/mutes").Expect(http.StatusOK))) != 0 {
		t.Fatal("unmute")
	}
}

// TestProviders: social replaces the bootstrap defaults.
func TestProviders(t *testing.T) {
	env := testkit.Start(t)
	if _, ok := kernel.Lookup[social.Graph](env.Deps.Registry); !ok {
		t.Fatal("social.Graph not provided")
	}
	rs, _ := kernel.Lookup[policy.RelationSource](env.Deps.Registry)
	if _, ok := rs.(social.Graph); !ok {
		t.Fatalf("policy.RelationSource is %T, want the social module", rs)
	}
	bl, _ := kernel.Lookup[moderation.Blocker](env.Deps.Registry)
	if _, ok := bl.(social.Writer); !ok {
		t.Fatalf("moderation.Blocker is %T", bl)
	}
	// Writer used by seeding.
	a, b := env.NewUser(), env.NewUser()
	w := bl.(social.Writer)
	if err := w.Befriend(t.Context(), a.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	if err := w.Follow(t.Context(), a.ID, b.ID, ""); err != nil {
		t.Fatal(err)
	}
	rel := a.Get("/v1/users/" + b.ID + "/relationship").Expect(http.StatusOK).Map()
	if rel["friend"] != true || rel["following"] != true {
		t.Fatalf("writer: %v", rel)
	}
}
