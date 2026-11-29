package dm

import (
	"context"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/types"
	"webster/server/internal/social"
)

var _ social.BlockListener = (*Module)(nil)

// OnBlock implements social.BlockListener: the DM part of a block (data-model.md §4.2), run inside the block
// transaction. Pending message requests between the pair (either direction, direct or group) are declined — the
// recipient's 'requested' membership leaves exactly as in declineMessageRequest — and the blocker's membership of
// their direct conversation is archived. Reads already hide the conversation from the blocked side (policy).
func (m *Module) OnBlock(ctx context.Context, tx db.Querier, blockerID, blockedID types.UserID) error {
	rows, err := tx.Query(ctx, `UPDATE message_requests SET status = 'declined', responded_at = now()
		WHERE status = 'pending' AND ((from_user_id = $1 AND to_user_id = $2) OR (from_user_id = $2 AND to_user_id = $1))
		RETURNING conversation_id, to_user_id`, blockerID, blockedID)
	if err != nil {
		return err
	}
	type req struct{ conv, to string }
	var reqs []req
	for rows.Next() {
		var r req
		if err := rows.Scan(&r.conv, &r.to); err != nil {
			rows.Close()
			return err
		}
		reqs = append(reqs, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, r := range reqs {
		tag, err := tx.Exec(ctx, `UPDATE conversation_members SET state = 'left', left_at = now()
			WHERE conversation_id = $1 AND user_id = $2 AND state = 'requested'`, r.conv, r.to)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		if err := m.recount(ctx, tx, r.conv); err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.dm.conversation_updated", bus.UserActor(blockerID), map[string]any{
			"conversation_id": r.conv, "change": "left", "member_ids": []string{}, "affected_user_ids": []string{r.to}}); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE conversation_members SET archived = true
		WHERE user_id = $1 AND NOT archived AND conversation_id IN (SELECT id FROM conversations WHERE direct_key = $2)`,
		blockerID, directKey(blockerID, blockedID))
	return err
}
