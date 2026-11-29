package privacy

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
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
	"webster/server/internal/platform/storage"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

// Module implements privacy.
type Module struct {
	d     *kernel.Deps
	log   *slog.Logger
	auth  auth.Authenticator
	users users.Writer
	media media.Writer
}

var (
	_ Settings             = (*Module)(nil)
	_ policy.PrivacySource = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("privacy")}
	kernel.Provide[Settings](d.Registry, "privacy", m)
	kernel.Provide[policy.PrivacySource](d.Registry, "privacy", m)
	d.Hooks.SetUserProvisioner("privacy.settings", func(ctx context.Context, tx db.Querier, userID string) error {
		_, err := tx.Exec(ctx, `INSERT INTO privacy_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, userID)
		return err
	})
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "privacy", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "privacy" }

func (m *Module) Wire(d *kernel.Deps) error {
	var err error
	if m.auth, err = kernel.MustLookup[auth.Authenticator](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Writer](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Writer](d.Registry); err != nil {
		return err
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getPrivacySettings", m.getSettings)
	r.Handle("updatePrivacySettings", m.updateSettings)
	r.Handle("requestDataExport", m.requestExport, httpx.WithoutIdempotency(), httpx.AllowPendingDeletion())
	r.Handle("listDataExports", m.listExports)
	r.Handle("getDataExport", m.getExport)
	r.Handle("downloadDataExport", m.downloadExport)
	r.Handle("requestAccountDeletion", m.requestDeletion, httpx.AllowSuspended(), httpx.AllowPendingDeletion(), httpx.WithoutIdempotency())
	r.Handle("getAccountDeletion", m.getDeletion)
	r.Handle("cancelAccountDeletion", m.cancelDeletion, httpx.AllowSuspended(), httpx.AllowPendingDeletion())
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{
		{Durable: "privacy-export", Subjects: []string{"webster.privacy.export"}, AckWait: 300 * time.Second,
			Handler: m.runExport, Concurrency: 2},
		{Durable: "privacy-delete", Subjects: []string{"webster.privacy.delete"}, AckWait: 300 * time.Second,
			MaxDeliver: 10, Handler: m.runDeletion, Concurrency: 2},
	}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{
		{Name: "privacy.deletion_due", Every: time.Minute, Run: m.publishDueDeletions},
		{Name: "privacy.export_expiry", Every: time.Hour, Run: m.expireExports},
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------------------------

const settingsCols = `profile_visibility, followers_list_visibility, who_can_dm, who_can_comment, who_can_friend_request,
	who_can_sign_guestbook, show_presence, show_read_receipts, show_story_views, searchable, discoverable_by_email,
	personalized_feed`

func scanSettings(row pgx.Row) (PrivacySettings, error) {
	var p PrivacySettings
	err := row.Scan(&p.ProfileVisibility, &p.FollowersListVisibility, &p.WhoCanDM, &p.WhoCanComment, &p.WhoCanFriendRequest,
		&p.WhoCanSignGuestbook, &p.ShowPresence, &p.ShowReadReceipts, &p.ShowStoryViews, &p.Searchable,
		&p.DiscoverableByEmail, &p.PersonalizedFeed)
	return p, err
}

// Get implements Settings and policy.PrivacySource. A user without a row gets the column defaults.
func (m *Module) Get(ctx context.Context, userID string) (PrivacySettings, error) {
	p, err := scanSettings(m.d.DB.Pool.QueryRow(ctx, `SELECT `+settingsCols+` FROM privacy_settings WHERE user_id = $1`, userID))
	if db.IsNoRows(err) {
		return policy.DefaultPrivacy(), nil
	}
	return p, err
}

// GetMany implements Settings.
func (m *Module) GetMany(ctx context.Context, idList []string) (map[string]PrivacySettings, error) {
	out := map[string]PrivacySettings{}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id, `+settingsCols+` FROM privacy_settings WHERE user_id = ANY($1)`, idList)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var p PrivacySettings
		if err := rows.Scan(&id, &p.ProfileVisibility, &p.FollowersListVisibility, &p.WhoCanDM, &p.WhoCanComment,
			&p.WhoCanFriendRequest, &p.WhoCanSignGuestbook, &p.ShowPresence, &p.ShowReadReceipts, &p.ShowStoryViews,
			&p.Searchable, &p.DiscoverableByEmail, &p.PersonalizedFeed); err != nil {
			return nil, err
		}
		out[id] = p
	}
	for _, id := range idList {
		if _, ok := out[id]; !ok {
			out[id] = policy.DefaultPrivacy()
		}
	}
	return out, rows.Err()
}

func (m *Module) getSettings(w http.ResponseWriter, r *http.Request) {
	p, err := m.Get(r.Context(), httpx.ViewerFrom(r).UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

func (m *Module) updateSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in map[string]any
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	// The router validated names, types and enums against PrivacySettingsUpdate; columns equal the JSON names.
	allowed := map[string]bool{}
	for _, c := range strings.Split(settingsCols, ",") {
		allowed[strings.TrimSpace(c)] = true
	}
	var sets []string
	args := []any{v.UserID}
	var changed []string
	for k, val := range in {
		if !allowed[k] {
			httpx.WriteError(w, r, httpx.ErrInvalidJSON("Unknown field "+k+"."))
			return
		}
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", k, len(args)))
		changed = append(changed, k)
	}
	if len(sets) == 0 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/", "minProperties", "Provide at least one setting."))
		return
	}
	var out PrivacySettings
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO privacy_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, v.UserID); err != nil {
			return err
		}
		var err error
		out, err = scanSettings(tx.QueryRow(ctx, `UPDATE privacy_settings SET `+strings.Join(sets, ", ")+
			` WHERE user_id = $1 RETURNING `+settingsCols, args...))
		if err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "privacy.settings_update",
			TargetType: "user", TargetID: v.UserID, Metadata: map[string]any{"changed": changed}}); err != nil {
			return err
		}
		fields := make([]string, 0, len(changed))
		for _, c := range changed {
			fields = append(fields, "privacy."+c)
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.user.updated", bus.UserActor(v.UserID),
			map[string]any{"user_id": v.UserID, "fields": fields})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// ---------------------------------------------------------------------------------------------------------------
// Data export
// ---------------------------------------------------------------------------------------------------------------

type exportJSON struct {
	ID          string     `json:"id"`
	Status      string     `json:"status"`
	Format      string     `json:"format"`
	Bytes       *int64     `json:"bytes"`
	SHA256      *string    `json:"sha256"`
	RequestedAt time.Time  `json:"requested_at"`
	CompletedAt *time.Time `json:"completed_at"`
	ExpiresAt   *time.Time `json:"expires_at"`
	Error       *string    `json:"error"`
}

const exportCols = `id, status, format, bytes, sha256, requested_at, completed_at, expires_at, error`

func scanExport(row pgx.Row) (exportJSON, error) {
	var e exportJSON
	err := row.Scan(&e.ID, &e.Status, &e.Format, &e.Bytes, &e.SHA256, &e.RequestedAt, &e.CompletedAt, &e.ExpiresAt, &e.Error)
	e.RequestedAt = e.RequestedAt.UTC()
	return e, err
}

func (m *Module) requestExport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var out exportJSON
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		id := ids.New(ids.Export)
		var err error
		out, err = scanExport(tx.QueryRow(ctx, `INSERT INTO data_export_requests (id, user_id) VALUES ($1, $2)
			RETURNING `+exportCols, id, v.UserID))
		if db.IsUnique(err, "data_export_requests_active") {
			return httpx.ErrConflict("An export is already being prepared.")
		}
		if err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "privacy.export_request",
			TargetType: "data_export", TargetID: id}); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.privacy.export", bus.UserActor(v.UserID),
			map[string]any{"export_id": id, "user_id": v.UserID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, out)
}

func (m *Module) listExports(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var after httpx.TimeKey
	if p.Cursor != "" {
		if err := httpx.DecodeCursor("listDataExports", p.Cursor, &after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var t *time.Time
	if !after.T.IsZero() {
		t = &after.T
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+exportCols+` FROM data_export_requests WHERE user_id = $1
		AND ($2::timestamptz IS NULL OR (requested_at, id) < ($2, $3))
		ORDER BY requested_at DESC, id DESC LIMIT $4`, v.UserID, t, after.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	defer rows.Close()
	var out []exportJSON
	for rows.Next() {
		e, err := scanExport(rows)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		next = httpx.EncodeCursor("listDataExports", httpx.TimeKey{T: last.RequestedAt, ID: last.ID})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) ownExport(r *http.Request) (exportJSON, string, error) {
	var key *string
	var e exportJSON
	err := m.d.DB.Pool.QueryRow(r.Context(), `SELECT `+exportCols+`, object_key FROM data_export_requests
		WHERE id = $1 AND user_id = $2`, httpx.PathParam(r, "exportId"), httpx.ViewerFrom(r).UserID).
		Scan(&e.ID, &e.Status, &e.Format, &e.Bytes, &e.SHA256, &e.RequestedAt, &e.CompletedAt, &e.ExpiresAt, &e.Error, &key)
	if db.IsNoRows(err) {
		return e, "", httpx.ErrNotFound()
	}
	e.RequestedAt = e.RequestedAt.UTC()
	k := ""
	if key != nil {
		k = *key
	}
	return e, k, err
}

func (m *Module) getExport(w http.ResponseWriter, r *http.Request) {
	e, _, err := m.ownExport(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, e)
}

func (m *Module) downloadExport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	e, key, err := m.ownExport(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if e.Status != "ready" || key == "" || (e.ExpiresAt != nil && time.Now().After(*e.ExpiresAt)) {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "The export is not ready for download."))
		return
	}
	u, err := m.d.Storage.SignedGetURL(ctx, key, media.SignedTTL, storage.SignOpts{ContentType: "application/zip",
		ContentDisposition: `attachment; filename="webster-export-` + e.ID + `.zip"`})
	if err != nil {
		httpx.WriteError(w, r, httpx.ErrUnavailable("").WithCause(err))
		return
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE data_export_requests SET download_count = download_count + 1 WHERE id = $1`, e.ID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: v.UserID, Action: "privacy.export_download", TargetType: "data_export", TargetID: e.ID})
	if r.URL.Query().Get("redirect") == "false" {
		httpx.JSON(w, http.StatusOK, map[string]any{"url": u, "expires_at": time.Now().Add(media.SignedTTL).UTC()})
		return
	}
	httpx.Redirect(w, u)
}

func (m *Module) expireExports(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, object_key FROM data_export_requests
		WHERE status = 'ready' AND expires_at < now() LIMIT 200`)
	if err != nil {
		return err
	}
	type item struct{ id, key string }
	var items []item
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.key); err != nil {
			rows.Close()
			return err
		}
		items = append(items, it)
	}
	rows.Close()
	for _, it := range items {
		if err := m.d.Storage.Delete(ctx, it.key); err != nil {
			return err
		}
		// object_key stays set: the CHECK on ready rows no longer applies once expired.
		if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE data_export_requests SET status = 'expired' WHERE id = $1`, it.id); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Account deletion
// ---------------------------------------------------------------------------------------------------------------

type deletionJSON struct {
	ID           string     `json:"id"`
	Status       string     `json:"status"`
	RequestedAt  time.Time  `json:"requested_at"`
	ScheduledFor time.Time  `json:"scheduled_for"`
	CancelledAt  *time.Time `json:"cancelled_at"`
	CompletedAt  *time.Time `json:"completed_at"`
}

const deletionCols = `id, status, requested_at, scheduled_for, cancelled_at, completed_at`

func scanDeletion(row pgx.Row) (deletionJSON, error) {
	var d deletionJSON
	err := row.Scan(&d.ID, &d.Status, &d.RequestedAt, &d.ScheduledFor, &d.CancelledAt, &d.CompletedAt)
	d.RequestedAt, d.ScheduledFor = d.RequestedAt.UTC(), d.ScheduledFor.UTC()
	return d, err
}

func (m *Module) requestDeletion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Password string  `json:"password"`
		Confirm  *bool   `json:"confirm"`
		Reason   *string `json:"reason"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Confirm == nil || !*in.Confirm {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("confirmation_required", "Set confirm to true to delete your account."))
		return
	}
	if err := m.auth.VerifyPassword(ctx, v.UserID, in.Password); err != nil {
		if httpx.IsCode(err, "invalid_credentials") {
			_ = m.d.Audit.Record(ctx, nil, audit.Entry{ActorID: v.UserID, Action: "privacy.deletion_request",
				Outcome: audit.Denied, TargetType: "user", TargetID: v.UserID})
		}
		httpx.WriteError(w, r, err)
		return
	}
	var out deletionJSON
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		id := ids.New(ids.Deletion)
		var err error
		out, err = scanDeletion(tx.QueryRow(ctx, `INSERT INTO deletion_requests (id, user_id, reason, scheduled_for)
			VALUES ($1, $2, $3, now() + $4::interval) RETURNING `+deletionCols, id, v.UserID, in.Reason,
			fmt.Sprintf("%d seconds", int(m.d.Config.DeletionGrace.Seconds()))))
		if db.IsUnique(err, "deletion_requests_active") {
			return httpx.ErrConflict("Account deletion is already scheduled.")
		}
		if err != nil {
			return err
		}
		if err := m.users.SetStatus(ctx, tx, v.UserID, users.StatusPendingDeletion, nil, bus.UserActor(v.UserID)); err != nil {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "privacy.deletion_request",
			TargetType: "user", TargetID: v.UserID, Metadata: map[string]any{"deletion_request_id": id}}); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.user.deletion_requested", bus.UserActor(v.UserID),
			map[string]any{"user_id": v.UserID, "deletion_request_id": id, "scheduled_for": out.ScheduledFor})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if _, err := m.auth.RevokeAllSessions(ctx, v.UserID, "account_deleted", v.SessionID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, out)
}

func (m *Module) activeDeletion(ctx context.Context, q db.Querier, userID string, lock bool) (deletionJSON, error) {
	sql := `SELECT ` + deletionCols + ` FROM deletion_requests WHERE user_id = $1 AND status IN ('pending', 'processing')`
	if lock {
		sql += ` FOR UPDATE`
	}
	d, err := scanDeletion(q.QueryRow(ctx, sql, userID))
	if db.IsNoRows(err) {
		return d, httpx.ErrNotFound()
	}
	return d, err
}

func (m *Module) getDeletion(w http.ResponseWriter, r *http.Request) {
	d, err := m.activeDeletion(r.Context(), m.d.DB.Pool, httpx.ViewerFrom(r).UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, d)
}

func (m *Module) cancelDeletion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var out deletionJSON
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		d, err := m.activeDeletion(ctx, tx, v.UserID, true)
		if err != nil {
			return err
		}
		if d.Status != "pending" {
			return httpx.ErrConflict("Deletion is already in progress and can no longer be cancelled.")
		}
		out, err = scanDeletion(tx.QueryRow(ctx, `UPDATE deletion_requests SET status = 'cancelled', cancelled_at = now()
			WHERE id = $1 RETURNING `+deletionCols, d.ID))
		if err != nil {
			return err
		}
		if err := m.users.SetStatus(ctx, tx, v.UserID, users.StatusActive, nil, bus.UserActor(v.UserID)); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: "privacy.deletion_cancel",
			TargetType: "user", TargetID: v.UserID, Metadata: map[string]any{"deletion_request_id": d.ID}})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out)
}

// publishDueDeletions publishes webster.privacy.delete for due requests with deterministic event ids
// (realtime.md §13), so racing schedulers cannot double-publish.
func (m *Module) publishDueDeletions(ctx context.Context) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, user_id, scheduled_for FROM deletion_requests
		WHERE status = 'pending' AND scheduled_for <= now() ORDER BY scheduled_for LIMIT 100`)
	if err != nil {
		return err
	}
	type due struct {
		id, user string
		at       time.Time
	}
	var list []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.id, &d.user, &d.at); err != nil {
			rows.Close()
			return err
		}
		list = append(list, d)
	}
	rows.Close()
	for _, d := range list {
		evt := ids.Deterministic(ids.Event, d.at, "privacy.delete:"+d.id)
		if _, err := m.d.Bus.EnqueueWithID(ctx, nil, evt, "webster.privacy.delete", bus.SystemActor(),
			map[string]any{"deletion_request_id": d.id, "user_id": d.user}); err != nil {
			return err
		}
	}
	return nil
}

// runDeletion executes the erasure cascade of data-model.md §8. Every step is idempotent and recorded in
// deletion_requests.progress, so a crashed run resumes where it stopped.
func (m *Module) runDeletion(ctx context.Context, ev bus.Event) error {
	var in struct {
		DeletionRequestID string `json:"deletion_request_id"`
		UserID            string `json:"user_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	return m.EraseNow(ctx, in.DeletionRequestID)
}

// EraseNow runs (or resumes) the cascade for a due deletion request. Exposed for ops tooling and tests.
func (m *Module) EraseNow(ctx context.Context, requestID string) error {
	var userID, status string
	var progress map[string]any
	var scheduled time.Time
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT user_id, status, progress, scheduled_for FROM deletion_requests WHERE id = $1`,
		requestID).Scan(&userID, &status, &progress, &scheduled)
	if db.IsNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	switch status {
	case "completed", "cancelled":
		return nil
	case "pending":
		if time.Now().Before(scheduled) {
			return nil
		}
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE deletion_requests SET status = 'processing', started_at = COALESCE(started_at, now())
		WHERE id = $1 AND status IN ('pending', 'processing', 'failed')`, requestID); err != nil {
		return err
	}
	if progress == nil {
		progress = map[string]any{}
	}
	step := func(name string, fn func() error) error {
		if _, done := progress[name]; done {
			return nil
		}
		bus.InProgress(ctx)
		if err := fn(); err != nil {
			return fmt.Errorf("privacy: deletion %s step %s: %w", requestID, name, err)
		}
		_, err := m.d.DB.Pool.Exec(ctx, `UPDATE deletion_requests SET progress = progress || jsonb_build_object($2::text, now())
			WHERE id = $1`, requestID, name)
		progress[name] = true
		return err
	}
	if err := step(StepRevokeSessions, func() error {
		_, err := m.auth.RevokeAllSessions(ctx, userID, "account_deleted", "")
		return err
	}); err != nil {
		return err
	}
	if err := step(StepEraseExternal, func() error { return m.eraseExternal(ctx, userID) }); err != nil {
		return err
	}
	for _, e := range m.d.Hooks.Erasers() {
		e := e
		if err := step("eraser:"+e.Name(), func() error { return e.EraseUser(ctx, userID) }); err != nil {
			return err
		}
	}
	if err := step(StepDeleteUser, func() error { return m.users.HardDelete(ctx, userID) }); err != nil {
		return err
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE deletion_requests SET status = 'completed', completed_at = now(),
			progress = progress || jsonb_build_object('complete', now()) WHERE id = $1 AND status <> 'completed'`, requestID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{Action: "privacy.account_deleted", TargetType: "user",
			TargetID: userID, Metadata: map[string]any{"deletion_request_id": requestID}}); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.user.deleted", bus.SystemActor(), map[string]any{"user_id": userID})
		return err
	})
}

// eraseExternal deletes the user's objects (assets, exports), search documents and Valkey keys (step 4).
func (m *Module) eraseExternal(ctx context.Context, userID string) error {
	if err := m.media.DeleteAllOwnedBy(ctx, userID); err != nil {
		return err
	}
	if _, err := m.d.Storage.DeletePrefix(ctx, "exports/"+userID+"/"); err != nil {
		return err
	}
	if _, err := m.d.Bus.Enqueue(ctx, nil, "webster.search.index", bus.SystemActor(),
		map[string]any{"op": "delete", "doc_type": "user", "doc_id": userID}); err != nil {
		return err
	}
	if m.d.Cache != nil {
		if _, err := m.d.Cache.DeletePattern(ctx, "rl:*:"+userID); err != nil {
			m.log.WarnContext(ctx, "privacy: valkey cleanup failed", "err", err)
		}
	}
	return nil
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	p, err := m.Get(ctx, userID)
	if err != nil {
		return err
	}
	if err := w.WriteJSON("settings.json", p); err != nil {
		return err
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+deletionCols+` FROM deletion_requests WHERE user_id = $1 ORDER BY requested_at`, userID)
	if err != nil {
		return err
	}
	var dels []deletionJSON
	for rows.Next() {
		d, err := scanDeletion(rows)
		if err != nil {
			rows.Close()
			return err
		}
		dels = append(dels, d)
	}
	rows.Close()
	return w.WriteJSON("deletion_requests.json", dels)
}
