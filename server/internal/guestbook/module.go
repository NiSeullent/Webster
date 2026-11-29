package guestbook

import (
	"context"
	"log/slog"
	"time"

	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/scheduler"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/share"
	"webster/server/internal/users"
)

// Module implements guestbook.
type Module struct {
	d     *kernel.Deps
	log   *slog.Logger
	users users.Reader
	sites media.SiteResolver
}

var (
	_ Reader                = (*Module)(nil)
	_ Provisioner           = (*Module)(nil)
	_ users.GuestbookLookup = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("guestbook")}
	kernel.Provide[Reader](d.Registry, "guestbook", m)
	kernel.Provide[Provisioner](d.Registry, "guestbook", m)
	kernel.Provide[users.GuestbookLookup](d.Registry, "guestbook", m)
	kernel.Provide[share.SiteGuestbookSource](d.Registry, "guestbook", m) // share.go
	// Replaces the bootstrap provisioner of the same name: the user guestbook is created with the account.
	d.Hooks.SetUserProvisioner("guestbook.user", func(ctx context.Context, tx db.Querier, userID string) error {
		_, err := m.EnsureForUser(ctx, tx, userID)
		return err
	})
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "guestbook", F: m.exportUser})
	return m, nil
}

func (m *Module) Name() string { return "guestbook" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.sites, err = kernel.MustLookup[media.SiteResolver](d.Registry); err != nil {
		return err
	}
	if reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry); ok {
		reg.AddTargetResolver("guestbook_entry", targetFunc(m.resolveEntryTarget))
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("getSiteGuestbook", m.getSiteGuestbook)
	r.Handle("getUserGuestbook", m.getUserGuestbook)
	r.Handle("getGuestbook", m.getGuestbook)
	r.Handle("updateGuestbookSettings", m.updateSettings)
	r.Handle("listGuestbookEntries", m.listEntries)
	r.Handle("signGuestbook", m.sign)
	r.Handle("replyGuestbookEntry", m.reply)
	r.Handle("pinGuestbookEntry", m.pin)
	r.Handle("unpinGuestbookEntry", m.unpin)
	r.Handle("deleteGuestbookEntry", m.deleteEntry)
	r.Handle("approveGuestbookEntry", m.approve)
	r.Handle("rejectGuestbookEntry", m.reject)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "guestbook-provision", Handler: m.onProvision,
		Subjects: []string{"webster.site.published", "webster.site.created", "webster.user.registered"}}}
}

func (m *Module) Jobs() []scheduler.Job {
	return []scheduler.Job{{Name: "guestbook.purge_deleted", Every: 24 * time.Hour, Run: func(ctx context.Context) error {
		// data-model.md §7: soft-deleted entries are hard-deleted after 30 days.
		_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM guestbook_entries WHERE deleted_at < now() - interval '30 days'`)
		return err
	}}}
}

// ---------------------------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------------------------

const gbCols = `id, owner_type, site_id, user_id, owner_id, moderation, who_can_sign, allow_private, prompt, entry_count,
	pending_count, created_at, updated_at`

func scanGB(row interface{ Scan(...any) error }) (Guestbook, error) {
	var g Guestbook
	err := row.Scan(&g.ID, &g.OwnerType, &g.SiteID, &g.UserID, &g.OwnerID, &g.Moderation, &g.WhoCanSign, &g.AllowPrivate,
		&g.Prompt, &g.EntryCount, &g.PendingCount, &g.CreatedAt, &g.UpdatedAt)
	return g, err
}

// Get implements Reader.
func (m *Module) Get(ctx context.Context, id string) (Guestbook, error) {
	g, err := scanGB(m.d.DB.Pool.QueryRow(ctx, `SELECT `+gbCols+` FROM guestbooks WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return g, httpx.ErrNotFound()
	}
	return g, err
}

// EnsureForUser implements Provisioner.
func (m *Module) EnsureForUser(ctx context.Context, tx db.Querier, userID string) (string, error) {
	return m.ensure(ctx, tx, `user_id = $1`, `INSERT INTO guestbooks (id, owner_type, user_id, owner_id)
		VALUES ($2, 'user', $1, $1) ON CONFLICT (user_id) DO NOTHING`, userID)
}

// EnsureForSite implements Provisioner.
func (m *Module) EnsureForSite(ctx context.Context, tx db.Querier, siteID, ownerID string) (string, error) {
	return m.ensure(ctx, tx, `site_id = $1`, `INSERT INTO guestbooks (id, owner_type, site_id, owner_id)
		VALUES ($2, 'site', $1, $3) ON CONFLICT (site_id) DO NOTHING`, siteID, ownerID)
}

// ensure selects the guestbook by key and inserts it when missing (idempotent, race-safe).
func (m *Module) ensure(ctx context.Context, tx db.Querier, where, insert, key string, extra ...any) (string, error) {
	if tx == nil {
		tx = m.d.DB.Pool
	}
	var id string
	err := tx.QueryRow(ctx, `SELECT id FROM guestbooks WHERE `+where, key).Scan(&id)
	if err == nil || !db.IsNoRows(err) {
		return id, err
	}
	args := append([]any{key, ids.New(ids.Guestbook)}, extra...)
	if _, err := tx.Exec(ctx, insert, args...); err != nil {
		return "", err
	}
	err = tx.QueryRow(ctx, `SELECT id FROM guestbooks WHERE `+where, key).Scan(&id)
	return id, err
}

// ForUser implements Reader.
func (m *Module) ForUser(ctx context.Context, userID string) (Guestbook, error) {
	if st, err := m.users.Status(ctx, userID); err != nil {
		return Guestbook{}, err
	} else if st == "" {
		return Guestbook{}, httpx.ErrNotFound()
	}
	id, err := m.EnsureForUser(ctx, nil, userID)
	if err != nil {
		return Guestbook{}, err
	}
	return m.Get(ctx, id)
}

// ForSite implements Reader. A profile-kind site answers with its owner's user guestbook (data-model.md §4.8).
func (m *Module) ForSite(ctx context.Context, siteID string) (Guestbook, error) {
	ref, ok, err := m.sites.SiteRef(ctx, siteID)
	if err != nil {
		return Guestbook{}, err
	}
	if !ok {
		return Guestbook{}, httpx.ErrNotFound()
	}
	if ref.Kind == "profile" {
		return m.ForUser(ctx, ref.OwnerID)
	}
	id, err := m.EnsureForSite(ctx, nil, siteID, ref.OwnerID)
	if err != nil {
		return Guestbook{}, err
	}
	return m.Get(ctx, id)
}

// UserGuestbook implements users.GuestbookLookup.
func (m *Module) UserGuestbook(ctx context.Context, userID string) (policy.GuestbookRef, bool, error) {
	g, err := m.ForUser(ctx, userID)
	if httpx.IsCode(err, "not_found") {
		return policy.GuestbookRef{}, false, nil
	}
	if err != nil {
		return policy.GuestbookRef{}, false, err
	}
	return policy.GuestbookRef{ID: g.ID, OwnerID: g.OwnerID, Moderation: g.Moderation, WhoCanSign: g.WhoCanSign,
		AllowPrivate: g.AllowPrivate}, true, nil
}

// ref builds the policy view of a guestbook (site guestbooks carry the site gates).
func (m *Module) ref(ctx context.Context, g Guestbook) (policy.GuestbookRef, error) {
	r := policy.GuestbookRef{ID: g.ID, OwnerID: g.OwnerID, Moderation: g.Moderation, WhoCanSign: g.WhoCanSign,
		AllowPrivate: g.AllowPrivate}
	if g.SiteID != nil {
		s, ok, err := m.sites.SiteRef(ctx, *g.SiteID)
		if err != nil {
			return r, err
		}
		if !ok {
			return r, httpx.ErrNotFound()
		}
		r.Site = &s
	}
	return r, nil
}

// visible reports whether the guestbook itself is visible to v: the site's view access, or a visible profile.
func (m *Module) visible(ctx context.Context, v types.Viewer, g Guestbook, ref policy.GuestbookRef) (bool, error) {
	if ref.Site != nil {
		d, err := m.d.Policy.CanViewSite(ctx, v, *ref.Site)
		return d.Allowed, err
	}
	acc, err := m.d.Policy.CanViewProfile(ctx, v, g.OwnerID)
	if err != nil {
		return false, err
	}
	if acc == policy.ProfileNone {
		return false, nil
	}
	// A viewer who blocks the owner sees the summary profile, but no content (D-5.2).
	rel, err := m.d.Policy.Relation(ctx, v.UserID, g.OwnerID)
	return err == nil && !rel.Blocked(), err
}

// load returns a guestbook visible to v (404 otherwise).
func (m *Module) load(ctx context.Context, v types.Viewer, id string) (Guestbook, policy.GuestbookRef, error) {
	g, err := m.Get(ctx, id)
	if err != nil {
		return g, policy.GuestbookRef{}, err
	}
	ref, err := m.ref(ctx, g)
	if err != nil {
		return g, ref, err
	}
	ok, err := m.visible(ctx, v, g, ref)
	if err != nil {
		return g, ref, err
	}
	if !ok {
		return g, ref, httpx.ErrNotFound()
	}
	return g, ref, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) onProvision(ctx context.Context, ev bus.Event) error {
	var in struct {
		UserID  string `json:"user_id"`
		SiteID  string `json:"site_id"`
		OwnerID string `json:"owner_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	switch ev.Subject {
	case "webster.user.registered":
		if st, err := m.users.Status(ctx, in.UserID); err != nil {
			return bus.Retry(err, 5*time.Second)
		} else if st == "" {
			return nil
		}
		if _, err := m.EnsureForUser(ctx, nil, in.UserID); err != nil {
			return bus.Retry(err, 5*time.Second)
		}
	default:
		ref, ok, err := m.sites.SiteRef(ctx, in.SiteID)
		if err != nil {
			return bus.Retry(err, 5*time.Second)
		}
		if !ok || ref.Kind == "profile" {
			return nil // profile sites use the user guestbook
		}
		if _, err := m.EnsureForSite(ctx, nil, in.SiteID, ref.OwnerID); err != nil {
			return bus.Retry(err, 5*time.Second)
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Moderation target
// ---------------------------------------------------------------------------------------------------------------

type targetFunc func(ctx context.Context, v types.Viewer, t, id string) (moderation.TargetInfo, error)

func (f targetFunc) ResolveTarget(ctx context.Context, v types.Viewer, t, id string) (moderation.TargetInfo, error) {
	return f(ctx, v, t, id)
}

func (m *Module) resolveEntryTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	e, err := m.entry(ctx, id)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	g, ref, err := m.load(ctx, v, e.GuestbookID)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	ok, err := m.canRead(ctx, v, ref, e)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	if !ok {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	return moderation.TargetInfo{OwnerID: e.AuthorID, Evidence: map[string]any{"entry_id": e.ID, "guestbook_id": g.ID,
		"body": e.Body, "visibility": e.Visibility, "status": e.Status, "created_at": e.CreatedAt.UTC()}}, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	type exp struct {
		ID          string    `json:"id"`
		GuestbookID string    `json:"guestbook_id"`
		AuthorID    string    `json:"author_id"`
		ParentID    *string   `json:"parent_id"`
		Body        string    `json:"body"`
		Visibility  string    `json:"visibility"`
		Status      string    `json:"status"`
		CreatedAt   time.Time `json:"created_at"`
	}
	dump := func(file, q string) error {
		rows, err := m.d.DB.Pool.Query(ctx, q, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		list := []exp{}
		for rows.Next() {
			var e exp
			if err := rows.Scan(&e.ID, &e.GuestbookID, &e.AuthorID, &e.ParentID, &e.Body, &e.Visibility, &e.Status, &e.CreatedAt); err != nil {
				return err
			}
			list = append(list, e)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return w.WriteJSON(file, list)
	}
	if err := dump("written.json", `SELECT id, guestbook_id, author_id, parent_id, body, visibility, status, created_at
		FROM guestbook_entries WHERE author_id = $1 AND deleted_at IS NULL ORDER BY created_at`); err != nil {
		return err
	}
	return dump("received.json", `SELECT e.id, e.guestbook_id, e.author_id, e.parent_id, e.body, e.visibility, e.status,
		e.created_at FROM guestbook_entries e JOIN guestbooks g ON g.id = e.guestbook_id
		WHERE g.owner_id = $1 AND e.deleted_at IS NULL ORDER BY e.created_at`)
}
