package notify_test

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"webster/server/internal/adapters/push"
	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/notify"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func items(r *testkit.Response) []map[string]any {
	var p struct {
		Items []map[string]any `json:"items"`
	}
	r.JSON(&p)
	return p.Items
}

func emit(t *testing.T, env *testkit.Env, subject, actor string, data map[string]any) string {
	t.Helper()
	id, err := env.Deps.Bus.Enqueue(context.Background(), nil, subject, bus.UserActor(actor), data)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func count(env *testkit.Env, sql string, args ...any) func() int {
	return func() int { return env.QueryInt(sql, args...) }
}

func eventually(env *testkit.Env, f func() int, want int, msg string) {
	env.T.Helper()
	env.Eventually(func() bool { return f() == want }, 10*time.Second, "%s (got %d, want %d)", msg, f(), want)
}

func publishSite(env *testkit.Env, owner, visibility string) string {
	sid, bid := ids.New(ids.Site), ids.New(ids.Build)
	h := strings.Repeat("c", 64)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, 'portfolio', 'Fresh work', $3, $4)`,
		sid, owner, strings.ToLower(sid[len(sid)-10:]), visibility)
	env.Exec(`INSERT INTO site_builds (id, site_id, kind, source_hash, asset_bindings_hash, compiler_version) VALUES ($1, $2, 'release', $3, $3, '1.0.0')`, bid, sid, h)
	env.Exec(`UPDATE sites SET state = 'published', published_build_id = $2 WHERE id = $1`, sid, bid)
	return sid
}

func TestFollowNotificationsAggregateAndRead(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, f1, f2, muter := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	emit(t, env, "webster.social.followed", f1.ID, map[string]any{"follower_id": f1.ID, "followee_id": owner.ID})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'follow'`, owner.ID), 1, "follow notification")
	emit(t, env, "webster.social.followed", f2.ID, map[string]any{"follower_id": f2.ID, "followee_id": owner.ID})
	eventually(env, count(env, `SELECT actor_count FROM notifications WHERE recipient_id = $1 AND kind = 'follow'`, owner.ID), 2, "aggregated follow")
	// Activity log of the actor.
	eventually(env, count(env, `SELECT count(*) FROM activities WHERE actor_id = $1 AND verb = 'followed'`, f1.ID), 1, "activity")

	list := items(owner.Get("/v1/notifications").Expect(http.StatusOK))
	if len(list) != 1 || list[0]["kind"] != "follow" || list[0]["actor_count"].(float64) != 2 ||
		list[0]["actor"].(map[string]any)["id"] != f2.ID || list[0]["seen_at"] != nil {
		t.Fatalf("notifications: %v", list)
	}
	// Listing marks as seen, not read.
	if again := items(owner.Get("/v1/notifications")); again[0]["seen_at"] == nil || again[0]["read_at"] != nil {
		t.Fatalf("seen: %v", again[0])
	}
	uc := owner.Get("/v1/notifications/unread-count").Expect(http.StatusOK).Map()
	if uc["count"].(float64) != 1 || uc["by_category"].(map[string]any)["social"].(float64) != 1 {
		t.Fatalf("unread: %v", uc)
	}
	// Nobody else sees it.
	f1.Post("/v1/notifications/"+list[0]["id"].(string)+"/read", nil).ExpectError(http.StatusNotFound, "not_found")
	if len(items(f1.Get("/v1/notifications"))) != 0 {
		t.Fatal("follower got the followee's notification")
	}
	owner.Post("/v1/notifications/"+list[0]["id"].(string)+"/read", nil).Expect(http.StatusNoContent)
	if uc := owner.Get("/v1/notifications/unread-count").Map(); uc["count"].(float64) != 0 {
		t.Fatal("still unread")
	}
	if len(items(owner.Get("/v1/notifications?unread_only=true"))) != 0 {
		t.Fatal("unread_only")
	}
	// A new follow after reading starts a new row (aggregation only while unread).
	emit(t, env, "webster.social.followed", muter.ID, map[string]any{"follower_id": muter.ID, "followee_id": owner.ID})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, owner.ID), 2, "new follow row")
	owner.Post("/v1/notifications/read-all", map[string]any{"category": "social"}).Expect(http.StatusNoContent)
	if uc := owner.Get("/v1/notifications/unread-count").Map(); uc["count"].(float64) != 0 {
		t.Fatal("read-all")
	}
	owner.Post("/v1/notifications/read-all", nil).Expect(http.StatusNoContent)
	owner.Post("/v1/notifications/"+ids.New(ids.Notification)+"/read", nil).ExpectError(http.StatusNotFound, "not_found")
	env.Client().Get("/v1/notifications").ExpectError(http.StatusUnauthorized, "unauthenticated")

	// Mutes and blocks suppress notifications caused by that user (D-5.8, RT-4.1).
	env.Exec(`INSERT INTO mutes (muter_id, muted_id) VALUES ($1, $2)`, owner.ID, f1.ID)
	emit(t, env, "webster.engage.reacted", f1.ID, map[string]any{"user_id": f1.ID, "target_type": "comment",
		"target_id": ids.New(ids.Comment), "site_id": nil, "owner_id": owner.ID, "kind": "like", "active": true})
	b, _ := kernel.MustLookup[moderation.Blocker](env.Deps.Registry)
	_ = b.Block(context.Background(), owner.ID, f2.ID)
	emit(t, env, "webster.engage.reacted", f2.ID, map[string]any{"user_id": f2.ID, "target_type": "comment",
		"target_id": ids.New(ids.Comment), "site_id": nil, "owner_id": owner.ID, "kind": "like", "active": true})
	// A positive control from an unrelated user proves the consumer ran.
	other := env.NewUser()
	emit(t, env, "webster.engage.reacted", other.ID, map[string]any{"user_id": other.ID, "target_type": "comment",
		"target_id": ids.New(ids.Comment), "site_id": nil, "owner_id": owner.ID, "kind": "fire", "active": true})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'reaction'`, owner.ID), 1, "reaction from the unrelated user only")
	time.Sleep(300 * time.Millisecond)
	if n := env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1 AND actor_id IN ($2, $3) AND kind = 'reaction'`,
		owner.ID, f1.ID, f2.ID); n != 0 {
		t.Fatal("muted/blocked actor caused a notification")
	}
	// Existing notifications by a now-blocked actor disappear from the list.
	for _, n := range items(owner.Get("/v1/notifications")) {
		if a, ok := n["actor"].(map[string]any); ok && a["id"] == f2.ID {
			t.Fatal("blocked actor's notification listed")
		}
	}
}

func TestCommentFanoutRecipients(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, author, parent, mentioned := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	site := publishSite(env, owner.ID, "public")
	emit(t, env, "webster.engage.commented", author.ID, map[string]any{"comment_id": ids.New(ids.Comment), "target_type": "site",
		"target_id": site, "site_id": site, "site_owner_id": owner.ID, "author_id": author.ID, "parent_id": ids.New(ids.Comment),
		"parent_author_id": parent.ID, "mention_ids": []string{mentioned.ID, author.ID, parent.ID}})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'comment'`, owner.ID), 1, "owner comment")
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'comment_reply'`, parent.ID), 1, "reply")
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND kind = 'mention'`, mentioned.ID), 1, "mention")
	if n := env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1`, author.ID); n != 0 {
		t.Fatal("the author was notified about their own comment")
	}
	if n := env.QueryInt(`SELECT count(*) FROM notifications WHERE recipient_id = $1`, parent.ID); n != 1 {
		t.Fatal("parent author notified twice")
	}
	eventually(env, count(env, `SELECT count(*) FROM activities WHERE actor_id = $1 AND verb = 'commented' AND site_id = $2`, author.ID, site), 1, "comment activity")
	act := items(author.Get("/v1/me/activity").Expect(http.StatusOK))
	if len(act) != 1 || act[0]["verb"] != "commented" {
		t.Fatalf("activity: %v", act)
	}
	if len(items(owner.Get("/v1/me/activity"))) != 0 {
		t.Fatal("activity is private to the actor")
	}
	author.Get("/v1/me/activity?verb=followed").Expect(http.StatusOK)
}

func TestSitePublishedNotifiesFollowers(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	owner, fol, friend, stranger, muter := env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser(), env.NewUser()
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $3), ($2, $3)`, fol.ID, muter.ID, owner.ID)
	a, b := owner.ID, friend.ID
	if a > b {
		a, b = b, a
	}
	env.Exec(`INSERT INTO friendships (user_a, user_b) VALUES ($1, $2)`, a, b)
	env.Exec(`INSERT INTO mutes (muter_id, muted_id, mute_stories, mute_sites) VALUES ($1, $2, false, true)`, muter.ID, owner.ID)
	pub := publishSite(env, owner.ID, "public")
	emit(t, env, "webster.site.published", owner.ID, map[string]any{"site_id": pub, "owner_id": owner.ID, "kind": "portfolio", "visibility": "public"})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE kind = 'site_published' AND subject_id = $1`, pub), 2, "follower + friend")
	for _, u := range []*testkit.User{fol, friend} {
		l := items(u.Get("/v1/notifications"))
		if len(l) != 1 || l[0]["kind"] != "site_published" || l[0]["data"].(map[string]any)["title"] != "Fresh work" || l[0]["site_id"] != pub {
			t.Fatalf("notification: %v", l)
		}
	}
	for _, u := range []*testkit.User{stranger, muter, owner} {
		if len(items(u.Get("/v1/notifications"))) != 0 {
			t.Fatal("stranger, muter or owner notified")
		}
	}
	// Friends-only: only the friend. Unlisted: nobody.
	fr := publishSite(env, owner.ID, "friends")
	emit(t, env, "webster.site.published", owner.ID, map[string]any{"site_id": fr, "owner_id": owner.ID})
	unl := publishSite(env, owner.ID, "unlisted")
	emit(t, env, "webster.site.published", owner.ID, map[string]any{"site_id": unl, "owner_id": owner.ID})
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE kind = 'site_published' AND subject_id = $1`, fr), 1, "friends-only")
	eventually(env, count(env, `SELECT count(*) FROM activities WHERE verb = 'site_published' AND object_id = $1`, unl), 1, "unlisted processed")
	if n := env.QueryInt(`SELECT count(*) FROM notifications WHERE subject_id = $1`, unl); n != 0 {
		t.Fatal("unlisted site announced")
	}
}

func TestPublisherSettingsAndPush(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	u := env.NewUser()
	u.Post("/v1/me/devices", map[string]any{"platform": "ios", "push_provider": "apns", "push_token": "tok-" + u.ID}).Expect(http.StatusCreated)
	s := u.Get("/v1/notifications/settings").Expect(http.StatusOK).Map()
	if s["push_enabled"] != true || s["quiet_hours"] != nil || len(s["categories"].(map[string]any)) != 7 {
		t.Fatalf("defaults: %v", s)
	}
	pub, _ := kernel.MustLookup[notify.Publisher](env.Deps.Registry)
	send := func(kind, cat string) string {
		src := ids.New(ids.Event)
		if err := pub.Fanout(context.Background(), nil, notify.FanoutJob{SourceEventID: src, Kind: kind, Category: cat,
			RecipientIDs: []string{u.ID}, Data: map[string]any{"note": "hi"}}); err != nil {
			t.Fatal(err)
		}
		return src
	}
	log := env.Deps.Push.(*push.Log)
	pushes := func() int {
		n := 0
		for _, p := range log.Sent() {
			if p.Device.UserID == u.ID {
				n++
			}
		}
		return n
	}
	src := send("system", "system")
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, u.ID), 1, "system notification")
	env.Eventually(func() bool { return pushes() == 1 }, 5*time.Second, "push sent")
	if p := log.Sent()[len(log.Sent())-1].Payload; p.CollapseID == "" || strings.Contains(p.Body, "hi") {
		t.Fatalf("push payload: %+v", p)
	}
	// The same source event twice → one notification (idempotent fan-out).
	if err := pub.Fanout(context.Background(), nil, notify.FanoutJob{SourceEventID: src, Kind: "system", Category: "system",
		RecipientIDs: []string{u.ID}}); err != nil {
		t.Fatal(err)
	}
	// Category switches: in_app off → none created; push off → created without push.
	s["categories"].(map[string]any)["commerce"] = map[string]any{"in_app": false, "push": true, "email": false}
	s["categories"].(map[string]any)["marketplace"] = map[string]any{"in_app": true, "push": false, "email": false}
	s["quiet_hours"] = nil
	got := u.Put("/v1/notifications/settings", s).Expect(http.StatusOK).Map()
	if got["categories"].(map[string]any)["commerce"].(map[string]any)["in_app"] != false {
		t.Fatal("settings not stored")
	}
	send("order_placed", "commerce")
	send("listing_acquired", "marketplace")
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1`, u.ID), 2, "marketplace only")
	time.Sleep(300 * time.Millisecond)
	if pushes() != 1 {
		t.Fatalf("push with push switch off: %d", pushes())
	}
	// Quiet hours covering the whole day defer the push (push_deferred_until set, nothing sent).
	s["categories"].(map[string]any)["marketplace"] = map[string]any{"in_app": true, "push": true, "email": false}
	// (The window is evaluated in the user's timezone; 00:00–23:59 covers "now" whatever it is.)
	s["quiet_hours"] = map[string]any{"start": "00:00", "end": "23:59"}
	u.Put("/v1/notifications/settings", s).Expect(http.StatusOK)
	send("listing_review", "marketplace")
	eventually(env, count(env, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND push_deferred_until IS NOT NULL`, u.ID), 1, "deferred push")
	if pushes() != 1 {
		t.Fatal("push sent during quiet hours")
	}
	env.Exec(`UPDATE notifications SET push_deferred_until = now() - interval '1 minute' WHERE recipient_id = $1
		AND push_deferred_until IS NOT NULL`, u.ID)
	if err := env.App.Scheduler.RunJob(context.Background(), "notify.deferred_push"); err != nil {
		t.Fatal(err)
	}
	if pushes() != 2 {
		t.Fatalf("deferred push not delivered: %d", pushes())
	}
	u.Put("/v1/notifications/settings", map[string]any{"push_enabled": true}).ExpectError(http.StatusBadRequest, "validation_failed")
	// Retention job runs.
	if err := env.App.Scheduler.RunJob(context.Background(), "notify.retention"); err != nil {
		t.Fatal(err)
	}
}

func TestRealtimeEventEmitted(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Workers: true})
	cap := env.CaptureEvents("webster.notify.created")
	owner, f := env.NewUser(), env.NewUser()
	emit(t, env, "webster.social.friend_requested", f.ID, map[string]any{"request_id": ids.New(ids.FriendRequest),
		"from_user_id": f.ID, "to_user_id": owner.ID})
	env.Eventually(func() bool {
		_, ok := cap.Find("webster.notify.created", func(d map[string]any) bool { return d["recipient_id"] == owner.ID && d["kind"] == "friend_request" })
		return ok
	}, 10*time.Second, "notify.created")
}
