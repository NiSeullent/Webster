package engage

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

const commentCols = `id, target_type, target_id, site_id, coalesce(author_id, ''), coalesce(parent_id, ''),
	coalesce(reply_to_comment_id, ''), depth, body, mentions, status, reply_count, reaction_count, pinned_at, created_at,
	edited_at, deleted_at`

func scanComment(row pgx.Row) (Comment, error) {
	var c Comment
	err := row.Scan(&c.ID, &c.TargetType, &c.TargetID, &c.SiteID, &c.AuthorID, &c.ParentID, &c.ReplyToCommentID, &c.Depth,
		&c.Body, &c.Mentions, &c.Status, &c.ReplyCount, &c.ReactionCount, &c.PinnedAt, &c.CreatedAt, &c.EditedAt, &c.DeletedAt)
	if c.Mentions == nil {
		c.Mentions = []string{}
	}
	return c, err
}

func (m *Module) loadComment(ctx context.Context, q db.Querier, id string) (Comment, error) {
	if q == nil {
		q = m.d.DB.Pool
	}
	if !ids.Valid(id, ids.Comment) {
		return Comment{}, httpx.ErrNotFound()
	}
	c, err := scanComment(q.QueryRow(ctx, `SELECT `+commentCols+` FROM comments WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return c, httpx.ErrNotFound()
	}
	return c, err
}

func (m *Module) queryComments(ctx context.Context, sql string, args ...any) ([]Comment, error) {
	rows, err := m.d.DB.Pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Comment
	for rows.Next() {
		c, err := scanComment(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// CommentJSON is the OpenAPI Comment.
type CommentJSON struct {
	ID              string              `json:"id"`
	TargetType      string              `json:"target_type"`
	TargetID        string              `json:"target_id"`
	SiteID          string              `json:"site_id"`
	Author          *types.UserSummary  `json:"author"`
	ParentID        *string             `json:"parent_id"`
	ReplyTo         *replyTo            `json:"reply_to"`
	Depth           int                 `json:"depth"`
	Body            string              `json:"body"`
	Mentions        []types.UserSummary `json:"mentions"`
	Status          string              `json:"status"`
	ReplyCount      int                 `json:"reply_count"`
	ReactionCount   int                 `json:"reaction_count"`
	ViewerReactions []string            `json:"viewer_reactions"`
	Pinned          bool                `json:"pinned"`
	Deleted         bool                `json:"deleted"`
	CreatedAt       time.Time           `json:"created_at"`
	EditedAt        *time.Time          `json:"edited_at"`
}

type replyTo struct {
	CommentID string             `json:"comment_id"`
	User      *types.UserSummary `json:"user"`
}

// visibleComments drops comments the viewer must not see: by authors blocked either way or inactive (D-5.2),
// moderated ones (except for their author), and tombstones without replies.
func (m *Module) visibleComments(ctx context.Context, v types.Viewer, list []Comment) ([]Comment, error) {
	var authors []string
	for _, c := range list {
		authors = append(authors, c.AuthorID)
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, uniq(authors), policy.SurfaceProfile)
	if err != nil {
		return nil, err
	}
	var out []Comment
	for _, c := range list {
		if c.DeletedAt != nil {
			if c.ReplyCount > 0 {
				out = append(out, c) // tombstone
			}
			continue
		}
		if c.AuthorID == "" || !vis[c.AuthorID] {
			continue
		}
		if c.Status != "visible" && c.AuthorID != v.UserID {
			continue
		}
		out = append(out, c)
	}
	return out, nil
}

func (m *Module) renderComments(ctx context.Context, v types.Viewer, list []Comment) ([]CommentJSON, error) {
	if len(list) == 0 {
		return []CommentJSON{}, nil
	}
	var userIDs, cids, replyIDs []string
	for _, c := range list {
		userIDs = append(userIDs, c.AuthorID)
		userIDs = append(userIDs, c.Mentions...)
		cids = append(cids, c.ID)
		if c.ReplyToCommentID != "" {
			replyIDs = append(replyIDs, c.ReplyToCommentID)
		}
	}
	replyAuthors := map[string]string{}
	if len(replyIDs) > 0 {
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, coalesce(author_id, '') FROM comments WHERE id = ANY($1)`, replyIDs)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, a string
			if err := rows.Scan(&id, &a); err != nil {
				rows.Close()
				return nil, err
			}
			replyAuthors[id] = a
			userIDs = append(userIDs, a)
		}
		rows.Close()
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, uniq(userIDs), policy.SurfaceProfile)
	if err != nil {
		return nil, err
	}
	sums, err := m.users.SummaryDTOs(ctx, uniq(userIDs), v)
	if err != nil {
		return nil, err
	}
	kinds, err := m.ViewerKinds(ctx, v.UserID, "comment", cids)
	if err != nil {
		return nil, err
	}
	user := func(id string) *types.UserSummary {
		if id == "" || !vis[id] {
			return nil
		}
		if s, ok := sums[id]; ok {
			return &s
		}
		return nil
	}
	out := make([]CommentJSON, 0, len(list))
	for _, c := range list {
		j := CommentJSON{ID: c.ID, TargetType: c.TargetType, TargetID: c.TargetID, SiteID: c.SiteID, Depth: c.Depth,
			Body: c.Body, Mentions: []types.UserSummary{}, Status: c.Status, ReplyCount: c.ReplyCount,
			ReactionCount: c.ReactionCount, ViewerReactions: kinds[c.ID], Pinned: c.PinnedAt != nil,
			Deleted: c.DeletedAt != nil, CreatedAt: c.CreatedAt.UTC()}
		if j.ViewerReactions == nil {
			j.ViewerReactions = []string{}
		}
		if c.DeletedAt == nil {
			j.Author = user(c.AuthorID)
			for _, mid := range c.Mentions {
				if u := user(mid); u != nil {
					j.Mentions = append(j.Mentions, *u)
				}
			}
		}
		if c.ParentID != "" {
			p := c.ParentID
			j.ParentID = &p
		}
		if c.ReplyToCommentID != "" {
			j.ReplyTo = &replyTo{CommentID: c.ReplyToCommentID, User: user(replyAuthors[c.ReplyToCommentID])}
		}
		if c.EditedAt != nil {
			t := c.EditedAt.UTC()
			j.EditedAt = &t
		}
		out = append(out, j)
	}
	return out, nil
}

var mentionRe = regexp.MustCompile(`(?:^|[^A-Za-z0-9_.])@([a-z0-9_][a-z0-9_.]{1,28}[a-z0-9_])`)

// mentions resolves up to 10 @handles in body to user ids the author may reference (not blocked either way).
func (m *Module) mentions(ctx context.Context, v types.Viewer, body string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, mm := range mentionRe.FindAllStringSubmatch(strings.ToLower(body), -1) {
		h := mm[1]
		if seen[h] {
			continue
		}
		seen[h] = true
		id, _, err := m.users.ResolveHandle(ctx, h)
		if err != nil {
			continue
		}
		out = append(out, id)
		if len(out) == MaxMentions {
			break
		}
	}
	if len(out) == 0 {
		return []string{}, nil
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, out, policy.SurfaceProfile)
	if err != nil {
		return nil, err
	}
	keep := []string{}
	for _, id := range out {
		if vis[id] && id != v.UserID {
			keep = append(keep, id)
		}
	}
	return keep, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------------------------

type scoreCursor struct {
	Offset int `json:"o"`
}

func (m *Module) listComments(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	q := r.URL.Query()
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, err := m.viewTarget(ctx, v, q.Get("target_type"), q.Get("target_id"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []Comment
	next := ""
	if q.Get("sort") == "top" {
		var c scoreCursor
		if err := decodeCursor(r, "listComments:top", p, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		list, err = m.queryComments(ctx, `SELECT `+commentCols+` FROM comments WHERE target_type = $1 AND target_id = $2
			AND parent_id IS NULL ORDER BY (pinned_at IS NOT NULL) DESC, (reaction_count + 2 * reply_count) DESC,
			created_at DESC, id DESC LIMIT $3 OFFSET $4`, t.Type, t.ID, p.Limit+1, c.Offset)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if len(list) > p.Limit {
			list = list[:p.Limit]
			next = httpx.EncodeCursor("listComments:top", scoreCursor{Offset: c.Offset + p.Limit})
		}
	} else {
		var k httpx.TimeKey
		if err := decodeCursor(r, "listComments", p, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if p.Cursor == "" {
			// Pinned comments come first on the first page.
			pinned, err := m.queryComments(ctx, `SELECT `+commentCols+` FROM comments WHERE target_type = $1
				AND target_id = $2 AND parent_id IS NULL AND pinned_at IS NOT NULL ORDER BY pinned_at`, t.Type, t.ID)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			list = pinned
		}
		var ct *time.Time
		if p.Cursor != "" {
			ct = &k.T
		}
		rest, err := m.queryComments(ctx, `SELECT `+commentCols+` FROM comments WHERE target_type = $1 AND target_id = $2
			AND parent_id IS NULL AND pinned_at IS NULL AND ($3::timestamptz IS NULL OR (created_at, id) < ($3, $4))
			ORDER BY created_at DESC, id DESC LIMIT $5`, t.Type, t.ID, ct, k.ID, p.Limit+1)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if len(rest) > p.Limit {
			rest = rest[:p.Limit]
			last := rest[len(rest)-1]
			next = httpx.EncodeCursor("listComments", httpx.TimeKey{T: last.CreatedAt, ID: last.ID})
		}
		list = append(list, rest...)
	}
	vis, err := m.visibleComments(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderComments(ctx, v, vis)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) createComment(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		Body       string `json:"body"`
		ParentID   string `json:"parent_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	body := strings.TrimSpace(in.Body)
	if body == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/body", "minLength", "The comment is empty."))
		return
	}
	t, err := m.ResolveTarget(ctx, in.TargetType, in.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanComment(ctx, v, t.PolicyRef())
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	var parent *Comment
	if in.ParentID != "" {
		p, err := m.loadComment(ctx, nil, in.ParentID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		visible, err := m.visibleComments(ctx, v, []Comment{p})
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if p.TargetType != t.Type || p.TargetID != t.ID || len(visible) == 0 || p.DeletedAt != nil || p.Status != "visible" {
			httpx.WriteError(w, r, httpx.ErrNotFound())
			return
		}
		parent = &p
	}
	mentions, err := m.mentions(ctx, v, body)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var c Comment
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		id := ids.New(ids.Comment)
		var parentID, replyTo *string
		depth := 0
		parentAuthor, replyUser := "", ""
		if parent != nil {
			root, reply := parent.ID, ""
			if parent.Depth == 1 { // a reply to a reply hangs off the root (depth ≤ 1)
				root, reply = parent.ParentID, parent.ID
				replyUser = parent.AuthorID
			}
			parentID, depth = &root, 1
			if reply != "" {
				replyTo = &reply
			}
			if err := tx.QueryRow(ctx, `UPDATE comments SET reply_count = reply_count + 1 WHERE id = $1
				RETURNING coalesce(author_id, '')`, root).Scan(&parentAuthor); err != nil {
				return err
			}
		}
		var err error
		c, err = scanComment(tx.QueryRow(ctx, `INSERT INTO comments (id, target_type, target_id, site_id, author_id, parent_id,
			reply_to_comment_id, depth, body, mentions) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING `+commentCols,
			id, t.Type, t.ID, t.SiteID, v.UserID, parentID, replyTo, depth, body, mentions))
		if err != nil {
			return err
		}
		data := map[string]any{"comment_id": c.ID, "target_type": t.Type, "target_id": t.ID, "site_id": t.SiteID,
			"site_owner_id": t.siteOwner(), "author_id": v.UserID, "mention_ids": mentions}
		if parentID != nil {
			data["parent_id"] = *parentID
			data["parent_author_id"] = parentAuthor
		}
		if replyUser != "" {
			data["reply_to_user_id"] = replyUser
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.engage.commented", bus.UserActor(v.UserID), data)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderComments(ctx, v, []Comment{c})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, out[0])
}

// visibleComment loads a comment the viewer may see (target access, author visibility, not a bare tombstone).
func (m *Module) visibleComment(ctx context.Context, v types.Viewer, id string) (Comment, Target, error) {
	c, err := m.loadComment(ctx, nil, id)
	if err != nil {
		return c, Target{}, err
	}
	t, err := m.viewTarget(ctx, v, c.TargetType, c.TargetID)
	if err != nil {
		return c, t, err
	}
	vis, err := m.visibleComments(ctx, v, []Comment{c})
	if err != nil {
		return c, t, err
	}
	if len(vis) == 0 {
		return c, t, httpx.ErrNotFound()
	}
	return c, t, nil
}

func (m *Module) getComment(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	c, _, err := m.visibleComment(ctx, v, httpx.PathParam(r, "commentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderComments(ctx, v, []Comment{c})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out[0])
}

func (m *Module) editComment(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		Body string `json:"body"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	body := strings.TrimSpace(in.Body)
	if body == "" {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/body", "minLength", "The comment is empty."))
		return
	}
	c, _, err := m.visibleComment(ctx, v, httpx.PathParam(r, "commentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.AuthorID != v.UserID || c.DeletedAt != nil {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the author can edit a comment."))
		return
	}
	mentions, err := m.mentions(ctx, v, body)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, err = scanComment(m.d.DB.Pool.QueryRow(ctx, `UPDATE comments SET body = $2, mentions = $3, edited_at = now()
		WHERE id = $1 RETURNING `+commentCols, c.ID, body, mentions))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderComments(ctx, v, []Comment{c})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, out[0])
}

func (m *Module) deleteComment(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	c, t, err := m.visibleComment(ctx, v, httpx.PathParam(r, "commentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.DeletedAt != nil {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	d, err := m.d.Policy.CanModerateComment(ctx, v, t.siteOwner(), c.AuthorID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	by := "author"
	switch {
	case v.UserID == c.AuthorID:
	case v.UserID == t.siteOwner():
		by = "owner"
	default:
		by = "moderator"
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		// Tombstone (D-7.2): personal content is cleared at once; the row stays while it has replies.
		if _, err := tx.Exec(ctx, `UPDATE comments SET body = '', mentions = '{}', deleted_at = now(), pinned_at = NULL
			WHERE id = $1`, c.ID); err != nil {
			return err
		}
		if c.ParentID != "" {
			if _, err := tx.Exec(ctx, `UPDATE comments SET reply_count = greatest(0, reply_count - 1) WHERE id = $1`,
				c.ParentID); err != nil {
				return err
			}
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.engage.comment_deleted", bus.UserActor(v.UserID),
			map[string]any{"comment_id": c.ID, "site_id": c.SiteID, "by": by})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) listCommentReplies(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, _, err := m.visibleComment(ctx, v, httpx.PathParam(r, "commentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var k httpx.TimeKey
	if err := decodeCursor(r, "listCommentReplies", p, &k); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var ct *time.Time
	if p.Cursor != "" {
		ct = &k.T
	}
	list, err := m.queryComments(ctx, `SELECT `+commentCols+` FROM comments WHERE parent_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, id) > ($2, $3)) ORDER BY created_at, id LIMIT $4`, c.ID, ct, k.ID, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listCommentReplies", httpx.TimeKey{T: last.CreatedAt, ID: last.ID})
	}
	var keep []Comment
	vis, err := m.visibleComments(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	for _, x := range vis {
		if x.DeletedAt == nil { // reply tombstones are not rendered (they have no replies of their own)
			keep = append(keep, x)
		}
	}
	out, err := m.renderComments(ctx, v, keep)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

func (m *Module) setPinned(w http.ResponseWriter, r *http.Request, pin bool) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	c, t, err := m.visibleComment(ctx, v, httpx.PathParam(r, "commentId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if v.UserID != t.siteOwner() {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the site owner can pin comments."))
		return
	}
	if c.DeletedAt != nil || c.Depth != 0 {
		httpx.WriteError(w, r, httpx.ErrConflict("Only top-level comments can be pinned."))
		return
	}
	if !pin {
		if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE comments SET pinned_at = NULL WHERE id = $1`, c.ID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		httpx.NoContent(w)
		return
	}
	if c.PinnedAt != nil {
		httpx.NoContent(w)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var n int
		// Serialise pinning per target on the (lockable) comment rows of that target.
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM (SELECT 1 FROM comments WHERE target_type = $1 AND target_id = $2
			AND pinned_at IS NOT NULL FOR UPDATE) x`, c.TargetType, c.TargetID).Scan(&n); err != nil {
			return err
		}
		if n >= MaxPinned {
			return httpx.ErrConflict("At most 3 comments can be pinned.")
		}
		_, err := tx.Exec(ctx, `UPDATE comments SET pinned_at = now() WHERE id = $1`, c.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) pinComment(w http.ResponseWriter, r *http.Request)   { m.setPinned(w, r, true) }
func (m *Module) unpinComment(w http.ResponseWriter, r *http.Request) { m.setPinned(w, r, false) }
