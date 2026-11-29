package social

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/kernel"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/policy"
	"webster/server/internal/users"
)

// Module implements the social routes and interfaces.
type Module struct {
	d      *kernel.Deps
	log    *slog.Logger
	users  users.Reader
	usersW users.Writer
	gbooks users.GuestbookLookup
	block  BlockListener // optional (dm, A06)
}

var (
	_ Graph                     = (*Module)(nil)
	_ Writer                    = (*Module)(nil)
	_ policy.RelationSource     = (*Module)(nil)
	_ users.FriendRequestLookup = (*Module)(nil)
	_ moderation.Blocker        = (*Module)(nil)
)

// New constructs the module. It replaces the bootstrap defaults policy.RelationSource, users.FriendRequestLookup and
// moderation.Blocker (ADR-0502).
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("social")}
	kernel.Provide[Graph](d.Registry, "social", m)
	kernel.Provide[Writer](d.Registry, "social", m)
	kernel.Provide[policy.RelationSource](d.Registry, "social", m)
	kernel.Provide[users.FriendRequestLookup](d.Registry, "social", m)
	kernel.Provide[moderation.Blocker](d.Registry, "social", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "social", F: m.exportUser})
	d.Hooks.AddEraser(pdata.EraserFunc{N: "social.counters", F: m.eraseUser})
	return m, nil
}

func (m *Module) Name() string { return "social" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.usersW, err = kernel.MustLookup[users.Writer](d.Registry); err != nil {
		return err
	}
	m.gbooks, _ = kernel.Lookup[users.GuestbookLookup](d.Registry)
	m.block, _ = kernel.Lookup[BlockListener](d.Registry)
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("followUser", m.followUser)
	r.Handle("unfollowUser", m.unfollowUser)
	r.Handle("listFollowers", m.listFollowers)
	r.Handle("listFollowing", m.listFollowing)
	r.Handle("getRelationship", m.getRelationship)
	r.Handle("sendFriendRequest", m.sendFriendRequest)
	r.Handle("listFriendRequests", m.listFriendRequests)
	r.Handle("acceptFriendRequest", m.acceptFriendRequest)
	r.Handle("declineFriendRequest", m.declineFriendRequest)
	r.Handle("cancelFriendRequest", m.cancelFriendRequest)
	r.Handle("listFriends", m.listFriends)
	r.Handle("unfriend", m.unfriend)
	r.Handle("listBlocks", m.listBlocks)
	r.Handle("blockUser", m.blockUser)
	r.Handle("unblockUser", m.unblockUser)
	r.Handle("listMutes", m.listMutes)
	r.Handle("muteUser", m.muteUser)
	r.Handle("unmuteUser", m.unmuteUser)
}

// ---------------------------------------------------------------------------------------------------------------
// Graph (policy.RelationSource). No cross-request cache: every relation is one indexed round trip and the policy
// engine memoises per request (P-3.2); a Valkey cache would make direct-SQL test fixtures and block effects racy
// (ADR-0550).
// ---------------------------------------------------------------------------------------------------------------

const relationSQL = `
SELECT o.id,
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $1 AND f.followee_id = o.id),
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = o.id AND f.followee_id = $1),
  EXISTS (SELECT 1 FROM friendships fr WHERE fr.user_a = least($1, o.id) AND fr.user_b = greatest($1, o.id)),
  EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = $1 AND b.blocked_id = o.id),
  EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id = o.id AND b.blocked_id = $1),
  COALESCE((SELECT m.mute_sites FROM mutes m WHERE m.muter_id = $1 AND m.muted_id = o.id), false),
  COALESCE((SELECT m.mute_stories FROM mutes m WHERE m.muter_id = $1 AND m.muted_id = o.id), false)
FROM unnest($2::text[]) AS o(id)`

// Relation implements Graph and policy.RelationSource.
func (m *Module) Relation(ctx context.Context, viewerID, ownerID string) (policy.Relation, error) {
	if viewerID == "" {
		return policy.Relation{}, nil
	}
	if viewerID == ownerID {
		return policy.Relation{Self: true}, nil
	}
	rs, err := m.Relations(ctx, viewerID, []string{ownerID})
	if err != nil {
		return policy.Relation{}, err
	}
	return rs[ownerID], nil
}

// Relations implements Graph and policy.RelationSource (one round trip).
func (m *Module) Relations(ctx context.Context, viewerID string, ownerIDs []string) (map[string]policy.Relation, error) {
	out := make(map[string]policy.Relation, len(ownerIDs))
	if viewerID == "" || len(ownerIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, relationSQL, viewerID, uniq(ownerIDs))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var r policy.Relation
		if err := rows.Scan(&id, &r.Following, &r.FollowedBy, &r.Friend, &r.Blocking, &r.BlockedBy, &r.MuteSites,
			&r.MuteStories); err != nil {
			return nil, err
		}
		if id == viewerID {
			r = policy.Relation{Self: true}
		}
		out[id] = r
	}
	return out, rows.Err()
}

// BlockedEither implements Graph.
func (m *Module) BlockedEither(ctx context.Context, a, b string) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM blocks WHERE (blocker_id = $1 AND blocked_id = $2)
		OR (blocker_id = $2 AND blocked_id = $1))`, a, b).Scan(&ok)
	return ok, err
}

// HiddenFor implements Graph.
func (m *Module) HiddenFor(ctx context.Context, viewerID string) (blocked, mutedSites, mutedStories []string, err error) {
	if viewerID == "" {
		return nil, nil, nil, nil
	}
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT
		coalesce((SELECT array_agg(DISTINCT x) FROM (SELECT blocked_id AS x FROM blocks WHERE blocker_id = $1
			UNION SELECT blocker_id FROM blocks WHERE blocked_id = $1) b), '{}'),
		coalesce((SELECT array_agg(muted_id) FROM mutes WHERE muter_id = $1 AND mute_sites), '{}'),
		coalesce((SELECT array_agg(muted_id) FROM mutes WHERE muter_id = $1 AND mute_stories), '{}')`, viewerID).
		Scan(&blocked, &mutedSites, &mutedStories)
	return
}

// FolloweeIDs implements Graph (most recent follows first).
func (m *Module) FolloweeIDs(ctx context.Context, userID string, limit int) ([]string, error) {
	var out []string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT coalesce(array_agg(followee_id), '{}') FROM (SELECT followee_id FROM follows
		WHERE follower_id = $1 ORDER BY created_at DESC LIMIT $2) f`, userID, limit).Scan(&out)
	return out, err
}

// FriendIDs implements Graph (most recent friendships first).
func (m *Module) FriendIDs(ctx context.Context, userID string, limit int) ([]string, error) {
	var out []string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT coalesce(array_agg(other), '{}') FROM (
		SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other, created_at FROM friendships
		WHERE user_a = $1 OR user_b = $1 ORDER BY created_at DESC LIMIT $2) f`, userID, limit).Scan(&out)
	return out, err
}

// FollowedAt implements Graph.
func (m *Module) FollowedAt(ctx context.Context, followerID string, ids []string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	if followerID == "" || len(ids) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT followee_id, created_at FROM follows WHERE follower_id = $1
		AND followee_id = ANY($2)`, followerID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var t time.Time
		if err := rows.Scan(&id, &t); err != nil {
			return nil, err
		}
		out[id] = t
	}
	return out, rows.Err()
}

// PendingFriendRequest implements users.FriendRequestLookup.
func (m *Module) PendingFriendRequest(ctx context.Context, viewerID, otherID string) (id, direction string, err error) {
	err = m.d.DB.Pool.QueryRow(ctx, `
		SELECT id, CASE WHEN from_user_id = $1 THEN 'outgoing' ELSE 'incoming' END
		FROM friend_requests
		WHERE status = 'pending' AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))
		ORDER BY created_at DESC LIMIT 1`, viewerID, otherID).Scan(&id, &direction)
	if db.IsNoRows(err) {
		return "", "", nil
	}
	return id, direction, err
}

func (m *Module) pendingWith(ctx context.Context, viewerID string, ids []string) (map[string]users.FriendRequestRef, error) {
	out := map[string]users.FriendRequestRef{}
	if viewerID == "" || len(ids) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, from_user_id, to_user_id FROM friend_requests WHERE status = 'pending'
		AND ((from_user_id = $1 AND to_user_id = ANY($2)) OR (to_user_id = $1 AND from_user_id = ANY($2)))`, viewerID, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, from, to string
		if err := rows.Scan(&id, &from, &to); err != nil {
			return nil, err
		}
		if from == viewerID {
			out[to] = users.FriendRequestRef{ID: id, Direction: "outgoing"}
		} else {
			out[from] = users.FriendRequestRef{ID: id, Direction: "incoming"}
		}
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------------------------------------------------------
// Writes (shared by the HTTP handlers, Writer, moderation.Blocker)
// ---------------------------------------------------------------------------------------------------------------

// follow inserts the edge (idempotent) and returns whether it was new.
func (m *Module) follow(ctx context.Context, tx db.Querier, followerID, followeeID, viaSiteID string) (bool, error) {
	var via *string
	if viaSiteID != "" {
		via = &viaSiteID
	}
	tag, err := tx.Exec(ctx, `INSERT INTO follows (follower_id, followee_id, via_site_id) VALUES ($1, $2, $3)
		ON CONFLICT DO NOTHING`, followerID, followeeID, via)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	if err := m.usersW.AdjustCounters(ctx, tx, followeeID, users.CounterDelta{Followers: 1}); err != nil {
		return false, err
	}
	if err := m.usersW.AdjustCounters(ctx, tx, followerID, users.CounterDelta{Following: 1}); err != nil {
		return false, err
	}
	data := map[string]any{"follower_id": followerID, "followee_id": followeeID}
	if via != nil {
		data["via_site_id"] = *via
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.followed", bus.UserActor(followerID), data)
	return true, err
}

func (m *Module) unfollow(ctx context.Context, tx db.Querier, followerID, followeeID string, actor bus.Actor) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM follows WHERE follower_id = $1 AND followee_id = $2`, followerID, followeeID)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	if err := m.usersW.AdjustCounters(ctx, tx, followeeID, users.CounterDelta{Followers: -1}); err != nil {
		return false, err
	}
	if err := m.usersW.AdjustCounters(ctx, tx, followerID, users.CounterDelta{Following: -1}); err != nil {
		return false, err
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.unfollowed", actor,
		map[string]any{"follower_id": followerID, "followee_id": followeeID})
	return true, err
}

// befriend creates the canonical friendship row (idempotent) and returns whether it was new.
func (m *Module) befriend(ctx context.Context, tx db.Querier, a, b, requestID string) (bool, error) {
	var req *string
	if requestID != "" {
		req = &requestID
	}
	tag, err := tx.Exec(ctx, `INSERT INTO friendships (user_a, user_b, request_id) VALUES (least($1::text, $2::text),
		greatest($1::text, $2::text), $3) ON CONFLICT DO NOTHING`, a, b, req)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	for _, u := range []string{a, b} {
		if err := m.usersW.AdjustCounters(ctx, tx, u, users.CounterDelta{Friends: 1}); err != nil {
			return false, err
		}
	}
	return true, nil
}

func (m *Module) unfriendTx(ctx context.Context, tx db.Querier, a, b string, actor bus.Actor) (bool, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM friendships WHERE user_a = least($1::text, $2::text) AND user_b = greatest($1::text, $2::text)`, a, b)
	if err != nil || tag.RowsAffected() == 0 {
		return false, err
	}
	for _, u := range []string{a, b} {
		if err := m.usersW.AdjustCounters(ctx, tx, u, users.CounterDelta{Friends: -1}); err != nil {
			return false, err
		}
	}
	lo, hi := a, b
	if hi < lo {
		lo, hi = hi, lo
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.unfriended", actor, map[string]any{"user_a": lo, "user_b": hi})
	return true, err
}

// blockTx implements the block effects of data-model.md §4.2 inside tx.
func (m *Module) blockTx(ctx context.Context, tx db.Querier, blockerID, blockedID string) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		blockerID, blockedID)
	if err != nil {
		return false, err
	}
	created := tag.RowsAffected() > 0
	actor := bus.UserActor(blockerID)
	if _, err := m.unfollow(ctx, tx, blockerID, blockedID, actor); err != nil {
		return false, err
	}
	if _, err := m.unfollow(ctx, tx, blockedID, blockerID, actor); err != nil {
		return false, err
	}
	if _, err := m.unfriendTx(ctx, tx, blockerID, blockedID, actor); err != nil {
		return false, err
	}
	if _, err := tx.Exec(ctx, `UPDATE friend_requests SET status = 'cancelled', responded_at = now() WHERE status = 'pending'
		AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))`, blockerID, blockedID); err != nil {
		return false, err
	}
	if m.block != nil {
		if err := m.block.OnBlock(ctx, tx, blockerID, blockedID); err != nil {
			return false, err
		}
	}
	if !created {
		return false, nil
	}
	if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.social.blocked", actor,
		map[string]any{"blocker_id": blockerID, "blocked_id": blockedID}); err != nil {
		return false, err
	}
	return true, m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: blockerID, ActorKind: "user", Action: "social.block",
		TargetType: "user", TargetID: blockedID, Outcome: audit.Success})
}

// Follow implements Writer.
func (m *Module) Follow(ctx context.Context, followerID, followeeID, viaSiteID string) error {
	if followerID == followeeID {
		return httpx.ErrConflict("You cannot follow yourself.")
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		_, err := m.follow(ctx, tx, followerID, followeeID, viaSiteID)
		return err
	})
}

// Befriend implements Writer.
func (m *Module) Befriend(ctx context.Context, a, b string) error {
	if a == b {
		return httpx.ErrConflict("")
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		created, err := m.befriend(ctx, tx, a, b, "")
		if err != nil || !created {
			return err
		}
		lo, hi := a, b
		if hi < lo {
			lo, hi = hi, lo
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.social.friend_accepted", bus.SystemActor(),
			map[string]any{"request_id": nil, "user_a": lo, "user_b": hi})
		return err
	})
}

// Block implements Writer and moderation.Blocker.
func (m *Module) Block(ctx context.Context, blockerID, blockedID string) error {
	if blockerID == blockedID {
		return httpx.ErrConflict("You cannot block yourself.")
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		_, err := m.blockTx(ctx, tx, blockerID, blockedID)
		return err
	})
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	type edge struct {
		UserID    string    `json:"user_id"`
		CreatedAt time.Time `json:"created_at"`
	}
	q := func(sql string) ([]edge, error) {
		rows, err := m.d.DB.Pool.Query(ctx, sql, userID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := []edge{}
		for rows.Next() {
			var e edge
			if err := rows.Scan(&e.UserID, &e.CreatedAt); err != nil {
				return nil, err
			}
			out = append(out, e)
		}
		return out, rows.Err()
	}
	files := map[string]string{
		"following.json": `SELECT followee_id, created_at FROM follows WHERE follower_id = $1 ORDER BY created_at`,
		"followers.json": `SELECT follower_id, created_at FROM follows WHERE followee_id = $1 ORDER BY created_at`,
		"friends.json": `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END, created_at FROM friendships
			WHERE user_a = $1 OR user_b = $1 ORDER BY created_at`,
		"blocks.json": `SELECT blocked_id, created_at FROM blocks WHERE blocker_id = $1 ORDER BY created_at`,
		"mutes.json":  `SELECT muted_id, created_at FROM mutes WHERE muter_id = $1 ORDER BY created_at`,
	}
	for name, sql := range files {
		rows, err := q(sql)
		if err != nil {
			return err
		}
		if err := w.WriteJSON(name, rows); err != nil {
			return err
		}
	}
	type fr struct {
		ID        string     `json:"id"`
		From      string     `json:"from_user_id"`
		To        string     `json:"to_user_id"`
		Message   *string    `json:"message"`
		Status    string     `json:"status"`
		CreatedAt time.Time  `json:"created_at"`
		Responded *time.Time `json:"responded_at"`
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id, from_user_id, to_user_id, message, status, created_at, responded_at
		FROM friend_requests WHERE from_user_id = $1 OR to_user_id = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	reqs := []fr{}
	for rows.Next() {
		var x fr
		if err := rows.Scan(&x.ID, &x.From, &x.To, &x.Message, &x.Status, &x.CreatedAt, &x.Responded); err != nil {
			return err
		}
		reqs = append(reqs, x)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return w.WriteJSON("friend_requests.json", reqs)
}

// eraseUser removes the user's edges and fixes the other side's denormalised counters in one transaction, so a
// retried erasure finds nothing left to decrement (idempotent). The FK cascade would delete the rows anyway.
func (m *Module) eraseUser(ctx context.Context, userID string) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		adjust := func(sql string, delta users.CounterDelta) error {
			var ids []string
			if err := tx.QueryRow(ctx, sql, userID).Scan(&ids); err != nil {
				return err
			}
			for _, id := range ids {
				if err := m.usersW.AdjustCounters(ctx, tx, id, delta); err != nil {
					return err
				}
			}
			return nil
		}
		if err := adjust(`WITH d AS (DELETE FROM follows WHERE follower_id = $1 RETURNING followee_id)
			SELECT coalesce(array_agg(followee_id), '{}') FROM d`, users.CounterDelta{Followers: -1}); err != nil {
			return err
		}
		if err := adjust(`WITH d AS (DELETE FROM follows WHERE followee_id = $1 RETURNING follower_id)
			SELECT coalesce(array_agg(follower_id), '{}') FROM d`, users.CounterDelta{Following: -1}); err != nil {
			return err
		}
		return adjust(`WITH d AS (DELETE FROM friendships WHERE user_a = $1 OR user_b = $1
			RETURNING CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other)
			SELECT coalesce(array_agg(other), '{}') FROM d`, users.CounterDelta{Friends: -1})
	})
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

