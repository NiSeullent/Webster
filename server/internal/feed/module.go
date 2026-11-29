package feed

import (
	"context"
	"log/slog"
	"time"

	"webster/server/internal/compile"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/privacy"
	"webster/server/internal/share"
	"webster/server/internal/sites"
	"webster/server/internal/social"
	"webster/server/internal/users"
)

// Module implements home, feed, signals, stats and the shared listing renderers.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	sites    sites.Reader
	builds   compile.Reader
	users    users.Reader
	media    media.Reader
	graph    social.Graph
	privacy  privacy.Settings
	ring     RingSource     // optional (stories)
	activity ActivitySource // optional (engage)
}

var (
	_ Stats   = (*Module)(nil)
	_ Cards   = (*Module)(nil)
	_ Catalog = (*Module)(nil)
)

// New constructs the module and provides Stats, Cards and Catalog.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("feed")}
	kernel.Provide[Stats](d.Registry, "feed", m)
	kernel.Provide[Cards](d.Registry, "feed", m)
	kernel.Provide[Catalog](d.Registry, "feed", m)
	kernel.Provide[share.SiteCountsSource](d.Registry, "feed", m) // share.go
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "feed", F: m.exportUser})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "feed.cache", F: m.eraseUser})
	return m, nil
}

func (m *Module) Name() string { return "feed" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.builds, err = kernel.MustLookup[compile.Reader](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.graph, err = kernel.MustLookup[social.Graph](d.Registry); err != nil {
		return err
	}
	if m.privacy, err = kernel.MustLookup[privacy.Settings](d.Registry); err != nil {
		return err
	}
	m.ring, _ = kernel.Lookup[RingSource](d.Registry)
	m.activity, _ = kernel.Lookup[ActivitySource](d.Registry)
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getHome", m.getHome)
	r.Handle("getFeed", m.getFeed)
	// The contract's `oneOf [BuildId, const: preview]` is ambiguous for the 3.0 validator (const is not enforced), so
	// the batch is validated here: envelope strictly, each signal individually (invalid ones count as rejected).
	r.Handle("postFeedSignals", m.postFeedSignals, httpx.SkipBodyValidation())
	r.Handle("postFeedFeedback", m.postFeedFeedback)
	r.Handle("getSiteStats", m.getSiteStats)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{
		{Durable: "feed-catalog", Concurrency: 1, Subjects: []string{"webster.site.published", "webster.site.unpublished",
			"webster.site.deleted", "webster.site.restored", "webster.site.visibility_changed", "webster.site.updated",
			"webster.search.index", "webster.moderation.action_applied", "webster.moderation.action_reversed"},
			Handler: m.onSiteEvent},
		{Durable: "feed-aggregator", Stream: "TELEMETRY", Subjects: []string{"webster.feed.>"}, Handler: m.onTelemetry},
		{Durable: "feed-aggregator-events", Subjects: []string{"webster.engage.reacted", "webster.engage.commented",
			"webster.engage.comment_deleted", "webster.engage.bookmarked", "webster.social.followed",
			"webster.share.link_created"}, Handler: m.onEngagement},
		{Durable: "feed-cache", Subjects: []string{"webster.social.blocked", "webster.social.muted",
			"webster.social.unmuted", "webster.social.unblocked"}, Handler: m.onCacheEvent},
	}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{
		{Name: "feed.signals_retention", Every: 24 * time.Hour, Timeout: 10 * time.Minute, Run: m.retention},
		{Name: "feed.trending", Every: 10 * time.Minute, Timeout: 5 * time.Minute, Run: m.recomputeTrending},
	}
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	type interest struct {
		Tag    string  `json:"tag"`
		Weight float64 `json:"weight"`
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT tag, weight FROM user_interests WHERE user_id = $1 ORDER BY weight DESC`, userID)
	if err != nil {
		return err
	}
	ints := []interest{}
	for rows.Next() {
		var x interest
		if err := rows.Scan(&x.Tag, &x.Weight); err != nil {
			rows.Close()
			return err
		}
		ints = append(ints, x)
	}
	rows.Close()
	if err := w.WriteJSON("interests.json", ints); err != nil {
		return err
	}
	type fb struct {
		TargetType string    `json:"target_type"`
		TargetID   string    `json:"target_id"`
		CreatedAt  time.Time `json:"created_at"`
	}
	rows, err = m.d.DB.Pool.Query(ctx, `SELECT target_type, target_id, created_at FROM feed_feedback WHERE user_id = $1
		ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	fbs := []fb{}
	for rows.Next() {
		var x fb
		if err := rows.Scan(&x.TargetType, &x.TargetID, &x.CreatedAt); err != nil {
			rows.Close()
			return err
		}
		fbs = append(fbs, x)
	}
	rows.Close()
	if err := w.WriteJSON("feedback.json", fbs); err != nil {
		return err
	}
	var n int
	if err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM feed_signals WHERE user_id = $1`, userID).Scan(&n); err != nil {
		return err
	}
	return w.WriteJSON("signals_summary.json", map[string]any{"signal_count": n,
		"note": "Viewport signals (ids and numbers only) are kept for 90 days and deleted with the account."})
}

// eraseUser drops the user's Valkey feed snapshots and seen-set (rows go with the FK cascade).
func (m *Module) eraseUser(ctx context.Context, userID string) error {
	if m.d.Cache == nil {
		return nil
	}
	_, _ = m.d.Cache.DeletePattern(ctx, "feed:*:u:"+userID+"*")
	return nil
}
