package engage

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/feed"
	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/notify"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/share"
	"webster/server/internal/sites"
	"webster/server/internal/stories"
	"webster/server/internal/users"
)

// Limits of data-model.md §4.5.
const (
	MaxCommentBody     = 2000
	MaxMentions        = 10
	MaxPinned          = 3
	MaxCollectionItems = 1000
)

// Module implements the engage routes and interfaces.
type Module struct {
	d   *kernel.Deps
	log *slog.Logger

	sites   sites.Reader
	stories stories.Reader
	users   users.Reader
	media   media.Reader
	cards   feed.Cards
}

var (
	_ Reader                 = (*Module)(nil)
	_ Moderation             = (*Module)(nil)
	_ feed.ActivitySource    = (*Module)(nil)
	_ stories.ReactionSource = (*Module)(nil)
)

// New constructs the module. It replaces the bootstrap eraser "engage.comments" (same name).
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("engage")}
	kernel.Provide[Reader](d.Registry, "engage", m)
	kernel.Provide[Moderation](d.Registry, "engage", m)
	kernel.Provide[feed.ActivitySource](d.Registry, "engage", m)
	kernel.Provide[stories.ReactionSource](d.Registry, "engage", m)
	kernel.Provide[share.ViewerEngagementSource](d.Registry, "engage", m) // share.go
	kernel.Provide[notify.SiteCardSource](d.Registry, "engage", m)        // library.go (Activity.site)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "engage", F: m.exportUser})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "engage.comments", F: m.eraseComments})
	return m, nil
}

func (m *Module) Name() string { return "engage" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.sites, err = kernel.MustLookup[sites.Reader](d.Registry); err != nil {
		return err
	}
	if m.stories, err = kernel.MustLookup[stories.Reader](d.Registry); err != nil {
		return err
	}
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.cards, err = kernel.MustLookup[feed.Cards](d.Registry); err != nil {
		return err
	}
	if reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry); ok {
		reg.AddTargetResolver("comment", commentResolver{m})
		reg.AddTargetResolver("collection", collectionResolver{m})
	}
	if reg, ok := kernel.Lookup[share.TargetRegistry](d.Registry); ok {
		reg.AddShareTarget("collection", collectionTarget{m}) // sharetarget.go
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("listComments", m.listComments)
	r.Handle("createComment", m.createComment)
	r.Handle("getComment", m.getComment)
	r.Handle("editComment", m.editComment)
	r.Handle("deleteComment", m.deleteComment)
	r.Handle("listCommentReplies", m.listCommentReplies)
	r.Handle("pinComment", m.pinComment)
	r.Handle("unpinComment", m.unpinComment)
	r.Handle("react", m.react)
	r.Handle("getReactionSummary", m.getReactionSummary)
	r.Handle("listReactors", m.listReactors)
	r.Handle("listBookmarks", m.listBookmarks)
	r.Handle("addBookmark", m.addBookmark)
	r.Handle("removeBookmark", m.removeBookmark)
	r.Handle("listMyCollections", m.listMyCollections)
	r.Handle("createCollection", m.createCollection)
	r.Handle("listUserCollections", m.listUserCollections)
	r.Handle("getCollection", m.getCollection)
	r.Handle("updateCollection", m.updateCollection)
	r.Handle("deleteCollection", m.deleteCollection)
	r.Handle("listCollectionItems", m.listCollectionItems)
	r.Handle("addCollectionItem", m.addCollectionItem)
	r.Handle("updateCollectionItem", m.updateCollectionItem)
	r.Handle("removeCollectionItem", m.removeCollectionItem)
}

func (m *Module) Consumers() []bus.Consumer {
	return []bus.Consumer{{Durable: "engage-moderation", Subjects: []string{"webster.moderation.action_applied",
		"webster.moderation.action_reversed"}, Handler: m.onModeration}}
}

// ---------------------------------------------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------------------------------------------

// ResolveTarget implements Reader: the containing site and its policy ref (404 for unknown targets, absent pages,
// deleted stories and comments). It does not check access.
func (m *Module) ResolveTarget(ctx context.Context, targetType, id string) (Target, error) {
	t := Target{Type: targetType, ID: id}
	var site sites.Site
	var err error
	switch targetType {
	case "site":
		if !ids.Valid(id, ids.Site) {
			return t, httpx.ErrNotFound()
		}
		site, err = m.sites.Get(ctx, id)
	case "page":
		if !ids.Valid(id, ids.Page) {
			return t, httpx.ErrNotFound()
		}
		var p sites.Page
		if p, err = m.sites.PageByID(ctx, id); err != nil {
			return t, err
		}
		if !p.Present {
			return t, httpx.ErrNotFound()
		}
		t.PageID = p.ID
		site, err = m.sites.Get(ctx, p.SiteID)
	case "story":
		if !ids.Valid(id, ids.Story) {
			return t, httpx.ErrNotFound()
		}
		var s stories.Story
		if s, err = m.stories.Get(ctx, id); err != nil {
			return t, err
		}
		if s.DeletedAt != nil {
			return t, httpx.ErrNotFound()
		}
		if site, err = m.sites.Get(ctx, s.SiteID); err == nil {
			t.SiteID, t.Ref = site.ID, site.Ref()
			t.Ref.StoryExpired = s.Expired(m.d.Clock.Now())
			t.Ref.StoryID = s.ID
			return t, nil
		}
	case "comment":
		c, err := m.loadComment(ctx, nil, id)
		if err != nil {
			return t, err
		}
		if c.DeletedAt != nil || c.Status != "visible" {
			return t, httpx.ErrNotFound()
		}
		inner, err := m.ResolveTarget(ctx, c.TargetType, c.TargetID)
		if err != nil {
			return t, err
		}
		t.SiteID, t.Ref, t.AuthorID = inner.SiteID, inner.Ref, c.AuthorID
		return t, nil
	default:
		return t, httpx.ErrNotFound()
	}
	if err != nil {
		return t, err
	}
	t.SiteID, t.Ref = site.ID, site.Ref()
	return t, nil
}

// viewTarget resolves the target and checks view access (404 when not visible).
func (m *Module) viewTarget(ctx context.Context, v types.Viewer, targetType, id string) (Target, error) {
	t, err := m.ResolveTarget(ctx, targetType, id)
	if err != nil {
		return t, err
	}
	d, err := m.d.Policy.CanViewSite(ctx, v, t.Ref)
	if err != nil {
		return t, err
	}
	if !d.Allowed {
		return t, d.Err()
	}
	if targetType == "comment" {
		c, err := m.loadComment(ctx, nil, id)
		if err != nil {
			return t, err
		}
		if c.AuthorID != "" {
			vis, err := m.d.Policy.VisibleUserIDs(ctx, v, []string{c.AuthorID}, "profile")
			if err != nil {
				return t, err
			}
			if !vis[c.AuthorID] {
				return t, httpx.ErrNotFound()
			}
		}
	}
	return t, nil
}

// siteOwner returns the owner of the target's site.
func (t Target) siteOwner() string { return t.Ref.OwnerID }

// ViewerState implements Reader.
func (m *Module) ViewerState(ctx context.Context, v types.Viewer, siteID string) (ViewerState, error) {
	st := ViewerState{Reactions: []string{}}
	if v.Anonymous() {
		return st, nil
	}
	k, err := m.ViewerKinds(ctx, v.UserID, "site", []string{siteID})
	if err != nil {
		return st, err
	}
	if k[siteID] != nil {
		st.Reactions = k[siteID]
	}
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bookmarks WHERE user_id = $1 AND target_type = 'site'
		AND target_id = $2)`, v.UserID, siteID).Scan(&st.Bookmarked)
	return st, err
}

// ---------------------------------------------------------------------------------------------------------------
// Moderation
// ---------------------------------------------------------------------------------------------------------------

// CommentForModeration implements Reader.
func (m *Module) CommentForModeration(ctx context.Context, id string) (Comment, error) {
	return m.loadComment(ctx, nil, id)
}

// SetCommentStatus implements Moderation.
func (m *Module) SetCommentStatus(ctx context.Context, id, status, actionID string) error {
	switch status {
	case "visible", "hidden", "removed":
	default:
		return httpx.ErrInvalidField("/status", "enum", "Unknown comment status.")
	}
	tag, err := m.d.DB.Pool.Exec(ctx, `UPDATE comments SET status = $2 WHERE id = $1`, id, status)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return httpx.ErrNotFound()
	}
	return nil
}

func (m *Module) onModeration(ctx context.Context, ev bus.Event) error {
	var in struct {
		ActionID   string `json:"action_id"`
		Action     string `json:"action"`
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	if in.TargetType != "comment" {
		return nil
	}
	reversed := strings.HasSuffix(ev.Type, "action_reversed")
	status := ""
	switch {
	case in.Action == "remove_content" && !reversed:
		status = "removed"
	case in.Action == "hide" && !reversed, in.Action == "hide_content" && !reversed:
		status = "hidden"
	case (in.Action == "restore_content" && !reversed) || (reversed && (in.Action == "remove_content" ||
		in.Action == "hide" || in.Action == "hide_content")):
		status = "visible"
	default:
		return nil
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		return bus.Once(ctx, tx, "engage-moderation", ev.ID, func() error {
			_, err := tx.Exec(ctx, `UPDATE comments SET status = $2 WHERE id = $1`, in.TargetID, status)
			return err
		})
	})
	if err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

type commentResolver struct{ m *Module }

func (c commentResolver) ResolveTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	if _, err := c.m.viewTarget(ctx, v, "comment", id); err != nil {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	cm, err := c.m.loadComment(ctx, nil, id)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	return moderation.TargetInfo{OwnerID: cm.AuthorID, Evidence: map[string]any{"body": cm.Body, "site_id": cm.SiteID,
		"target_type": cm.TargetType, "target_id": cm.TargetID, "created_at": cm.CreatedAt.UTC()}}, nil
}

type collectionResolver struct{ m *Module }

func (c collectionResolver) ResolveTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	col, err := c.m.viewableCollection(ctx, v, id)
	if err != nil {
		return moderation.TargetInfo{}, httpx.ErrNotFound()
	}
	return moderation.TargetInfo{OwnerID: col.OwnerID, Evidence: map[string]any{"title": col.Title,
		"description": col.Description, "visibility": col.Visibility}}, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Activity (feed.ActivitySource) and reaction lookups (stories.ReactionSource)
// ---------------------------------------------------------------------------------------------------------------

// RecentActivity implements feed.ActivitySource: the latest site reaction of each (user, site), newest first.
func (m *Module) RecentActivity(ctx context.Context, userIDs []string, before time.Time, limit int) ([]feed.Activity, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id, site_id, max(created_at) AS at FROM reactions
		WHERE user_id = ANY($1) AND target_type IN ('site', 'page') AND created_at < $2
		GROUP BY user_id, site_id ORDER BY at DESC LIMIT $3`, userIDs, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []feed.Activity
	for rows.Next() {
		var a feed.Activity
		if err := rows.Scan(&a.UserID, &a.SiteID, &a.At); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ViewerKinds implements stories.ReactionSource.
func (m *Module) ViewerKinds(ctx context.Context, userID, targetType string, targetIDs []string) (map[string][]string, error) {
	out := map[string][]string{}
	if userID == "" || len(targetIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT target_id, kind FROM reactions WHERE user_id = $1 AND target_type = $2
		AND target_id = ANY($3) ORDER BY kind`, userID, targetType, targetIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, k string
		if err := rows.Scan(&id, &k); err != nil {
			return nil, err
		}
		out[id] = append(out[id], k)
	}
	return out, rows.Err()
}

// KindsBy implements stories.ReactionSource.
func (m *Module) KindsBy(ctx context.Context, targetType, targetID string, userIDs []string) (map[string][]string, error) {
	out := map[string][]string{}
	if len(userIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id, kind FROM reactions WHERE target_type = $1 AND target_id = $2
		AND user_id = ANY($3) ORDER BY kind`, targetType, targetID, userIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, k string
		if err := rows.Scan(&id, &k); err != nil {
			return nil, err
		}
		out[id] = append(out[id], k)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

// eraseComments tombstones the user's comments (data-model.md §8 step 2; required by the CHECK on author_id).
func (m *Module) eraseComments(ctx context.Context, userID string) error {
	_, err := m.d.DB.Pool.Exec(ctx, `UPDATE comments SET body = '', mentions = '{}', deleted_at = now(), pinned_at = NULL
		WHERE author_id = $1 AND deleted_at IS NULL`, userID)
	return err
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	dump := func(name, sql string, cols int) error {
		rows, err := m.d.DB.Pool.Query(ctx, sql, userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		out := []map[string]any{}
		fields := rows.FieldDescriptions()
		for rows.Next() {
			vals, err := rows.Values()
			if err != nil {
				return err
			}
			row := map[string]any{}
			for i, f := range fields {
				row[f.Name] = vals[i]
			}
			out = append(out, row)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return w.WriteJSON(name, out)
	}
	steps := [][2]string{
		{"comments.json", `SELECT id, target_type, target_id, site_id, parent_id, body, status, created_at, edited_at, deleted_at
			FROM comments WHERE author_id = $1 ORDER BY created_at`},
		{"reactions.json", `SELECT target_type, target_id, site_id, kind, created_at FROM reactions WHERE user_id = $1 ORDER BY created_at`},
		{"bookmarks.json", `SELECT target_type, target_id, site_id, created_at FROM bookmarks WHERE user_id = $1 ORDER BY created_at`},
		{"collections.json", `SELECT id, title, description, visibility, item_count, created_at, updated_at FROM collections
			WHERE owner_id = $1 ORDER BY created_at`},
		{"collection_items.json", `SELECT i.collection_id, i.target_type, i.target_id, i.site_id, i.position, i.note, i.added_at
			FROM collection_items i JOIN collections c ON c.id = i.collection_id WHERE c.owner_id = $1
			ORDER BY i.collection_id, i.position COLLATE "C"`},
	}
	for _, s := range steps {
		if err := dump(s[0], s[1], 0); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

func uniq(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}

func decodeCursor(r *http.Request, op string, p types.PageReq, v any) error {
	if p.Cursor == "" {
		return nil
	}
	return httpx.DecodeCursor(op, p.Cursor, v)
}

var _ db.Querier = (pgx.Tx)(nil)
