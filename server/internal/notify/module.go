package notify

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	"webster/server/internal/adapters/mail"
	"webster/server/internal/adapters/push"
	"webster/server/internal/dm"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/social"
	"webster/server/internal/users"
)

// Module implements notify.
type Module struct {
	d         *kernel.Deps
	log       *slog.Logger
	users     users.Reader
	sites     media.SiteResolver
	followers FollowerSource
	convs     ConversationCounter // optional (dm)
	dm        dm.Reader           // optional
	shares    dm.ShareTargets     // optional
	siteCards SiteCardSource      // optional (engage): Activity.site
	devices   push.DeviceDisabler // optional (users): unregistered push tokens
	mail      mail.Sender         // WEBSTER_MAIL_* (noop by default)
}

var (
	_ Publisher = (*Module)(nil)
	_ Reader    = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("notify")}
	var err error
	if m.mail, err = mail.New(mail.FromEnv(), m.log.With("component", "mail")); err != nil {
		return nil, err
	}
	kernel.Provide[Publisher](d.Registry, "notify", m)
	kernel.Provide[Reader](d.Registry, "notify", m)
	// Replaces the bootstrap provisioner of the same name (data-model.md §4.1).
	d.Hooks.SetUserProvisioner("notify.settings", func(ctx context.Context, tx db.Querier, userID string) error {
		_, err := tx.Exec(ctx, `INSERT INTO notification_settings (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, userID)
		return err
	})
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "notifications", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "notify" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.sites, err = kernel.MustLookup[media.SiteResolver](d.Registry); err != nil {
		return err
	}
	// social.Graph satisfies FollowerSource (social owns follows and friendships).
	if m.followers, err = kernel.MustLookup[social.Graph](d.Registry); err != nil {
		return err
	}
	m.dm, _ = kernel.Lookup[dm.Reader](d.Registry)
	m.shares, _ = kernel.Lookup[dm.ShareTargets](d.Registry)
	m.convs, _ = kernel.Lookup[ConversationCounter](d.Registry)
	m.siteCards, _ = kernel.Lookup[SiteCardSource](d.Registry)
	m.devices, _ = kernel.Lookup[push.DeviceDisabler](d.Registry)
	if m.convs == nil && m.dm != nil {
		m.convs = m.dm
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("listNotifications", m.listNotifications)
	r.Handle("getUnreadNotificationCount", m.unreadCount)
	r.Handle("markNotificationRead", m.markRead)
	r.Handle("markAllNotificationsRead", m.markAllRead)
	r.Handle("getNotificationSettings", m.getSettings)
	r.Handle("updateNotificationSettings", m.updateSettings)
	r.Handle("listMyActivity", m.listActivity)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{
		{Durable: "notify-fanout", Subjects: []string{"webster.notify.fanout"}, Handler: m.onFanout},
		{Durable: "notify-sources", Subjects: sourceSubjects, Handler: m.onSource},
		{Durable: "notify-activity", Subjects: activitySubjects, Handler: m.onActivity},
		{Durable: "notify-dm-push", Subjects: []string{"webster.dm.message_created"}, Handler: m.onDMPush},
	}
}

func (m *Module) Jobs() []scheduler.Job {
	exec := func(sql string) func(ctx context.Context) error {
		return func(ctx context.Context) error {
			_, err := m.d.DB.Pool.Exec(ctx, sql)
			return err
		}
	}
	return []scheduler.Job{
		{Name: "notify.deferred_push", Every: time.Minute, Run: m.deferredPush},
		{Name: "notify.retention", Every: 24 * time.Hour, Run: func(ctx context.Context) error {
			// data-model.md §7: notifications 90 days, activities 365 days.
			if err := exec(`DELETE FROM notifications WHERE created_at < now() - interval '90 days'`)(ctx); err != nil {
				return err
			}
			return exec(`DELETE FROM activities WHERE created_at < now() - interval '365 days'`)(ctx)
		}},
	}
}

// Fanout implements Publisher.
func (m *Module) Fanout(ctx context.Context, tx db.Querier, j FanoutJob) error {
	if j.Data == nil {
		j.Data = map[string]any{}
	}
	_, err := m.d.Bus.Enqueue(ctx, tx, "webster.notify.fanout", actorOf(j.ActorID), j)
	return err
}

func actorOf(id *string) bus.Actor {
	if id == nil {
		return bus.SystemActor()
	}
	return bus.UserActor(*id)
}

// ---------------------------------------------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------------------------------------------

const ntfCols = `id, kind, category, actor_id, actor_count, subject_type, subject_id, site_id, data, created_at, updated_at,
	seen_at, read_at`

type ntfRow struct {
	NotificationDTO
	ActorID     *string
	SubjectType *string
	SubjectID   *string
}

func scanNtf(row interface{ Scan(...any) error }) (ntfRow, error) {
	var n ntfRow
	var data []byte
	err := row.Scan(&n.ID, &n.Kind, &n.Category, &n.ActorID, &n.ActorCount, &n.SubjectType, &n.SubjectID, &n.SiteID, &data,
		&n.CreatedAt, &n.UpdatedAt, &n.SeenAt, &n.ReadAt)
	if err != nil {
		return n, err
	}
	n.Data = map[string]any{}
	_ = json.Unmarshal(data, &n.Data)
	if n.SubjectType != nil && n.SubjectID != nil {
		n.Subject = &Subject{Type: *n.SubjectType, ID: *n.SubjectID}
	}
	n.CreatedAt, n.UpdatedAt = n.CreatedAt.UTC(), n.UpdatedAt.UTC()
	n.SeenAt, n.ReadAt = utcPtr(n.SeenAt), utcPtr(n.ReadAt)
	return n, nil
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// render fills actors and drops notifications whose actor is now blocked in either direction (D-5.2), and those
// about a site the recipient may no longer view (made private, removed by moderation, deleted, owner suspended):
// their data carries the site title (ADR-0821 §4).
func (m *Module) render(ctx context.Context, viewer string, rows []ntfRow) ([]NotificationDTO, error) {
	v := types.Viewer{UserID: viewer}
	gone, err := m.invisibleSites(ctx, v, rows)
	if err != nil {
		return nil, err
	}
	var actors []string
	for _, r := range rows {
		if r.ActorID != nil {
			actors = append(actors, *r.ActorID)
		}
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, actors, "profile")
	if err != nil {
		return nil, err
	}
	sums, err := m.users.SummaryDTOs(ctx, actors, v)
	if err != nil {
		return nil, err
	}
	out := make([]NotificationDTO, 0, len(rows))
	for _, r := range rows {
		if r.SiteID != nil && gone[*r.SiteID] {
			continue
		}
		if r.ActorID != nil {
			if !vis[*r.ActorID] {
				continue
			}
			if s, ok := sums[*r.ActorID]; ok {
				r.Actor = &s
			}
		}
		out = append(out, r.NotificationDTO)
	}
	return out, nil
}

// invisibleSites returns the site ids of rows the viewer can no longer view (policy.CanViewSite).
func (m *Module) invisibleSites(ctx context.Context, v types.Viewer, rows []ntfRow) (map[string]bool, error) {
	out := map[string]bool{}
	if m.sites == nil {
		return out, nil
	}
	seen := map[string]bool{}
	for _, r := range rows {
		if r.SiteID == nil || seen[*r.SiteID] {
			continue
		}
		seen[*r.SiteID] = true
		ref, ok, err := m.sites.SiteRef(ctx, *r.SiteID)
		if err != nil {
			return nil, err
		}
		if !ok {
			out[*r.SiteID] = true
			continue
		}
		d, err := m.d.Policy.CanViewSite(ctx, v, ref)
		if err != nil {
			return nil, err
		}
		if !d.Allowed {
			out[*r.SiteID] = true
		}
	}
	return out, nil
}

// NotificationForViewer implements Reader.
func (m *Module) NotificationForViewer(ctx context.Context, id, viewer string) (NotificationDTO, error) {
	n, err := scanNtf(m.d.DB.Pool.QueryRow(ctx, `SELECT `+ntfCols+` FROM notifications WHERE id = $1 AND recipient_id = $2`,
		id, viewer))
	if db.IsNoRows(err) {
		return NotificationDTO{}, httpx.ErrNotFound()
	}
	if err != nil {
		return NotificationDTO{}, err
	}
	out, err := m.render(ctx, viewer, []ntfRow{n})
	if err != nil {
		return NotificationDTO{}, err
	}
	if len(out) == 0 {
		return NotificationDTO{}, httpx.ErrNotFound()
	}
	return out[0], nil
}

// UnreadCount implements Reader.
func (m *Module) UnreadCount(ctx context.Context, userID string) (int, error) {
	var n int
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE recipient_id = $1 AND read_at IS NULL`,
		userID).Scan(&n)
	return n, err
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+ntfCols+` FROM notifications WHERE recipient_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	var list []NotificationDTO
	for rows.Next() {
		n, err := scanNtf(rows)
		if err != nil {
			rows.Close()
			return err
		}
		list = append(list, n.NotificationDTO)
	}
	rows.Close()
	if err := w.WriteJSON("notifications.json", list); err != nil {
		return err
	}
	acts, err := m.activities(ctx, userID, "", 0, 100000)
	if err != nil {
		return err
	}
	return w.WriteJSON("activity.json", acts)
}
