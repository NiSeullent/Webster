package moderation_test

import (
	"context"
	"net/http"
	"testing"
	"time"

	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/config"
	"webster/server/internal/platform/ids"
	"webster/server/internal/testkit"
)

func TestMain(m *testing.M) { testkit.Main(m) }

func TestReports(t *testing.T) {
	env := testkit.Start(t)
	reporter := env.NewUser()
	target := env.NewUser()
	rep := reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "harassment",
		"details": "rude"}).Expect(http.StatusCreated).Map()
	if rep["status"] != "open" || rep["target_id"] != target.ID {
		t.Fatalf("report: %v", rep)
	}
	reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "spam"}).
		ExpectError(http.StatusConflict, "already_exists")
	reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": reporter.ID, "reason": "spam"}).
		ExpectError(http.StatusUnprocessableEntity, "not_supported")
	reporter.Post("/v1/reports", map[string]any{"target_type": "site", "target_id": target.ID, "reason": "spam"}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": "usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW", "reason": "spam"}).
		ExpectError(http.StatusNotFound, "not_found")
	reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "boredom"}).
		ExpectError(http.StatusBadRequest, "validation_failed")
	env.Client().Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "spam"}).
		ExpectError(http.StatusUnauthorized, "unauthenticated")
	// Reporting a site (bootstrap resolver) with block_user also blocks its owner.
	sid := ids.New(ids.Site)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility, state) VALUES ($1, $2, 'page', 'Spam', 'spam', 'private', 'draft')`, sid, target.ID)
	reporter.Post("/v1/reports", map[string]any{"target_type": "site", "target_id": sid, "reason": "spam"}).
		ExpectError(http.StatusNotFound, "not_found") // not visible to the reporter
	sid2 := ids.New(ids.Site)
	env.Exec(`INSERT INTO sites (id, owner_id, kind, title, slug, visibility) VALUES ($1, $2, 'page', 'Spam2', 'spam2', 'public')`, sid2, target.ID)
	bid := ids.New(ids.Build)
	env.Exec(`INSERT INTO site_builds (id, site_id, kind, status, source_hash, asset_bindings_hash, compiler_version, bundle_key,
		bundle_bytes, content_hash, bundle_sha256, finished_at) VALUES ($1, $2, 'release', 'succeeded', $3, $3, '1.0.0', 'b/'||$1, 10, $3, $3, now())`,
		bid, sid2, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
	env.Exec(`UPDATE sites SET state = 'published', published_build_id = $2 WHERE id = $1`, sid2, bid)
	env.Exec(`INSERT INTO follows (follower_id, followee_id) VALUES ($1, $2)`, reporter.ID, target.ID)
	reporter.Post("/v1/reports", map[string]any{"target_type": "site", "target_id": sid2, "reason": "spam", "block_user": true}).
		Expect(http.StatusCreated)
	if env.QueryInt(`SELECT count(*) FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`, reporter.ID, target.ID) != 1 ||
		env.QueryInt(`SELECT count(*) FROM follows WHERE follower_id = $1`, reporter.ID) != 0 {
		t.Fatal("block_user did not block / clean up follows")
	}
	mine := reporter.Get("/v1/me/reports?limit=1").Expect(http.StatusOK).Map()
	if len(mine["items"].([]any)) != 1 || mine["next_cursor"] == nil {
		t.Fatalf("my reports: %v", mine)
	}
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.moderation.report_created'`) != 2 {
		t.Fatal("report_created events")
	}
}

func TestReportRateLimit(t *testing.T) {
	env := testkit.Start(t, testkit.Options{Configure: func(c *config.Config) { c.RateLimitScale = 1 }})
	reporter := env.NewUser()
	statuses := map[int]int{}
	for i := 0; i < 11; i++ {
		target := env.NewUser()
		statuses[reporter.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": target.ID, "reason": "spam"}).Status]++
	}
	if statuses[http.StatusCreated] != 10 || statuses[http.StatusTooManyRequests] != 1 {
		t.Fatalf("report class 10/h: %v", statuses)
	}
}

func TestStaffWorkflow(t *testing.T) {
	env := testkit.Start(t)
	mod := env.Moderator()
	admin := env.Admin()
	user := env.NewUser()
	bad := env.NewUser()
	rid := user.Post("/v1/reports", map[string]any{"target_type": "user", "target_id": bad.ID, "reason": "scam"}).
		Expect(http.StatusCreated).Str("id")

	// Non-staff: 403 and audited.
	user.Get("/v1/admin/reports").ExpectError(http.StatusForbidden, "forbidden")
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'policy.denied' AND actor_id = $1`, user.ID) != 1 {
		t.Fatal("denied admin access not audited")
	}
	list := mod.Get("/v1/admin/reports?status=open&reason=scam").Expect(http.StatusOK).Map()
	if len(list["items"].([]any)) != 1 {
		t.Fatalf("queue: %v", list)
	}
	mod.Get("/v1/admin/reports?status=dismissed").Expect(http.StatusOK)
	got := mod.Get("/v1/admin/reports/" + rid).Expect(http.StatusOK).Map()
	if got["reporter"].(map[string]any)["id"] != user.ID || got["target_owner"].(map[string]any)["id"] != bad.ID {
		t.Fatalf("admin report: %v", got)
	}
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'admin.report_read' AND actor_id = $1`, mod.ID) != 1 {
		t.Fatal("report read not audited")
	}
	mod.Patch("/v1/admin/reports/"+rid, map[string]any{"status": "triaged", "priority": 1, "assignee_id": mod.ID}).Expect(http.StatusOK)
	mod.Patch("/v1/admin/reports/"+rid, map[string]any{"assignee_id": user.ID}).ExpectError(http.StatusBadRequest, "validation_failed")

	// Resolve with a temporary suspension: status, sessions, report state, notifications.
	until := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	res := mod.Post("/v1/admin/reports/"+rid+"/resolve", map[string]any{"outcome": "actioned", "note": "confirmed scam",
		"actions": []map[string]any{{"action": "suspend_user", "target_type": "user", "target_id": bad.ID, "reason": "scam",
			"expires_at": until, "user_message": "Your account is suspended for 1 hour."}}}).Expect(http.StatusOK).Map()
	if res["status"] != "actioned" || len(res["actions"].([]any)) != 1 || res["resolved_by"].(map[string]any)["id"] != mod.ID {
		t.Fatalf("resolved: %v", res)
	}
	bad.Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
	env.Client().Post("/v1/auth/login", map[string]any{"login": bad.Handle, "password": bad.Password}).
		ExpectError(http.StatusForbidden, "account_suspended")
	env.Client().Get("/v1/users/"+bad.ID).ExpectError(http.StatusNotFound, "not_found")
	mod.Post("/v1/admin/reports/"+rid+"/resolve", map[string]any{"outcome": "dismissed"}).ExpectError(http.StatusConflict, "conflict")
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject = 'webster.notify.fanout'`) < 2 {
		t.Fatal("reporter/owner notifications not enqueued")
	}
	// The suspension expires through the scheduler.
	env.Exec(`UPDATE moderation_actions SET expires_at = now() - interval '1 second' WHERE target_id = $1`, bad.ID)
	if err := env.App.Scheduler.RunJob(context.Background(), "moderation.expire_actions"); err != nil {
		t.Fatal(err)
	}
	env.Client().Post("/v1/auth/login", map[string]any{"login": bad.Handle, "password": bad.Password}).Expect(http.StatusOK)

	// Moderators cannot act on admins; nobody can suspend themselves.
	mod.Post("/v1/admin/actions", map[string]any{"action": "suspend_user", "target_type": "user", "target_id": admin.ID, "reason": "x"}).
		ExpectError(http.StatusForbidden, "forbidden")
	admin.Post("/v1/admin/actions", map[string]any{"action": "ban_user", "target_type": "user", "target_id": admin.ID, "reason": "x"}).
		ExpectError(http.StatusUnprocessableEntity, "not_supported")
	mod.Post("/v1/admin/actions", map[string]any{"action": "suspend_user", "target_type": "site", "target_id": ids.New(ids.Site), "reason": "x"}).
		ExpectError(http.StatusUnprocessableEntity, "not_supported")
	mod.Post("/v1/admin/actions", map[string]any{"action": "warn", "target_type": "user", "target_id": bad.ID, "reason": "x",
		"expires_at": "2000-01-01T00:00:00Z"}).ExpectError(http.StatusBadRequest, "validation_failed")

	// Content flags drive policy; reversal removes them.
	flags, _ := kernel.MustLookup[moderation.Flags](env.Deps.Registry)
	sid := ids.New(ids.Site)
	act := mod.Post("/v1/admin/actions", map[string]any{"action": "hide_content", "target_type": "site", "target_id": sid,
		"reason": "nsfw"}).Expect(http.StatusCreated).Map()
	if act["moderator"].(map[string]any)["id"] != mod.ID {
		t.Fatalf("action: %v", act)
	}
	f, _ := flags.FlagsFor(context.Background(), "site", sid)
	if !f.Hidden {
		t.Fatal("hidden flag missing")
	}
	mod.Post("/v1/admin/actions/"+act["id"].(string)+"/reverse", map[string]any{"reason": "appeal"}).Expect(http.StatusOK)
	f, _ = flags.FlagsFor(context.Background(), "site", sid)
	if f.Hidden {
		t.Fatal("flag survived reversal (cache not invalidated?)")
	}
	mod.Post("/v1/admin/actions/"+act["id"].(string)+"/reverse", map[string]any{"reason": "again"}).ExpectError(http.StatusConflict, "conflict")
	warn := mod.Post("/v1/admin/actions", map[string]any{"action": "warn", "target_type": "user", "target_id": bad.ID, "reason": "w"}).
		Expect(http.StatusCreated).Str("id")
	mod.Post("/v1/admin/actions/"+warn+"/reverse", map[string]any{"reason": "x"}).ExpectError(http.StatusConflict, "conflict")
	acts := mod.Get("/v1/admin/actions?target_type=site&target_id=" + sid).Expect(http.StatusOK).Map()
	if len(acts["items"].([]any)) != 1 {
		t.Fatalf("actions filter: %v", acts)
	}
	if env.QueryInt(`SELECT count(*) FROM event_outbox WHERE subject IN ('webster.moderation.action_applied', 'webster.moderation.action_reversed')`) < 4 {
		t.Fatal("moderation events")
	}
	// revoke_sessions.
	mod.Post("/v1/admin/actions", map[string]any{"action": "revoke_sessions", "target_type": "user", "target_id": user.ID, "reason": "compromised"}).
		Expect(http.StatusCreated)
	user.Get("/v1/auth/me").ExpectError(http.StatusUnauthorized, "session_expired")
}

func TestAuditLogsAndRoles(t *testing.T) {
	env := testkit.Start(t)
	admin := env.Admin()
	mod := env.Moderator()
	u := env.NewUser()
	mod.Get("/v1/admin/audit-logs").ExpectError(http.StatusForbidden, "forbidden")
	page := admin.Get("/v1/admin/audit-logs?limit=2").Expect(http.StatusOK).Map()
	if len(page["items"].([]any)) != 2 || page["next_cursor"] == nil {
		t.Fatalf("audit page: %v", page)
	}
	admin.Get("/v1/admin/audit-logs?cursor=" + testkit.Q(page["next_cursor"].(string))).Expect(http.StatusOK)
	filtered := admin.Get("/v1/admin/audit-logs?action=admin.role_grant&target_id=" + mod.ID).Expect(http.StatusOK).Map()
	if len(filtered["items"].([]any)) != 1 {
		t.Fatalf("filtered: %v", filtered)
	}
	admin.Get("/v1/admin/audit-logs?from=yesterday").ExpectError(http.StatusBadRequest, "validation_failed")
	if env.QueryInt(`SELECT count(*) FROM audit_logs WHERE action = 'admin.audit_read' AND actor_id = $1`, admin.ID) < 2 {
		t.Fatal("audit reads not audited")
	}
	// Append-only: the database rejects updates and deletes.
	if _, err := env.Deps.DB.Pool.Exec(context.Background(), `UPDATE audit_logs SET action = 'x.y'`); err == nil {
		t.Fatal("audit_logs UPDATE allowed")
	}
	if _, err := env.Deps.DB.Pool.Exec(context.Background(), `DELETE FROM audit_logs`); err == nil {
		t.Fatal("audit_logs DELETE allowed")
	}

	mod.Put("/v1/admin/users/"+u.ID+"/roles/moderator", nil).ExpectError(http.StatusForbidden, "forbidden")
	admin.Put("/v1/admin/users/"+u.ID+"/roles/moderator", nil).Expect(http.StatusNoContent)
	if roles := u.Get("/v1/auth/me").Map()["roles"].([]any); len(roles) != 1 || roles[0] != "moderator" {
		t.Fatalf("roles: %v", roles)
	}
	u.Get("/v1/admin/reports").Expect(http.StatusOK)
	admin.Delete("/v1/admin/users/" + u.ID + "/roles/moderator").Expect(http.StatusNoContent)
	u.Get("/v1/admin/reports").ExpectError(http.StatusForbidden, "forbidden")
	admin.Put("/v1/admin/users/usr_01J9Z8Q4X3K7M2N5P6R8S9T0VW/roles/admin", nil).ExpectError(http.StatusNotFound, "not_found")
	admin.Put("/v1/admin/users/"+u.ID+"/roles/god", nil).ExpectError(http.StatusBadRequest, "validation_failed")
	// The last admin cannot be removed.
	env.Exec(`DELETE FROM user_roles WHERE role = 'admin' AND user_id <> $1`, admin.ID)
	admin.Delete("/v1/admin/users/"+admin.ID+"/roles/admin").ExpectError(http.StatusUnprocessableEntity, "not_supported")
	second := env.Admin()
	second.Delete("/v1/admin/users/" + admin.ID + "/roles/admin").Expect(http.StatusNoContent)
}
