// Package pgsource is the default policy.RelationSource: read-only SQL over the social tables (follows,
// friendships, blocks, mutes, friend_requests). The social module (A05) owns all writes to these tables and may
// replace this source with its cached Graph (server-modules.md §2.5) by providing a policy.RelationSource.
package pgsource

import (
	"context"

	"webster/server/internal/platform/db"
	"webster/server/internal/policy"
)

// Relations reads the social graph.
type Relations struct{ q db.Querier }

// New returns the source.
func New(q db.Querier) *Relations { return &Relations{q: q} }

var _ policy.RelationSource = (*Relations)(nil)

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

// Relation implements policy.RelationSource.
func (r *Relations) Relation(ctx context.Context, viewerID, ownerID string) (policy.Relation, error) {
	m, err := r.Relations(ctx, viewerID, []string{ownerID})
	if err != nil {
		return policy.Relation{}, err
	}
	return m[ownerID], nil
}

// Relations implements policy.RelationSource (one round trip for any number of owners).
func (r *Relations) Relations(ctx context.Context, viewerID string, ownerIDs []string) (map[string]policy.Relation, error) {
	out := make(map[string]policy.Relation, len(ownerIDs))
	if viewerID == "" || len(ownerIDs) == 0 {
		return out, nil
	}
	rows, err := r.q.Query(ctx, relationSQL, viewerID, ownerIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var rel policy.Relation
		if err := rows.Scan(&id, &rel.Following, &rel.FollowedBy, &rel.Friend, &rel.Blocking, &rel.BlockedBy,
			&rel.MuteSites, &rel.MuteStories); err != nil {
			return nil, err
		}
		rel.Self = id == viewerID
		out[id] = rel
	}
	return out, rows.Err()
}

// PendingFriendRequest returns the pending request between the pair, if any. direction is "outgoing" when the
// viewer sent it and "incoming" otherwise.
func (r *Relations) PendingFriendRequest(ctx context.Context, viewerID, otherID string) (id, direction string, err error) {
	err = r.q.QueryRow(ctx, `
		SELECT id, CASE WHEN from_user_id = $1 THEN 'outgoing' ELSE 'incoming' END
		FROM friend_requests
		WHERE status = 'pending' AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))
		ORDER BY created_at DESC LIMIT 1`, viewerID, otherID).Scan(&id, &direction)
	if db.IsNoRows(err) {
		return "", "", nil
	}
	return id, direction, err
}
