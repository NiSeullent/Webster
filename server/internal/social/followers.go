package social

import (
	"context"

	"webster/server/internal/platform/types"
)

// FollowerIDs implements Graph.FollowerIDs (and therefore notify.FollowerSource, which notify takes from social.Graph;
// a Provide here would be an import cycle notify → dm → social → notify): followers ∪ friends of userID with id >
// after, ordered by id. It replaces the transitional bootstrap default (ADR-0502, ADR-0600).
func (m *Module) FollowerIDs(ctx context.Context, userID types.UserID, after string, limit int) ([]types.UserID, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT id FROM (
			SELECT follower_id AS id FROM follows WHERE followee_id = $1
			UNION SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END FROM friendships WHERE user_a = $1 OR user_b = $1
		) x WHERE id > $2 ORDER BY id LIMIT $3`, userID, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []types.UserID
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
