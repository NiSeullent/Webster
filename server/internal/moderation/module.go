package moderation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/auth"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

// Module implements moderation.
type Module struct {
	d     *kernel.Deps
	log   *slog.Logger
	users users.Reader
	uw    users.Writer
	auth  auth.Authenticator
	media media.Reader

	mu        sync.RWMutex
	resolvers map[string]TargetResolver
	blocker   Blocker
}

var (
	_ Flags                   = (*Module)(nil)
	_ Roles                   = (*Module)(nil)
	_ Reports                 = (*Module)(nil)
	_ TargetRegistry          = (*Module)(nil)
	_ policy.FlagSource       = (*Module)(nil)
	_ policy.FlagsBatchSource = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("moderation"), resolvers: map[string]TargetResolver{}}
	kernel.Provide[Flags](d.Registry, "moderation", m)
	kernel.Provide[policy.FlagSource](d.Registry, "moderation", m)
	kernel.Provide[Roles](d.Registry, "moderation", m)
	kernel.Provide[users.RolesSource](d.Registry, "moderation", m)
	kernel.Provide[Reports](d.Registry, "moderation", m)
	kernel.Provide[TargetRegistry](d.Registry, "moderation", m)
	kernel.Provide[RoleAdmin](d.Registry, "moderation", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "reports", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "moderation" }

func (m *Module) Wire(d *kernel.Deps) error {
	var err error
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.uw, err = kernel.MustLookup[users.Writer](d.Registry); err != nil {
		return err
	}
	if m.auth, err = kernel.MustLookup[auth.Authenticator](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	m.blocker, _ = kernel.Lookup[Blocker](d.Registry)
	m.AddTargetResolver("user", resolverFunc(m.resolveUser))
	m.AddTargetResolver("asset", resolverFunc(m.resolveAsset))
	return nil
}

type resolverFunc func(ctx context.Context, v types.Viewer, t, id string) (TargetInfo, error)

func (f resolverFunc) ResolveTarget(ctx context.Context, v types.Viewer, t, id string) (TargetInfo, error) {
	return f(ctx, v, t, id)
}

// AddTargetResolver implements TargetRegistry (a later registration for the same type replaces the earlier one).
func (m *Module) AddTargetResolver(targetType string, r TargetResolver) {
	m.mu.Lock()
	m.resolvers[targetType] = r
	m.mu.Unlock()
}

// HasTargetResolver reports whether a resolver is registered for targetType.
func (m *Module) HasTargetResolver(targetType string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	_, ok := m.resolvers[targetType]
	return ok
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("createReport", m.createReport)
	r.Handle("listMyReports", m.listMyReports)
	r.Handle("listReports", m.listReports)
	r.Handle("getReport", m.getReport)
	r.Handle("updateReport", m.updateReport)
	r.Handle("resolveReport", m.resolveReport)
	r.Handle("listModerationActions", m.listActions)
	r.Handle("createModerationAction", m.createAction)
	r.Handle("reverseModerationAction", m.reverseAction)
	r.Handle("listAuditLogs", m.listAuditLogs)
	r.Handle("grantRole", m.grantRole)
	r.Handle("revokeRole", m.revokeRole)
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "moderation.expire_actions", Every: time.Minute, Run: m.expireActions}}
}

// ---------------------------------------------------------------------------------------------------------------
// Flags and roles
// ---------------------------------------------------------------------------------------------------------------

const flagTTL = 30 * time.Second

func (m *Module) flagKey(t, id string) string { return m.d.Cache.Key("mod", "flags", t, id) }

func toFlagSet(flags []string) policy.FlagSet {
	var f policy.FlagSet
	for _, x := range flags {
		switch x {
		case "removed":
			f.Removed = true
		case "hidden":
			f.Hidden = true
		case "limited_reach":
			f.LimitedReach = true
		case "age_restricted":
			f.AgeRestricted = true
		}
	}
	return f
}

// FlagsFor implements policy.FlagSource.
func (m *Module) FlagsFor(ctx context.Context, targetType, targetID string) (policy.FlagSet, error) {
	if m.d.Cache != nil {
		if b, err := m.d.Cache.Get(ctx, m.flagKey(targetType, targetID)).Bytes(); err == nil {
			var f policy.FlagSet
			if json.Unmarshal(b, &f) == nil {
				return f, nil
			}
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT flag FROM content_flags WHERE target_type = $1 AND target_id = $2
		AND (expires_at IS NULL OR expires_at > now())`, targetType, targetID)
	if err != nil {
		return policy.FlagSet{}, err
	}
	flags, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return policy.FlagSet{}, err
	}
	f := toFlagSet(flags)
	if m.d.Cache != nil {
		b, _ := json.Marshal(f)
		_ = m.d.Cache.Set(ctx, m.flagKey(targetType, targetID), b, flagTTL).Err()
	}
	return f, nil
}

// FlagsForMany implements policy.FlagsBatchSource (one query, no cache).
func (m *Module) FlagsForMany(ctx context.Context, targetType string, idList []string) (map[string]policy.FlagSet, error) {
	out := make(map[string]policy.FlagSet, len(idList))
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT target_id, array_agg(flag) FROM content_flags
		WHERE target_type = $1 AND target_id = ANY($2) AND (expires_at IS NULL OR expires_at > now())
		GROUP BY target_id`, targetType, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var flags []string
		if err := rows.Scan(&id, &flags); err != nil {
			return nil, err
		}
		out[id] = toFlagSet(flags)
	}
	return out, rows.Err()
}

func (m *Module) invalidateFlags(ctx context.Context, targetType, targetID string) {
	if m.d.Cache != nil {
		_ = m.d.Cache.Del(ctx, m.flagKey(targetType, targetID)).Err()
	}
}

// RolesOf implements Roles and users.RolesSource.
func (m *Module) RolesOf(ctx context.Context, userID string) ([]string, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// GrantRole inserts a role (CLI `webster admin` and seeding).
func (m *Module) GrantRole(ctx context.Context, actorID, userID, role string) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO user_roles (user_id, role, granted_by) VALUES ($1, $2, NULLIF($3, ''))
			ON CONFLICT DO NOTHING`, userID, role, actorID); err != nil {
			if db.PgCode(err) == db.CodeForeignKeyViolation {
				return httpx.ErrNotFound()
			}
			return err
		}
		kind := "admin"
		if actorID == "" {
			kind = "system"
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: actorID, ActorKind: kind, Action: "admin.role_grant",
			TargetType: "user", TargetID: userID, Metadata: map[string]any{"role": role}})
	})
}

// ---------------------------------------------------------------------------------------------------------------
// Staff gate
// ---------------------------------------------------------------------------------------------------------------

func staffKind(v types.Viewer) string {
	if v.HasRole(types.RoleAdmin) {
		return "admin"
	}
	return "moderator"
}

// requireStaff applies policy.CanAdmin; denials are audited as policy.denied (sampled, D-9.2).
func (m *Module) requireStaff(w http.ResponseWriter, r *http.Request, role string) bool {
	v := httpx.ViewerFrom(r)
	d, err := m.d.Policy.CanAdmin(r.Context(), v, role)
	if err != nil {
		httpx.WriteError(w, r, err)
		return false
	}
	if !d.Allowed {
		op := httpx.OperationID(r.Context())
		_, _ = m.d.Audit.RecordSampled(r.Context(), "policy_denied:"+v.UserID+":"+op, time.Minute, audit.Entry{
			ActorID: v.UserID, Action: "policy.denied", Outcome: audit.Denied,
			Metadata: map[string]any{"operation": op, "required_role": role}})
		httpx.WriteError(w, r, d.Err())
		return false
	}
	return true
}

// ---------------------------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------------------------

var targetPrefix = map[string]string{"user": ids.User, "site": ids.Site, "page": ids.Page, "story": ids.Story,
	"comment": ids.Comment, "message": ids.Message, "conversation": ids.Conversation, "guestbook_entry": ids.GuestbookEntry,
	"collection": ids.Collection, "business": ids.Business, "product": ids.Product, "service": ids.Service,
	"listing": ids.Listing, "review": ids.Review, "asset": ids.Asset}

func validTarget(t, id string) error {
	p, ok := targetPrefix[t]
	if !ok {
		return httpx.ErrInvalidField("/target_type", "enum", "Unknown target type.")
	}
	if !ids.Valid(id, p) {
		return httpx.ErrInvalidField("/target_id", "pattern", fmt.Sprintf("A %s id starts with %s.", t, p))
	}
	return nil
}

func priorityOf(reason string) int {
	switch reason {
	case "child_safety":
		return 0
	case "violence", "self_harm", "illegal":
		return 1
	}
	return 2
}

func (m *Module) resolveUser(ctx context.Context, v types.Viewer, _ string, id string) (TargetInfo, error) {
	acc, err := m.d.Policy.CanViewProfile(ctx, v, id)
	if err != nil {
		return TargetInfo{}, err
	}
	if acc == policy.ProfileNone {
		return TargetInfo{}, httpx.ErrNotFound()
	}
	u, err := m.users.Get(ctx, id)
	if err != nil {
		return TargetInfo{}, err
	}
	return TargetInfo{OwnerID: id, Evidence: map[string]any{"handle": u.Handle, "display_name": u.DisplayName,
		"bio": u.Bio}}, nil
}

func (m *Module) resolveAsset(ctx context.Context, v types.Viewer, _ string, id string) (TargetInfo, error) {
	refs, err := m.media.Refs(ctx, []string{id}, v)
	if err != nil {
		return TargetInfo{}, err
	}
	if _, ok := refs[id]; !ok {
		return TargetInfo{}, httpx.ErrNotFound()
	}
	a, err := m.media.Get(ctx, id)
	if err != nil {
		return TargetInfo{}, err
	}
	return TargetInfo{OwnerID: a.OwnerID, Evidence: map[string]any{"asset_id": a.ID, "mime": a.Mime, "sha256": a.SHA256,
		"purpose": a.Purpose}}, nil
}

const reportCols = `id, target_type, target_id, reason, details, status, created_at, updated_at, resolved_at`

func scanReport(row pgx.Row) (Report, error) {
	var r Report
	err := row.Scan(&r.ID, &r.TargetType, &r.TargetID, &r.Reason, &r.Details, &r.Status, &r.CreatedAt, &r.UpdatedAt, &r.ResolvedAt)
	r.CreatedAt, r.UpdatedAt = r.CreatedAt.UTC(), r.UpdatedAt.UTC()
	return r, err
}

// Create implements Reports.
func (m *Module) Create(ctx context.Context, v types.Viewer, in CreateReport) (Report, error) {
	if v.Anonymous() {
		return Report{}, httpx.ErrUnauthenticated()
	}
	if err := validTarget(in.TargetType, in.TargetID); err != nil {
		return Report{}, err
	}
	m.mu.RLock()
	res := m.resolvers[in.TargetType]
	m.mu.RUnlock()
	info := TargetInfo{}
	if res != nil {
		var err error
		if info, err = res.ResolveTarget(ctx, v, in.TargetType, in.TargetID); err != nil {
			return Report{}, err
		}
	}
	if info.OwnerID != "" && info.OwnerID == v.UserID {
		return Report{}, httpx.ErrUnprocessable("not_supported", "You cannot report your own content.")
	}
	if info.Evidence == nil {
		info.Evidence = map[string]any{}
	}
	evidence, _ := json.Marshal(info.Evidence)
	var rep Report
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		rep, err = scanReport(tx.QueryRow(ctx, `INSERT INTO reports (id, reporter_id, target_type, target_id, target_owner_id,
			reason, details, evidence, priority) VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, $7, $8, $9) RETURNING `+reportCols,
			ids.New(ids.Report), v.UserID, in.TargetType, in.TargetID, info.OwnerID, in.Reason, in.Details, evidence,
			priorityOf(in.Reason)))
		if db.IsUnique(err, "reports_open_per_reporter") {
			return httpx.ErrAlreadyExists("You already have an open report about this.")
		}
		if db.PgCode(err) == db.CodeForeignKeyViolation {
			// target owner vanished concurrently
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.moderation.report_created", bus.UserActor(v.UserID),
			map[string]any{"report_id": rep.ID, "target_type": rep.TargetType, "target_id": rep.TargetID, "reason": rep.Reason})
		return err
	})
	if err != nil {
		return Report{}, err
	}
	if in.BlockUser && info.OwnerID != "" && info.OwnerID != v.UserID && m.blocker != nil {
		if err := m.blocker.Block(ctx, v.UserID, info.OwnerID); err != nil {
			m.log.WarnContext(ctx, "report: block failed", "err", err)
		}
	}
	return rep, nil
}

func (m *Module) createReport(w http.ResponseWriter, r *http.Request) {
	var in struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		Reason     string `json:"reason"`
		Details    string `json:"details"`
		BlockUser  bool   `json:"block_user"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rep, err := m.Create(r.Context(), httpx.ViewerFrom(r), CreateReport{TargetType: in.TargetType, TargetID: in.TargetID,
		Reason: in.Reason, Details: in.Details, BlockUser: in.BlockUser})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, rep)
}

func pageOf[T any](r *http.Request, endpoint string) (types.PageReq, *httpx.TimeKey, error) {
	p, err := httpx.PageParams(r)
	if err != nil {
		return p, nil, err
	}
	if p.Cursor == "" {
		return p, nil, nil
	}
	var k httpx.TimeKey
	if err := httpx.DecodeCursor(endpoint, p.Cursor, &k); err != nil {
		return p, nil, err
	}
	return p, &k, nil
}

func keyArgs(k *httpx.TimeKey) (any, string) {
	if k == nil {
		return nil, ""
	}
	return k.T, k.ID
}

func (m *Module) listMyReports(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	p, after, err := pageOf[Report](r, "listMyReports")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, id := keyArgs(after)
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+reportCols+` FROM reports WHERE reporter_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3)) ORDER BY created_at DESC, id DESC LIMIT $4`,
		httpx.ViewerFrom(r).UserID, t, id, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	var out []Report
	for rows.Next() {
		rep, err := scanReport(rows)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, rep)
	}
	next := ""
	if len(out) > p.Limit {
		out = out[:p.Limit]
		l := out[len(out)-1]
		next = httpx.EncodeCursor("listMyReports", httpx.TimeKey{T: l.CreatedAt, ID: l.ID})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

// AdminReport is the OpenAPI AdminReport.
type AdminReport struct {
	Report
	Reporter           *types.UserSummary `json:"reporter"`
	TargetOwner        *types.UserSummary `json:"target_owner"`
	Evidence           map[string]any     `json:"evidence"`
	Priority           int                `json:"priority"`
	Assignee           *types.UserSummary `json:"assignee"`
	ResolvedBy         *types.UserSummary `json:"resolved_by"`
	ResolutionNote     *string            `json:"resolution_note"`
	Actions            []ActionDTO        `json:"actions"`
	RelatedReportCount int                `json:"related_report_count"`
}

type adminRow struct {
	Report
	reporter, owner, assignee, resolvedBy *string
	evidence                              map[string]any
	priority                              int
	note                                  *string
}

const adminCols = reportCols + `, reporter_id, target_owner_id, assignee_id, resolved_by, evidence, priority, resolution_note`

func scanAdmin(row pgx.Row) (adminRow, error) {
	var a adminRow
	err := row.Scan(&a.ID, &a.TargetType, &a.TargetID, &a.Reason, &a.Details, &a.Status, &a.CreatedAt, &a.UpdatedAt,
		&a.ResolvedAt, &a.reporter, &a.owner, &a.assignee, &a.resolvedBy, &a.evidence, &a.priority, &a.note)
	a.CreatedAt, a.UpdatedAt = a.CreatedAt.UTC(), a.UpdatedAt.UTC()
	return a, err
}

func (m *Module) renderAdmin(ctx context.Context, v types.Viewer, rows []adminRow) ([]AdminReport, error) {
	var uids, rids []string
	for _, a := range rows {
		rids = append(rids, a.ID)
		for _, p := range []*string{a.reporter, a.owner, a.assignee, a.resolvedBy} {
			if p != nil {
				uids = append(uids, *p)
			}
		}
	}
	sums, err := m.users.SummaryDTOs(ctx, uids, v)
	if err != nil {
		return nil, err
	}
	acts, err := m.actionsByReport(ctx, v, rids)
	if err != nil {
		return nil, err
	}
	pick := func(p *string) *types.UserSummary {
		if p == nil {
			return nil
		}
		if s, ok := sums[*p]; ok {
			return &s
		}
		return nil
	}
	out := make([]AdminReport, 0, len(rows))
	for _, a := range rows {
		var related int
		if err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM reports WHERE target_type = $1 AND target_id = $2 AND id <> $3`,
			a.TargetType, a.TargetID, a.ID).Scan(&related); err != nil {
			return nil, err
		}
		ev := a.evidence
		if ev == nil {
			ev = map[string]any{}
		}
		list := acts[a.ID]
		if list == nil {
			list = []ActionDTO{}
		}
		out = append(out, AdminReport{Report: a.Report, Reporter: pick(a.reporter), TargetOwner: pick(a.owner),
			Evidence: ev, Priority: a.priority, Assignee: pick(a.assignee), ResolvedBy: pick(a.resolvedBy),
			ResolutionNote: a.note, Actions: list, RelatedReportCount: related})
	}
	return out, nil
}

func (m *Module) loadAdmin(ctx context.Context, v types.Viewer, id string) (AdminReport, error) {
	a, err := scanAdmin(m.d.DB.Pool.QueryRow(ctx, `SELECT `+adminCols+` FROM reports WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return AdminReport{}, httpx.ErrNotFound()
	}
	if err != nil {
		return AdminReport{}, err
	}
	out, err := m.renderAdmin(ctx, v, []adminRow{a})
	if err != nil {
		return AdminReport{}, err
	}
	return out[0], nil
}

func (m *Module) listReports(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	p, after, err := pageOf[AdminReport](r, "listReports")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	t, id := keyArgs(after)
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+adminCols+` FROM reports
		WHERE ($1 = '' OR status = $1) AND ($2 = '' OR target_type = $2) AND ($3 = '' OR reason = $3)
		  AND ($4 = '' OR assignee_id = $4) AND ($5::timestamptz IS NULL OR (created_at, id) < ($5, $6))
		ORDER BY created_at DESC, id DESC LIMIT $7`,
		q.Get("status"), q.Get("target_type"), q.Get("reason"), q.Get("assignee_id"), t, id, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (adminRow, error) { return scanAdmin(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listReports", httpx.TimeKey{T: l.CreatedAt, ID: l.ID})
	}
	out, err := m.renderAdmin(ctx, httpx.ViewerFrom(r), list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) getReport(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	v := httpx.ViewerFrom(r)
	rep, err := m.loadAdmin(r.Context(), v, httpx.PathParam(r, "reportId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_ = m.d.Audit.Record(r.Context(), nil, audit.Entry{ActorID: v.UserID, ActorKind: staffKind(v), Action: "admin.report_read",
		TargetType: "report", TargetID: rep.ID})
	httpx.JSON(w, http.StatusOK, rep)
}

func (m *Module) updateReport(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	id := httpx.PathParam(r, "reportId")
	var in struct {
		Status     *string                `json:"status"`
		Priority   *int                   `json:"priority"`
		AssigneeID httpx.Optional[string] `json:"assignee_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM reports WHERE id = $1 FOR UPDATE`, id).Scan(&status); err != nil {
			if db.IsNoRows(err) {
				return httpx.ErrNotFound()
			}
			return err
		}
		if status == "actioned" || status == "dismissed" {
			return httpx.ErrConflict("The report is already resolved.")
		}
		changes := map[string]any{}
		if in.Status != nil {
			if _, err := tx.Exec(ctx, `UPDATE reports SET status = $2 WHERE id = $1`, id, *in.Status); err != nil {
				return err
			}
			changes["status"] = map[string]any{"from": status, "to": *in.Status}
		}
		if in.Priority != nil {
			if _, err := tx.Exec(ctx, `UPDATE reports SET priority = $2 WHERE id = $1`, id, *in.Priority); err != nil {
				return err
			}
			changes["priority"] = *in.Priority
		}
		if in.AssigneeID.Set {
			a := in.AssigneeID.Ptr()
			if a != nil {
				roles, err := m.RolesOf(ctx, *a)
				if err != nil {
					return err
				}
				if len(roles) == 0 {
					return httpx.ErrInvalidField("/assignee_id", "role", "The assignee must be a moderator or admin.")
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE reports SET assignee_id = $2 WHERE id = $1`, id, a); err != nil {
				return err
			}
			changes["assignee_id"] = a
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: staffKind(v), Action: "moderation.report_triage",
			TargetType: "report", TargetID: id, Metadata: changes})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rep, err := m.loadAdmin(ctx, v, id)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, rep)
}

func (m *Module) resolveReport(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	id := httpx.PathParam(r, "reportId")
	var in struct {
		Outcome string         `json:"outcome"`
		Note    *string        `json:"note"`
		Actions []ActionCreate `json:"actions"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var post []func()
	var reporter, owner *string
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `SELECT status, reporter_id, target_owner_id FROM reports WHERE id = $1 FOR UPDATE`, id).
			Scan(&status, &reporter, &owner); err != nil {
			if db.IsNoRows(err) {
				return httpx.ErrNotFound()
			}
			return err
		}
		if status == "actioned" || status == "dismissed" {
			return httpx.ErrConflict("The report is already resolved.")
		}
		for i := range in.Actions {
			a := in.Actions[i]
			a.ReportID = &id
			_, after, err := m.apply(ctx, tx, v, a)
			if err != nil {
				if e := httpx.AsError(err); e != nil && e.Code == "validation_failed" {
					return httpx.ErrInvalidField(fmt.Sprintf("/actions/%d", i), "invalid", e.Message)
				}
				return err
			}
			post = append(post, after...)
		}
		if _, err := tx.Exec(ctx, `UPDATE reports SET status = $2, resolved_by = $3, resolved_at = now(), resolution_note = $4
			WHERE id = $1`, id, in.Outcome, v.UserID, in.Note); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: staffKind(v), Action: "moderation.report_resolve",
			TargetType: "report", TargetID: id, Metadata: map[string]any{"outcome": in.Outcome, "actions": len(in.Actions)}}); err != nil {
			return err
		}
		var recipients []string
		for _, p := range []*string{reporter, owner} {
			if p != nil && *p != v.UserID {
				recipients = append(recipients, *p)
			}
		}
		if len(recipients) > 0 {
			if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.notify.fanout", bus.StaffActor(v.UserID, staffKind(v)), map[string]any{
				"source_event_id": ids.New(ids.Event), "kind": "report_update", "category": "system",
				"recipient_ids": recipients, "subject": map[string]any{"type": "report", "id": id},
				"data": map[string]any{"outcome": in.Outcome}}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	for _, f := range post {
		f()
	}
	rep, err := m.loadAdmin(ctx, v, id)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, rep)
}

// ---------------------------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------------------------

// ActionCreate is the OpenAPI ModerationActionCreate.
type ActionCreate struct {
	Action      string     `json:"action"`
	TargetType  string     `json:"target_type"`
	TargetID    string     `json:"target_id"`
	Reason      string     `json:"reason"`
	UserMessage *string    `json:"user_message"`
	ExpiresAt   *time.Time `json:"expires_at"`
	ReportID    *string    `json:"report_id"`
}

// ActionDTO is the OpenAPI ModerationAction.
type ActionDTO struct {
	ID          string             `json:"id"`
	ReportID    *string            `json:"report_id"`
	Moderator   *types.UserSummary `json:"moderator"`
	Action      string             `json:"action"`
	TargetType  string             `json:"target_type"`
	TargetID    string             `json:"target_id"`
	Reason      string             `json:"reason"`
	UserMessage *string            `json:"user_message"`
	ExpiresAt   *time.Time         `json:"expires_at"`
	CreatedAt   time.Time          `json:"created_at"`
	ReversedAt  *time.Time         `json:"reversed_at"`
	moderatorID *string
}

const actionCols = `id, report_id, moderator_id, action, target_type, target_id, reason, user_message, expires_at, created_at, reversed_at`

func scanAction(row pgx.Row) (ActionDTO, error) {
	var a ActionDTO
	err := row.Scan(&a.ID, &a.ReportID, &a.moderatorID, &a.Action, &a.TargetType, &a.TargetID, &a.Reason, &a.UserMessage,
		&a.ExpiresAt, &a.CreatedAt, &a.ReversedAt)
	a.CreatedAt = a.CreatedAt.UTC()
	return a, err
}

func (m *Module) fillModerators(ctx context.Context, v types.Viewer, list []ActionDTO) error {
	var uids []string
	for _, a := range list {
		if a.moderatorID != nil {
			uids = append(uids, *a.moderatorID)
		}
	}
	sums, err := m.users.SummaryDTOs(ctx, uids, v)
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].moderatorID != nil {
			if s, ok := sums[*list[i].moderatorID]; ok {
				list[i].Moderator = &s
			}
		}
	}
	return nil
}

func (m *Module) actionsByReport(ctx context.Context, v types.Viewer, reportIDs []string) (map[string][]ActionDTO, error) {
	out := map[string][]ActionDTO{}
	if len(reportIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+actionCols+` FROM moderation_actions WHERE report_id = ANY($1) ORDER BY created_at`, reportIDs)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ActionDTO, error) { return scanAction(row) })
	if err != nil {
		return nil, err
	}
	if err := m.fillModerators(ctx, v, list); err != nil {
		return nil, err
	}
	for _, a := range list {
		out[*a.ReportID] = append(out[*a.ReportID], a)
	}
	return out, nil
}

var flagOf = map[string]string{"hide_content": "hidden", "remove_content": "removed", "limit_reach": "limited_reach",
	"age_restrict": "age_restricted"}

var userActions = map[string]bool{"suspend_user": true, "unsuspend_user": true, "ban_user": true, "revoke_sessions": true}

// apply records and enforces one action inside tx. Returned closures run after commit (session revocation).
func (m *Module) apply(ctx context.Context, tx pgx.Tx, staff types.Viewer, in ActionCreate) (ActionDTO, []func(), error) {
	if err := validTarget(in.TargetType, in.TargetID); err != nil {
		return ActionDTO{}, nil, err
	}
	if userActions[in.Action] && in.TargetType != "user" {
		return ActionDTO{}, nil, httpx.ErrUnprocessable("not_supported", in.Action+" applies to users only.")
	}
	if in.ExpiresAt != nil && !in.ExpiresAt.After(time.Now()) {
		return ActionDTO{}, nil, httpx.ErrInvalidField("/expires_at", "minimum", "expires_at must be in the future.")
	}
	ownerID := ""
	if in.TargetType == "user" {
		ownerID = in.TargetID
		st, err := m.users.Status(ctx, in.TargetID)
		if err != nil {
			return ActionDTO{}, nil, err
		}
		if st == "" {
			return ActionDTO{}, nil, httpx.ErrNotFound()
		}
		if in.TargetID == staff.UserID && userActions[in.Action] {
			return ActionDTO{}, nil, httpx.ErrUnprocessable("not_supported", "You cannot apply this action to yourself.")
		}
		if userActions[in.Action] && !staff.HasRole(types.RoleAdmin) {
			roles, err := m.RolesOf(ctx, in.TargetID)
			if err != nil {
				return ActionDTO{}, nil, err
			}
			for _, r := range roles {
				if r == types.RoleAdmin {
					return ActionDTO{}, nil, httpx.ErrForbidden("Only admins can act on admin accounts.")
				}
			}
		}
	} else if in.ReportID != nil {
		var o *string
		if err := tx.QueryRow(ctx, `SELECT target_owner_id FROM reports WHERE id = $1`, *in.ReportID).Scan(&o); err == nil && o != nil {
			ownerID = *o
		}
	}
	if in.ReportID != nil {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM reports WHERE id = $1)`, *in.ReportID).Scan(&exists); err != nil {
			return ActionDTO{}, nil, err
		}
		if !exists {
			return ActionDTO{}, nil, httpx.ErrInvalidField("/report_id", "reference", "Unknown report.")
		}
	}
	a, err := scanAction(tx.QueryRow(ctx, `INSERT INTO moderation_actions (id, report_id, moderator_id, action, target_type,
		target_id, reason, user_message, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING `+actionCols,
		ids.New(ids.Moderation), in.ReportID, staff.UserID, in.Action, in.TargetType, in.TargetID, in.Reason, in.UserMessage, in.ExpiresAt))
	if err != nil {
		return ActionDTO{}, nil, err
	}
	var post []func()
	switch in.Action {
	case "hide_content", "remove_content", "limit_reach", "age_restrict":
		if _, err := tx.Exec(ctx, `INSERT INTO content_flags (target_type, target_id, flag, source, action_id, created_by, note, expires_at)
			VALUES ($1, $2, $3, 'moderator', $4, $5, left($6, 500), $7)
			ON CONFLICT (target_type, target_id, flag) DO UPDATE SET source = 'moderator', action_id = EXCLUDED.action_id,
			  created_by = EXCLUDED.created_by, note = EXCLUDED.note, expires_at = EXCLUDED.expires_at, created_at = now()`,
			in.TargetType, in.TargetID, flagOf[in.Action], a.ID, staff.UserID, in.Reason, in.ExpiresAt); err != nil {
			return ActionDTO{}, nil, err
		}
		post = append(post, func() { m.invalidateFlags(context.WithoutCancel(ctx), in.TargetType, in.TargetID) })
	case "restore_content":
		if _, err := tx.Exec(ctx, `DELETE FROM content_flags WHERE target_type = $1 AND target_id = $2 AND flag IN ('removed', 'hidden')`,
			in.TargetType, in.TargetID); err != nil {
			return ActionDTO{}, nil, err
		}
		post = append(post, func() { m.invalidateFlags(context.WithoutCancel(ctx), in.TargetType, in.TargetID) })
	case "suspend_user", "ban_user":
		until := in.ExpiresAt
		if in.Action == "ban_user" {
			until = nil
		}
		if err := m.uw.SetStatus(ctx, tx, in.TargetID, users.StatusSuspended, until, bus.StaffActor(staff.UserID, staffKind(staff))); err != nil {
			return ActionDTO{}, nil, err
		}
		post = append(post, m.revokeLater(ctx, in.TargetID))
	case "unsuspend_user":
		if err := m.uw.SetStatus(ctx, tx, in.TargetID, users.StatusActive, nil, bus.StaffActor(staff.UserID, staffKind(staff))); err != nil {
			return ActionDTO{}, nil, err
		}
	case "revoke_sessions":
		post = append(post, m.revokeLater(ctx, in.TargetID))
	}
	if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: staff.UserID, ActorKind: staffKind(staff),
		Action: "moderation." + in.Action, TargetType: in.TargetType, TargetID: in.TargetID,
		Metadata: map[string]any{"action_id": a.ID, "report_id": in.ReportID}}); err != nil {
		return ActionDTO{}, nil, err
	}
	data := map[string]any{"action_id": a.ID, "action": a.Action, "target_type": a.TargetType, "target_id": a.TargetID}
	if ownerID != "" {
		data["target_owner_id"] = ownerID
	}
	if a.ExpiresAt != nil {
		data["expires_at"] = a.ExpiresAt.UTC()
	}
	evID, err := m.d.Bus.Enqueue(ctx, tx, "webster.moderation.action_applied", bus.StaffActor(staff.UserID, staffKind(staff)), data)
	if err != nil {
		return ActionDTO{}, nil, err
	}
	if ownerID != "" && in.Action != "dismiss" && ownerID != staff.UserID {
		fan := map[string]any{"source_event_id": evID, "kind": "moderation", "category": "system",
			"recipient_ids": []string{ownerID}, "data": map[string]any{"action": in.Action, "user_message": in.UserMessage}}
		if subjectTypes[in.TargetType] {
			fan["subject"] = map[string]any{"type": in.TargetType, "id": in.TargetID}
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.notify.fanout", bus.StaffActor(staff.UserID, staffKind(staff)), fan); err != nil {
			return ActionDTO{}, nil, err
		}
	}
	return a, post, nil
}

// subjectTypes are the target types that are also notification subject types (notifications.subject_type).
var subjectTypes = map[string]bool{"user": true, "site": true, "page": true, "story": true, "comment": true,
	"guestbook_entry": true, "conversation": true, "listing": true, "review": true}

func (m *Module) revokeLater(ctx context.Context, userID string) func() {
	return func() {
		if _, err := m.auth.RevokeAllSessions(context.WithoutCancel(ctx), userID, "admin", ""); err != nil {
			m.log.ErrorContext(ctx, "moderation: revoke sessions failed", "user_id", userID, "err", err)
		}
	}
}

func (m *Module) createAction(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in ActionCreate
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out ActionDTO
	var post []func()
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		out, post, err = m.apply(ctx, tx, v, in)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	for _, f := range post {
		f()
	}
	list := []ActionDTO{out}
	if err := m.fillModerators(ctx, v, list); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, list[0])
}

var errIrreversible = errors.New("irreversible")

// reverse undoes an action inside tx (by = "" for the scheduler).
func (m *Module) reverse(ctx context.Context, tx pgx.Tx, actionID, by, kind, reason string) (ActionDTO, error) {
	a, err := scanAction(tx.QueryRow(ctx, `SELECT `+actionCols+` FROM moderation_actions WHERE id = $1 FOR UPDATE`, actionID))
	if db.IsNoRows(err) {
		return a, httpx.ErrNotFound()
	}
	if err != nil {
		return a, err
	}
	if a.ReversedAt != nil {
		return a, httpx.ErrConflict("The action was already reversed.")
	}
	actor := bus.SystemActor()
	if by != "" {
		actor = bus.StaffActor(by, kind)
	}
	switch a.Action {
	case "hide_content", "remove_content", "limit_reach", "age_restrict":
		if _, err := tx.Exec(ctx, `DELETE FROM content_flags WHERE action_id = $1`, a.ID); err != nil {
			return a, err
		}
		m.invalidateFlags(ctx, a.TargetType, a.TargetID)
	case "suspend_user", "ban_user":
		st, err := m.users.Status(ctx, a.TargetID)
		if err != nil {
			return a, err
		}
		if st == string(users.StatusSuspended) {
			if err := m.uw.SetStatus(ctx, tx, a.TargetID, users.StatusActive, nil, actor); err != nil {
				return a, err
			}
		}
	default:
		return a, errIrreversible
	}
	if err := tx.QueryRow(ctx, `UPDATE moderation_actions SET reversed_at = now(), reversed_by = NULLIF($2, '')
		WHERE id = $1 RETURNING reversed_at`, a.ID, by).Scan(&a.ReversedAt); err != nil {
		return a, err
	}
	akind := kind
	if by == "" {
		akind = "system"
	}
	if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: by, ActorKind: akind, Action: "moderation.action_reverse",
		TargetType: a.TargetType, TargetID: a.TargetID, Metadata: map[string]any{"action_id": a.ID, "action": a.Action,
			"expired": by == ""}}); err != nil {
		return a, err
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.moderation.action_reversed", actor, map[string]any{"action_id": a.ID,
		"action": a.Action, "target_type": a.TargetType, "target_id": a.TargetID})
	_ = reason // the reversal reason is recorded by the caller's audit metadata when needed
	return a, err
}

func (m *Module) reverseAction(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out ActionDTO
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		out, err = m.reverse(ctx, tx, httpx.PathParam(r, "actionId"), v.UserID, staffKind(v), in.Reason)
		if errors.Is(err, errIrreversible) {
			return httpx.ErrConflict("This action cannot be reversed.")
		}
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// Again after commit: a read between the in-transaction delete and the commit may have re-cached the old flags.
	m.invalidateFlags(context.WithoutCancel(ctx), out.TargetType, out.TargetID)
	list := []ActionDTO{out}
	if err := m.fillModerators(ctx, v, list); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, list[0])
}

func (m *Module) listActions(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleModerator) {
		return
	}
	ctx := r.Context()
	p, after, err := pageOf[ActionDTO](r, "listModerationActions")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	t, id := keyArgs(after)
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+actionCols+` FROM moderation_actions
		WHERE ($1 = '' OR target_type = $1) AND ($2 = '' OR target_id = $2)
		  AND ($3::timestamptz IS NULL OR (created_at, id) < ($3, $4))
		ORDER BY created_at DESC, id DESC LIMIT $5`, q.Get("target_type"), q.Get("target_id"), t, id, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ActionDTO, error) { return scanAction(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listModerationActions", httpx.TimeKey{T: l.CreatedAt, ID: l.ID})
	}
	if err := m.fillModerators(ctx, httpx.ViewerFrom(r), list); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(list, next))
}

// expireActions reverts temporary actions whose expires_at passed and drops expired flags (realtime.md §13).
func (m *Module) expireActions(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id FROM moderation_actions WHERE expires_at <= now() AND reversed_at IS NULL
		AND action IN ('hide_content', 'remove_content', 'limit_reach', 'age_restrict', 'suspend_user') ORDER BY expires_at LIMIT 200`)
	if err != nil {
		return err
	}
	due, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range due {
		var a ActionDTO
		err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			var err error
			a, err = m.reverse(ctx, tx, id, "", "system", "expired")
			if httpx.IsCode(err, "conflict") {
				return nil
			}
			return err
		})
		if err != nil {
			return err
		}
		m.invalidateFlags(ctx, a.TargetType, a.TargetID) // after commit (see reverseAction)
	}
	_, err = m.d.DB.Pool.Exec(ctx, `DELETE FROM content_flags WHERE expires_at IS NOT NULL AND expires_at <= now()`)
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// Audit read, roles
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listAuditLogs(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleAdmin) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	f := audit.Filter{ActorID: q.Get("actor_id"), Action: q.Get("action"), TargetType: q.Get("target_type"), TargetID: q.Get("target_id")}
	for k, dst := range map[string]**time.Time{"from": &f.From, "to": &f.To} {
		if s := q.Get(k); s != "" {
			t, err := time.Parse(time.RFC3339Nano, s)
			if err != nil {
				httpx.WriteError(w, r, httpx.ErrInvalidField("query."+k, "format", "Use an RFC 3339 timestamp."))
				return
			}
			*dst = &t
		}
	}
	page, err := m.d.Audit.List(ctx, f, p)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: v.UserID, ActorKind: "admin", Action: "admin.audit_read",
		Metadata: map[string]any{"filter": map[string]any{"actor_id": f.ActorID, "action": f.Action,
			"target_type": f.TargetType, "target_id": f.TargetID}, "count": len(page.Items)}})
	httpx.JSON(w, http.StatusOK, page)
}

func (m *Module) grantRole(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleAdmin) {
		return
	}
	v := httpx.ViewerFrom(r)
	uid := httpx.PathParam(r, "userId")
	st, err := m.users.Status(r.Context(), uid)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if st == "" {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if err := m.GrantRole(r.Context(), v.UserID, uid, httpx.PathParam(r, "role")); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) revokeRole(w http.ResponseWriter, r *http.Request) {
	if !m.requireStaff(w, r, types.RoleAdmin) {
		return
	}
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	uid := httpx.PathParam(r, "userId")
	role := httpx.PathParam(r, "role")
	st, err := m.users.Status(ctx, uid)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if st == "" {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if role == types.RoleAdmin {
			// Serialise last-admin checks.
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('user_roles:admin'))`); err != nil {
				return err
			}
			var n int
			var has bool
			if err := tx.QueryRow(ctx, `SELECT count(*), bool_or(user_id = $1) FROM user_roles WHERE role = 'admin'`, uid).
				Scan(&n, &has); err != nil {
				return err
			}
			if has && n <= 1 {
				return httpx.ErrUnprocessable("not_supported", "The last admin cannot be removed.")
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM user_roles WHERE user_id = $1 AND role = $2`, uid, role); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "admin", Action: "admin.role_revoke",
			TargetType: "user", TargetID: uid, Metadata: map[string]any{"role": role}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+reportCols+` FROM reports WHERE reporter_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Report, error) { return scanReport(row) })
	if err != nil {
		return err
	}
	return w.WriteJSON("reports_filed.json", list)
}
