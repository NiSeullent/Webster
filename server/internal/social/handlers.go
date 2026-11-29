package social

import (
	"context"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

// ---------------------------------------------------------------------------------------------------------------
// DTOs (OpenAPI)
// ---------------------------------------------------------------------------------------------------------------

// UserListItem is the OpenAPI UserListItem.
type UserListItem struct {
	User         types.UserSummary      `json:"user"`
	Since        time.Time              `json:"since"`
	Relationship *users.RelationshipDTO `json:"relationship"`
}

// FriendRequestJSON is the OpenAPI FriendRequest.
type FriendRequestJSON struct {
	ID          string            `json:"id"`
	From        types.UserSummary `json:"from"`
	To          types.UserSummary `json:"to"`
	Message     *string           `json:"message"`
	Status      string            `json:"status"`
	CreatedAt   time.Time         `json:"created_at"`
	RespondedAt *time.Time        `json:"responded_at"`
}

type friendRequestRow struct {
	ID, From, To string
	Message      *string
	Status       string
	CreatedAt    time.Time
	RespondedAt  *time.Time
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

func fresh(ctx context.Context) context.Context { return policy.WithRequestCache(ctx) }

// decodeOptional decodes an optional JSON body (absent body = zero value).
func decodeOptional(r *http.Request, v any) error {
	if r.ContentLength == 0 && r.Header.Get("Content-Type") == "" {
		return nil
	}
	return httpx.Decode(r, v)
}

// userExists answers whether the target is a known account (any status). Unknown users are 404.
func (m *Module) userExists(ctx context.Context, id string) (bool, error) {
	if !ids.Valid(id, ids.User) {
		return false, nil
	}
	st, err := m.users.Status(ctx, id)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			return false, nil
		}
		return false, err
	}
	return st != "", nil
}

// relationships renders the viewer's Relationship to each of ids (nil map for anonymous viewers).
func (m *Module) relationships(ctx context.Context, v types.Viewer, idList []string) (map[string]*users.RelationshipDTO, error) {
	out := map[string]*users.RelationshipDTO{}
	if v.Anonymous() || len(idList) == 0 {
		return out, nil
	}
	rels, err := m.Relations(ctx, v.UserID, idList)
	if err != nil {
		return nil, err
	}
	pend, err := m.pendingWith(ctx, v.UserID, idList)
	if err != nil {
		return nil, err
	}
	for _, id := range uniq(idList) {
		rel := rels[id]
		if id == v.UserID {
			rel = policy.Relation{Self: true}
		}
		dto := &users.RelationshipDTO{UserID: id, Self: rel.Self, Following: rel.Following, FollowedBy: rel.FollowedBy,
			Friend: rel.Friend, Blocking: rel.Blocking}
		if rel.Self {
			dto.CanSignGuestbook, dto.CanComment = true, true
			out[id] = dto
			continue
		}
		if rel.MuteSites || rel.MuteStories {
			dto.Muting = &users.MuteState{Stories: rel.MuteStories, Sites: rel.MuteSites}
		}
		if fr, ok := pend[id]; ok {
			f := fr
			dto.FriendRequest = &f
		}
		mode, derr := m.d.Policy.CanDM(ctx, v.UserID, id, false)
		if derr != nil && httpx.AsError(derr) == nil {
			return nil, derr
		}
		dto.CanDM = mode != policy.DMDeny
		frd, err := m.d.Policy.CanFriendRequest(ctx, v, id)
		if err != nil {
			return nil, err
		}
		dto.CanFriendRequest = frd.Allowed && !rel.Friend && dto.FriendRequest == nil
		if m.gbooks != nil {
			if gb, ok, err := m.gbooks.UserGuestbook(ctx, id); err != nil {
				return nil, err
			} else if ok {
				g, err := m.d.Policy.CanSignGuestbook(ctx, v, gb, false)
				if err != nil {
					return nil, err
				}
				dto.CanSignGuestbook = g.Allowed
			}
		}
		cc, err := m.d.Policy.CanComment(ctx, v, policy.TargetRef{Type: "site", Site: policy.SiteRef{OwnerID: id,
			Visibility: "public", State: "published", CommentsEnabled: true, ReactionsEnabled: true}})
		if err != nil {
			return nil, err
		}
		dto.CanComment = cc.Allowed
		out[id] = dto
	}
	return out, nil
}

// userItems renders UserListItems for (id, since) rows, dropping users hidden from the viewer (blocked either way,
// inactive; D-5.2).
func (m *Module) userItems(ctx context.Context, v types.Viewer, rows []idTime) ([]UserListItem, error) {
	idList := make([]string, 0, len(rows))
	for _, r := range rows {
		idList = append(idList, r.ID)
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, idList, policy.SurfaceProfile)
	if err != nil {
		return nil, err
	}
	var keep []string
	for _, id := range idList {
		if vis[id] {
			keep = append(keep, id)
		}
	}
	sums, err := m.users.SummaryDTOs(ctx, keep, v)
	if err != nil {
		return nil, err
	}
	rels, err := m.relationships(ctx, v, keep)
	if err != nil {
		return nil, err
	}
	out := make([]UserListItem, 0, len(keep))
	for _, r := range rows {
		s, ok := sums[r.ID]
		if !ok || !vis[r.ID] {
			continue
		}
		out = append(out, UserListItem{User: s, Since: r.T.UTC(), Relationship: rels[r.ID]})
	}
	return out, nil
}

type idTime struct {
	ID string
	T  time.Time
}

// keysetPage runs a (created_at DESC, id DESC) keyset query. sql must take $1 = owner, $2 = cursor time (nullable),
// $3 = cursor id, $4 = limit+1, and return (id, created_at).
func (m *Module) keysetPage(ctx context.Context, op, sql, owner string, p types.PageReq) ([]idTime, string, error) {
	var cur *httpx.TimeKey
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor(op, p.Cursor, &k); err != nil {
			return nil, "", err
		}
		cur = &k
	}
	var ct *time.Time
	var cid string
	if cur != nil {
		ct, cid = &cur.T, cur.ID
	}
	rows, err := m.d.DB.Pool.Query(ctx, sql, owner, ct, cid, p.Limit+1)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	var out []idTime
	for rows.Next() {
		var r idTime
		if err := rows.Scan(&r.ID, &r.T); err != nil {
			return nil, "", err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: last.T, ID: last.ID})
	}
	return out, next, nil
}

func (m *Module) followerCount(ctx context.Context, id string) int {
	u, err := m.users.Get(ctx, id)
	if err != nil {
		return 0
	}
	return u.FollowerCount
}

// ---------------------------------------------------------------------------------------------------------------
// Follow
// ---------------------------------------------------------------------------------------------------------------

type followState struct {
	UserID        string `json:"user_id"`
	Following     bool   `json:"following"`
	FollowerCount int    `json:"follower_count"`
}

func (m *Module) followUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	var in struct {
		ViaSiteID  string `json:"via_site_id"`
		ViaBuildID string `json:"via_build_id"`
	}
	if err := decodeOptional(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanFollow(ctx, v, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	if err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		_, err := m.follow(ctx, tx, v.UserID, target, in.ViaSiteID)
		return err
	}); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, followState{UserID: target, Following: true, FollowerCount: m.followerCount(ctx, target)})
}

func (m *Module) unfollowUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	ok, err := m.userExists(ctx, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	rel, err := m.Relation(ctx, v.UserID, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if rel.BlockedBy {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if target != v.UserID {
		if err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			_, err := m.unfollow(ctx, tx, v.UserID, target, bus.UserActor(v.UserID))
			return err
		}); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	httpx.JSON(w, http.StatusOK, followState{UserID: target, Following: false, FollowerCount: m.followerCount(ctx, target)})
}

func (m *Module) followList(w http.ResponseWriter, r *http.Request, op, sql string) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	owner := httpx.PathParam(r, "userId")
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanViewFollowLists(ctx, v, owner)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	if ok, err := m.userExists(ctx, owner); err != nil || !ok {
		if err == nil {
			err = httpx.ErrNotFound()
		}
		httpx.WriteError(w, r, err)
		return
	}
	rows, next, err := m.keysetPage(ctx, op, sql, owner, p)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items, err := m.userItems(ctx, v, rows)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) listFollowers(w http.ResponseWriter, r *http.Request) {
	m.followList(w, r, "listFollowers", `SELECT follower_id, created_at FROM follows WHERE followee_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, follower_id) < ($2, $3)) ORDER BY created_at DESC, follower_id DESC LIMIT $4`)
}

func (m *Module) listFollowing(w http.ResponseWriter, r *http.Request) {
	m.followList(w, r, "listFollowing", `SELECT followee_id, created_at FROM follows WHERE follower_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, followee_id) < ($2, $3)) ORDER BY created_at DESC, followee_id DESC LIMIT $4`)
}

func (m *Module) listFriends(w http.ResponseWriter, r *http.Request) {
	m.followList(w, r, "listFriends", `SELECT other, created_at FROM (
		SELECT user_b AS other, created_at FROM friendships WHERE user_a = $1
		UNION ALL SELECT user_a, created_at FROM friendships WHERE user_b = $1) f
		WHERE ($2::timestamptz IS NULL OR (created_at, other) < ($2, $3)) ORDER BY created_at DESC, other DESC LIMIT $4`)
}

// ---------------------------------------------------------------------------------------------------------------
// Relationship
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) getRelationship(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	access, err := m.d.Policy.CanViewProfile(ctx, v, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if access == policy.ProfileNone {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if ok, err := m.userExists(ctx, target); err != nil || !ok {
		if err == nil {
			err = httpx.ErrNotFound()
		}
		httpx.WriteError(w, r, err)
		return
	}
	rels, err := m.relationships(ctx, v, []string{target})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, rels[target])
}

// ---------------------------------------------------------------------------------------------------------------
// Friend requests
// ---------------------------------------------------------------------------------------------------------------

const frCols = `id, from_user_id, to_user_id, message, status, created_at, responded_at`

func scanFR(row pgx.Row) (friendRequestRow, error) {
	var f friendRequestRow
	err := row.Scan(&f.ID, &f.From, &f.To, &f.Message, &f.Status, &f.CreatedAt, &f.RespondedAt)
	return f, err
}

func (m *Module) renderFRs(ctx context.Context, v types.Viewer, rows []friendRequestRow) ([]FriendRequestJSON, error) {
	var idList []string
	for _, f := range rows {
		idList = append(idList, f.From, f.To)
	}
	sums, err := m.users.SummaryDTOs(ctx, uniq(idList), v)
	if err != nil {
		return nil, err
	}
	out := make([]FriendRequestJSON, 0, len(rows))
	for _, f := range rows {
		from, ok1 := sums[f.From]
		to, ok2 := sums[f.To]
		if !ok1 || !ok2 {
			continue
		}
		out = append(out, FriendRequestJSON{ID: f.ID, From: from, To: to, Message: f.Message, Status: f.Status,
			CreatedAt: f.CreatedAt.UTC(), RespondedAt: utcPtr(f.RespondedAt)})
	}
	return out, nil
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

func (m *Module) loadFR(ctx context.Context, q db.Querier, id string, forUpdate bool) (friendRequestRow, error) {
	sql := `SELECT ` + frCols + ` FROM friend_requests WHERE id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	f, err := scanFR(q.QueryRow(ctx, sql, id))
	if db.IsNoRows(err) {
		return f, httpx.ErrNotFound()
	}
	return f, err
}

type friendRequestResult struct {
	Status  string             `json:"status"`
	Request *FriendRequestJSON `json:"request"`
}

func (m *Module) sendFriendRequest(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	var in struct {
		UserID    string  `json:"user_id"`
		Message   *string `json:"message"`
		ViaSiteID string  `json:"via_site_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	target := in.UserID
	// Gate (self → 409, blocked by target / inactive → 404, viewer blocks → 403 blocked).
	g, err := m.d.Policy.CanFollow(ctx, v, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !g.Allowed {
		httpx.WriteError(w, r, g.Err())
		return
	}
	rel, err := m.Relation(ctx, v.UserID, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if rel.Friend {
		httpx.WriteError(w, r, httpx.ErrConflict("You are already friends."))
		return
	}
	// A pending reverse request is accepted instead (data-model.md §4.2).
	var reverseID string
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT id FROM friend_requests WHERE status = 'pending' AND from_user_id = $1
		AND to_user_id = $2`, target, v.UserID).Scan(&reverseID)
	if err != nil && !db.IsNoRows(err) {
		httpx.WriteError(w, r, err)
		return
	}
	if reverseID != "" {
		f, err := m.accept(ctx, v, reverseID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out, err := m.renderFRs(ctx, v, []friendRequestRow{f})
		if err != nil || len(out) == 0 {
			httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
			return
		}
		httpx.JSON(w, http.StatusCreated, friendRequestResult{Status: "friends", Request: &out[0]})
		return
	}
	d, err := m.d.Policy.CanFriendRequest(ctx, v, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !d.Allowed {
		httpx.WriteError(w, r, d.Err())
		return
	}
	var row friendRequestRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		existing, err := scanFR(tx.QueryRow(ctx, `SELECT `+frCols+` FROM friend_requests WHERE status = 'pending'
			AND from_user_id = $1 AND to_user_id = $2`, v.UserID, target))
		if err == nil {
			row = existing // idempotent: the pending request already exists
			return nil
		}
		if !db.IsNoRows(err) {
			return err
		}
		if _, err := m.d.Limiter.Check(ctx, "friend_request", v.UserID, false); err != nil {
			return err
		}
		id := ids.New(ids.FriendRequest)
		row, err = scanFR(tx.QueryRow(ctx, `INSERT INTO friend_requests (id, from_user_id, to_user_id, message)
			VALUES ($1, $2, $3, $4) RETURNING `+frCols, id, v.UserID, target, in.Message))
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.friend_requested", bus.UserActor(v.UserID),
			map[string]any{"request_id": id, "from_user_id": v.UserID, "to_user_id": target})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	out, err := m.renderFRs(ctx, v, []friendRequestRow{row})
	if err != nil || len(out) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	httpx.JSON(w, http.StatusCreated, friendRequestResult{Status: "pending", Request: &out[0]})
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// accept turns a pending request addressed to v into a friendship.
func (m *Module) accept(ctx context.Context, v types.Viewer, id string) (friendRequestRow, error) {
	var out friendRequestRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		f, err := m.loadFR(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if f.To != v.UserID && f.From != v.UserID {
			return httpx.ErrNotFound()
		}
		if f.To != v.UserID {
			return httpx.ErrForbidden("Only the recipient can accept a friend request.")
		}
		if f.Status != "pending" {
			return httpx.ErrConflict("The friend request is no longer pending.")
		}
		var blocked bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM blocks WHERE (blocker_id = $1 AND blocked_id = $2)
			OR (blocker_id = $2 AND blocked_id = $1))`, f.From, f.To).Scan(&blocked); err != nil {
			return err
		}
		if blocked {
			return httpx.ErrNotFound()
		}
		if out, err = scanFR(tx.QueryRow(ctx, `UPDATE friend_requests SET status = 'accepted', responded_at = now()
			WHERE id = $1 RETURNING `+frCols, id)); err != nil {
			return err
		}
		if _, err := m.befriend(ctx, tx, f.From, f.To, f.ID); err != nil {
			return err
		}
		// Any request in the other direction is moot now.
		if _, err := tx.Exec(ctx, `UPDATE friend_requests SET status = 'cancelled', responded_at = now()
			WHERE status = 'pending' AND from_user_id = $1 AND to_user_id = $2`, f.To, f.From); err != nil {
			return err
		}
		lo, hi := f.From, f.To
		if hi < lo {
			lo, hi = hi, lo
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.friend_accepted", bus.UserActor(v.UserID),
			map[string]any{"request_id": f.ID, "user_a": lo, "user_b": hi})
		return err
	})
	return out, err
}

func (m *Module) acceptFriendRequest(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	f, err := m.accept(ctx, v, httpx.PathParam(r, "friendRequestId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ctx = fresh(ctx)
	items, err := m.userItems(ctx, v, []idTime{{ID: f.From, T: time.Now()}})
	if err != nil || len(items) == 0 {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	httpx.JSON(w, http.StatusOK, items[0])
}

// respond declines (recipient) or cancels (sender) a pending request.
func (m *Module) respond(w http.ResponseWriter, r *http.Request, status string) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	id := httpx.PathParam(r, "friendRequestId")
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		f, err := m.loadFR(ctx, tx, id, true)
		if err != nil {
			return err
		}
		if f.To != v.UserID && f.From != v.UserID {
			return httpx.ErrNotFound()
		}
		if (status == "declined" && f.To != v.UserID) || (status == "cancelled" && f.From != v.UserID) {
			return httpx.ErrForbidden("")
		}
		if f.Status != "pending" {
			return httpx.ErrConflict("The friend request is no longer pending.")
		}
		_, err = tx.Exec(ctx, `UPDATE friend_requests SET status = $2, responded_at = now() WHERE id = $1`, id, status)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) declineFriendRequest(w http.ResponseWriter, r *http.Request) {
	m.respond(w, r, "declined")
}
func (m *Module) cancelFriendRequest(w http.ResponseWriter, r *http.Request) {
	m.respond(w, r, "cancelled")
}

func (m *Module) listFriendRequests(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dir := r.URL.Query().Get("direction")
	col, other := "to_user_id", "from_user_id"
	if dir == "outgoing" {
		col, other = "from_user_id", "to_user_id"
	}
	op := "listFriendRequests:" + col
	var cur *httpx.TimeKey
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor(op, p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		cur = &k
	}
	var ct *time.Time
	var cid string
	if cur != nil {
		ct, cid = &cur.T, cur.ID
	}
	// Requests from/to users hidden from the viewer (blocks, inactive) are skipped.
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+frCols+` FROM friend_requests WHERE `+col+` = $1 AND status = 'pending'
		AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3)) ORDER BY created_at DESC, id DESC LIMIT $4`,
		v.UserID, ct, cid, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []friendRequestRow
	for rows.Next() {
		f, err := scanFR(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, f)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: last.CreatedAt, ID: last.ID})
	}
	var others []string
	for _, f := range list {
		if other == "from_user_id" {
			others = append(others, f.From)
		} else {
			others = append(others, f.To)
		}
	}
	vis, err := m.d.Policy.VisibleUserIDs(ctx, v, others, policy.SurfaceProfile)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var keep []friendRequestRow
	for _, f := range list {
		o := f.From
		if other == "to_user_id" {
			o = f.To
		}
		if vis[o] {
			keep = append(keep, f)
		}
	}
	items, err := m.renderFRs(ctx, v, keep)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) unfriend(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	var removed bool
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var err error
		removed, err = m.unfriendTx(ctx, tx, v.UserID, target, bus.UserActor(v.UserID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !removed {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks and mutes
// ---------------------------------------------------------------------------------------------------------------

type blockEntry struct {
	User      types.UserSummary `json:"user"`
	CreatedAt time.Time         `json:"created_at"`
}

type muteEntry struct {
	User        types.UserSummary `json:"user"`
	MuteStories bool              `json:"mute_stories"`
	MuteSites   bool              `json:"mute_sites"`
	CreatedAt   time.Time         `json:"created_at"`
}

func (m *Module) blockUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	if target == v.UserID {
		httpx.WriteError(w, r, httpx.ErrConflict("You cannot block yourself."))
		return
	}
	if ok, err := m.userExists(ctx, target); err != nil || !ok {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	if err := m.Block(ctx, v.UserID, target); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) unblockUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	if ok, err := m.userExists(ctx, target); err != nil || !ok {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2`, v.UserID, target)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.social.unblocked", bus.UserActor(v.UserID),
			map[string]any{"blocker_id": v.UserID, "blocked_id": target}); err != nil {
			return err
		}
		return m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, ActorKind: "user", Action: "social.unblock",
			TargetType: "user", TargetID: target, Outcome: audit.Success})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) listBlocks(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, next, err := m.keysetPage(ctx, "listBlocks", `SELECT blocked_id, created_at FROM blocks WHERE blocker_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, blocked_id) < ($2, $3)) ORDER BY created_at DESC, blocked_id DESC LIMIT $4`,
		v.UserID, p)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var idList []string
	for _, x := range rows {
		idList = append(idList, x.ID)
	}
	sums, err := m.users.SummaryDTOs(ctx, idList, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []blockEntry{}
	for _, x := range rows {
		if s, ok := sums[x.ID]; ok {
			items = append(items, blockEntry{User: s, CreatedAt: x.T.UTC()})
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) muteUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	in := struct {
		MuteStories *bool `json:"mute_stories"`
		MuteSites   *bool `json:"mute_sites"`
	}{}
	if err := decodeOptional(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	stories, sites := true, true
	if in.MuteStories != nil {
		stories = *in.MuteStories
	}
	if in.MuteSites != nil {
		sites = *in.MuteSites
	}
	if !stories && !sites {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/mute_sites", "required",
			"Mute at least one of stories or sites (unmute instead)."))
		return
	}
	if target == v.UserID {
		httpx.WriteError(w, r, httpx.ErrConflict("You cannot mute yourself."))
		return
	}
	rel, err := m.Relation(ctx, v.UserID, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if ok, err := m.userExists(ctx, target); err != nil || !ok || rel.BlockedBy {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	var e muteEntry
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO mutes (muter_id, muted_id, mute_stories, mute_sites) VALUES ($1, $2, $3, $4)
			ON CONFLICT (muter_id, muted_id) DO UPDATE SET mute_stories = EXCLUDED.mute_stories, mute_sites = EXCLUDED.mute_sites
			RETURNING mute_stories, mute_sites, created_at`, v.UserID, target, stories, sites).
			Scan(&e.MuteStories, &e.MuteSites, &e.CreatedAt); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.social.muted", bus.UserActor(v.UserID),
			map[string]any{"muter_id": v.UserID, "muted_id": target})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	sums, err := m.users.SummaryDTOs(ctx, []string{target}, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	e.User, e.CreatedAt = sums[target], e.CreatedAt.UTC()
	httpx.JSON(w, http.StatusOK, e)
}

func (m *Module) unmuteUser(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	if ok, err := m.userExists(ctx, target); err != nil || !ok {
		httpx.WriteError(w, r, firstErr(err, httpx.ErrNotFound()))
		return
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `DELETE FROM mutes WHERE muter_id = $1 AND muted_id = $2`, v.UserID, target)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.unmuted", bus.UserActor(v.UserID),
			map[string]any{"muter_id": v.UserID, "muted_id": target})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) listMutes(w http.ResponseWriter, r *http.Request) {
	ctx, v := r.Context(), httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var cur *httpx.TimeKey
	if p.Cursor != "" {
		var k httpx.TimeKey
		if err := httpx.DecodeCursor("listMutes", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		cur = &k
	}
	var ct *time.Time
	var cid string
	if cur != nil {
		ct, cid = &cur.T, cur.ID
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT muted_id, mute_stories, mute_sites, created_at FROM mutes WHERE muter_id = $1
		AND ($2::timestamptz IS NULL OR (created_at, muted_id) < ($2, $3)) ORDER BY created_at DESC, muted_id DESC LIMIT $4`,
		v.UserID, ct, cid, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	type row struct {
		id    string
		e     muteEntry
		count int
	}
	var list []row
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.id, &x.e.MuteStories, &x.e.MuteSites, &x.e.CreatedAt); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, x)
	}
	rows.Close()
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		last := list[len(list)-1]
		next = httpx.EncodeCursor("listMutes", httpx.TimeKey{T: last.e.CreatedAt, ID: last.id})
	}
	var idList []string
	for _, x := range list {
		idList = append(idList, x.id)
	}
	sums, err := m.users.SummaryDTOs(ctx, idList, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []muteEntry{}
	for _, x := range list {
		if s, ok := sums[x.id]; ok {
			e := x.e
			e.User, e.CreatedAt = s, e.CreatedAt.UTC()
			items = append(items, e)
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}
