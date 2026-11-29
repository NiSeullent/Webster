package securitytest

import (
	"net/http"
	"strings"
	"testing"

	"webster/server/internal/testkit"
)

// AdminSurface: every /v1/admin/* operation needs its staff role server-side (anonymous 401, users 403 with a
// sampled `policy.denied` audit row, moderators 403 on admin-only operations), every staff read and write is audited
// (data-model.md D-9.2, D-9.5), and a revoked role stops working on the next request.
func init() { register("AdminSurface", testAdminSurface) }

func testAdminSurface(t *testing.T, w *World) {
	env := w.Env
	spec, _ := testkit.Spec()
	adminOnly := map[string]bool{"listAuditLogs": true, "grantRole": true, "revokeRole": true}
	audits := func(actor, action string) int {
		return env.QueryInt(`SELECT count(*) FROM audit_logs WHERE actor_id = $1 AND action = $2`, actor, action)
	}
	var adminOps []string
	for _, id := range spec.OperationIDs() {
		op, _ := spec.Operation(id)
		if strings.HasPrefix(op.Path, "/v1/admin/") {
			adminOps = append(adminOps, id)
		}
	}
	if len(adminOps) < 10 {
		t.Fatalf("admin operations: %v", adminOps)
	}
	plain := user(t, env.NewUser())
	for _, id := range adminOps {
		op, _ := spec.Operation(id)
		if r, _, _ := w.callOp(t, w.Anon, op); r.Status != http.StatusUnauthorized {
			t.Errorf("%s anonymous: %s", id, fmtStatus(r))
		}
		for _, a := range []actor{{"user", plain.Client, plain.ID}, {"follower", w.Follower.Client, w.Follower.ID}} {
			if r, _, _ := w.callOp(t, a.C, op); r.Status != http.StatusForbidden || r.Code() != "forbidden" {
				t.Errorf("%s as %s: %s", id, a.Name, fmtStatus(r))
			}
		}
		if adminOnly[id] {
			if r, _, _ := w.callOp(t, w.Moderator.Client, op); r.Status != http.StatusForbidden {
				t.Errorf("admin-only %s as moderator: %s", id, fmtStatus(r))
			}
		}
	}
	if audits(plain.ID, "policy.denied") == 0 {
		t.Error("denied admin access by a user is not audited (policy.denied)")
	}

	// Staff reads and writes are audited.
	mod := w.Moderator
	before := audits(mod.ID, "admin.report_read")
	mod.Get("/v1/admin/reports/" + w.Report).Expect(http.StatusOK)
	if audits(mod.ID, "admin.report_read") != before+1 {
		t.Error("getReport not audited (admin.report_read)")
	}
	before = audits(w.Admin.ID, "admin.audit_read")
	w.Admin.Get("/v1/admin/audit-logs?limit=5").Expect(http.StatusOK)
	if audits(w.Admin.ID, "admin.audit_read") != before+1 {
		t.Error("listAuditLogs not audited (admin.audit_read)")
	}
	mod.Patch("/v1/admin/reports/"+w.Report, map[string]any{"status": "triaged"}).Expect(http.StatusOK)
	if audits(mod.ID, "moderation.report_triage") == 0 {
		t.Error("updateReport not audited")
	}
	if audits(mod.ID, "moderation.remove_content") == 0 || audits(mod.ID, "moderation.suspend_user") == 0 {
		t.Error("moderation actions not audited")
	}

	// Role grant/revoke: audited, effective immediately (roles are read per request, not cached in the session).
	cand := user(t, env.NewUser())
	cand.Get("/v1/admin/reports").ExpectError(http.StatusForbidden, "forbidden")
	w.Admin.Put("/v1/admin/users/"+cand.ID+"/roles/moderator", nil).Expect(http.StatusNoContent)
	if audits(w.Admin.ID, "admin.role_grant") == 0 {
		t.Error("grantRole not audited")
	}
	cand.Get("/v1/admin/reports").Expect(http.StatusOK)
	w.Admin.Delete("/v1/admin/users/" + cand.ID + "/roles/moderator").Expect(http.StatusNoContent)
	if audits(w.Admin.ID, "admin.role_revoke") == 0 {
		t.Error("revokeRole not audited")
	}
	cand.Get("/v1/admin/reports").ExpectError(http.StatusForbidden, "forbidden")
	// A moderator cannot escalate to admin.
	mod.Put("/v1/admin/users/"+mod.ID+"/roles/admin", nil).ExpectError(http.StatusForbidden, "forbidden")
	// The audit log is append-only (D-9.1).
	if _, err := env.Deps.DB.Pool.Exec(t.Context(), `DELETE FROM audit_logs WHERE actor_id = $1`, mod.ID); err == nil {
		t.Error("audit_logs rows could be deleted")
	}
	if _, err := env.Deps.DB.Pool.Exec(t.Context(), `UPDATE audit_logs SET action = 'x' WHERE actor_id = $1`, mod.ID); err == nil {
		t.Error("audit_logs rows could be updated")
	}
}
