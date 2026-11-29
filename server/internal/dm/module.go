package dm

import (
	"context"
	"log/slog"
	"time"

	"webster/server/internal/kernel"
	"webster/server/internal/media"
	"webster/server/internal/moderation"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
	"webster/server/internal/privacy"
	"webster/server/internal/social"
	"webster/server/internal/users"
)

// Module implements dm.
type Module struct {
	d       *kernel.Deps
	log     *slog.Logger
	users   users.Reader
	media   media.Reader
	mediaW  media.Writer
	privacy privacy.Settings
	reports moderation.Reports
	shares  ShareTargets
}

var (
	_ Reader                    = (*Module)(nil)
	_ policy.MessageAssetSource = (*Module)(nil)
	_ media.UsageChecker        = (*Module)(nil)
)

// New constructs the module.
func New(d *kernel.Deps) (kernel.Module, error) {
	m := &Module{d: d, log: d.Logger("dm")}
	kernel.Provide[Reader](d.Registry, "dm", m)
	kernel.Provide[policy.MessageAssetSource](d.Registry, "dm", m)
	// The DM side of a block runs inside social's block transaction (data-model.md §4.2).
	kernel.Provide[social.BlockListener](d.Registry, "dm", m)
	d.Hooks.AddExporter(pdata.ExporterFunc{N: "messages", F: m.exportUser})
	// Replaces the bootstrap eraser of the same name (data-model.md §8 step 5).
	d.Hooks.AddEraser(pdata.EraserFunc{N: "dm.conversations", F: m.eraseUser})
	return m, nil
}

func (m *Module) Name() string { return "dm" }

func (m *Module) Wire(d *kernel.Deps) (err error) {
	if m.users, err = kernel.MustLookup[users.Reader](d.Registry); err != nil {
		return err
	}
	if m.media, err = kernel.MustLookup[media.Reader](d.Registry); err != nil {
		return err
	}
	if m.mediaW, err = kernel.MustLookup[media.Writer](d.Registry); err != nil {
		return err
	}
	if m.privacy, err = kernel.MustLookup[privacy.Settings](d.Registry); err != nil {
		return err
	}
	if m.reports, err = kernel.MustLookup[moderation.Reports](d.Registry); err != nil {
		return err
	}
	if m.shares, err = kernel.MustLookup[ShareTargets](d.Registry); err != nil {
		return err
	}
	if reg, ok := kernel.Lookup[media.UsageRegistry](d.Registry); ok {
		reg.AddUsageChecker(m)
	}
	if reg, ok := kernel.Lookup[moderation.TargetRegistry](d.Registry); ok {
		reg.AddTargetResolver("message", targetFunc(m.resolveMessageTarget))
		reg.AddTargetResolver("conversation", targetFunc(m.resolveConversationTarget))
	}
	return nil
}

func (m *Module) Routes(r *httpx.Router) {
	r.Handle("listConversations", m.listConversations)
	r.Handle("createConversation", m.createConversation)
	r.Handle("getConversation", m.getConversation)
	r.Handle("updateConversation", m.updateConversation)
	r.Handle("updateMembership", m.updateMembership)
	r.Handle("addConversationMembers", m.addMembers)
	r.Handle("removeConversationMember", m.removeMember)
	r.Handle("leaveConversation", m.leave)
	r.Handle("listMessages", m.listMessages)
	r.Handle("sendMessage", m.sendMessage)
	r.Handle("deleteMessage", m.deleteMessage)
	r.Handle("markConversationRead", m.markRead)
	r.Handle("reportMessage", m.reportMessage)
	r.Handle("listMessageRequests", m.listRequests)
	r.Handle("acceptMessageRequest", m.acceptRequest)
	r.Handle("declineMessageRequest", m.declineRequest)
	r.Handle("shareViaDm", m.shareViaDm)
}

// ---------------------------------------------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------------------------------------------

// IsActiveMember implements Reader.
func (m *Module) IsActiveMember(ctx context.Context, convID, userID string) (bool, error) {
	mem, ok, err := m.member(ctx, m.d.DB.Pool, convID, userID)
	return ok && mem.State == "active", err
}

// MembershipState implements Reader.
func (m *Module) MembershipState(ctx context.Context, convID, userID string) (string, error) {
	mem, ok, err := m.member(ctx, m.d.DB.Pool, convID, userID)
	if !ok || err != nil {
		return "", err
	}
	return mem.State, nil
}

// MessageForViewer implements Reader.
func (m *Module) MessageForViewer(ctx context.Context, messageID, viewer string) (MessageDTO, error) {
	r, err := m.message(ctx, m.d.DB.Pool, messageID)
	if err != nil {
		return MessageDTO{}, err
	}
	_, mem, err := m.viewable(ctx, r.ConvID, viewer, false)
	if err != nil {
		return MessageDTO{}, err
	}
	if mem.State != "active" || !mem.sees(r.ID) {
		return MessageDTO{}, httpx.ErrNotFound()
	}
	dtos, err := m.render(ctx, viewer, []msgRow{r}, true)
	if err != nil {
		return MessageDTO{}, err
	}
	if len(dtos) == 0 {
		return MessageDTO{}, httpx.ErrNotFound()
	}
	return dtos[0], nil
}

// ConversationForViewer implements Reader.
func (m *Module) ConversationForViewer(ctx context.Context, id, viewer string) (ConversationDTO, error) {
	c, mem, err := m.viewable(ctx, id, viewer, true)
	if err != nil {
		return ConversationDTO{}, err
	}
	return m.renderConv(ctx, c, mem)
}

// MemberIDs implements Reader.
func (m *Module) MemberIDs(ctx context.Context, convID, viewer string) ([]string, error) {
	_, mem, err := m.viewable(ctx, convID, viewer, false)
	if err != nil {
		return nil, err
	}
	if mem.State != "active" {
		return nil, httpx.ErrNotFound()
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id FROM conversation_members WHERE conversation_id = $1
		AND state IN ('active', 'requested') ORDER BY user_id`, convID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// AssetVisibleTo implements policy.MessageAssetSource: an active member of a conversation containing a non-deleted
// message that attaches the asset (inside the member's history window), or the conversation avatar.
func (m *Module) AssetVisibleTo(ctx context.Context, assetID, viewer string) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM message_attachments a JOIN messages msg ON msg.id = a.message_id
			JOIN conversation_members cm ON cm.conversation_id = msg.conversation_id
			WHERE a.asset_id = $1 AND msg.deleted_at IS NULL AND cm.user_id = $2 AND cm.state IN ('active', 'requested')
			  AND msg.id >= coalesce(cm.visible_from_message_id, '')
		) OR EXISTS (
			SELECT 1 FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id
			WHERE c.avatar_asset_id = $1 AND cm.user_id = $2 AND cm.state = 'active')`, assetID, viewer).Scan(&ok)
	return ok, err
}

// AssetInUse implements media.UsageChecker.
func (m *Module) AssetInUse(ctx context.Context, assetID string) (bool, error) {
	var ok bool
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM message_attachments a JOIN messages msg
		ON msg.id = a.message_id WHERE a.asset_id = $1 AND msg.deleted_at IS NULL)
		OR EXISTS (SELECT 1 FROM conversations WHERE avatar_asset_id = $1)`, assetID).Scan(&ok)
	return ok, err
}

// UnreadConversations implements Reader (and notify.ConversationCounter).
func (m *Module) UnreadConversations(ctx context.Context, userID string) (int, error) {
	var n int
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM conversation_members cm
		WHERE cm.user_id = $1 AND cm.state = 'active' AND NOT cm.archived
		  AND NOT (cm.muted AND (cm.muted_until IS NULL OR cm.muted_until > now()))
		  AND EXISTS (SELECT 1 FROM messages msg WHERE msg.conversation_id = cm.conversation_id
		    AND msg.id > coalesce(cm.last_read_message_id, '') AND msg.id >= coalesce(cm.visible_from_message_id, '')
		    AND msg.sender_id IS NOT NULL AND msg.sender_id <> $1 AND msg.deleted_at IS NULL)`, userID).Scan(&n)
	return n, err
}

// ActiveConversationIDs implements Reader.
func (m *Module) ActiveConversationIDs(ctx context.Context, userID string, limit int) ([]string, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT c.id FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
		WHERE cm.user_id = $1 AND cm.state = 'active' ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT $2`,
		userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// PushTargets implements Reader.
func (m *Module) PushTargets(ctx context.Context, messageID string) (string, []string, error) {
	r, err := m.message(ctx, m.d.DB.Pool, messageID)
	if err != nil || r.SenderID == nil || r.DeletedAt != nil {
		return "", nil, err
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT user_id FROM conversation_members WHERE conversation_id = $1
		AND state = 'active' AND user_id <> $2 AND NOT (muted AND (muted_until IS NULL OR muted_until > now()))
		AND $3 >= coalesce(visible_from_message_id, '')`, r.ConvID, *r.SenderID, r.ID)
	if err != nil {
		return "", nil, err
	}
	var cand []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return "", nil, err
		}
		cand = append(cand, id)
	}
	rows.Close()
	var out []string
	for _, u := range cand {
		vis, err := m.visibleUsers(ctx, u, []string{*r.SenderID})
		if err != nil {
			return "", nil, err
		}
		if vis[*r.SenderID] {
			out = append(out, u)
		}
	}
	return *r.SenderID, out, rows.Err()
}

// MarkRead implements Reader.
func (m *Module) MarkRead(ctx context.Context, viewer, convID, messageID string) error {
	return m.markReadAt(ctx, viewer, convID, messageID)
}

// EvidenceForReport implements Reader.
func (m *Module) EvidenceForReport(ctx context.Context, messageID, reporter string, n int) (map[string]any, error) {
	r, err := m.message(ctx, m.d.DB.Pool, messageID)
	if err != nil {
		return nil, err
	}
	_, mem, err := m.viewable(ctx, r.ConvID, reporter, false)
	if err != nil {
		return nil, err
	}
	if !mem.sees(r.ID) {
		return nil, httpx.ErrNotFound()
	}
	if n < 0 {
		n = 0
	}
	if n > 20 {
		n = 20
	}
	prev, err := collectMsgs(m.d.DB.Pool.Query(ctx, `SELECT `+msgCols+` FROM messages WHERE conversation_id = $1
		AND id < $2 AND id >= coalesce($3, '') ORDER BY id DESC LIMIT $4`, r.ConvID, r.ID, mem.VisibleFrom, n))
	if err != nil {
		return nil, err
	}
	snap := func(x msgRow) map[string]any {
		e := map[string]any{"id": x.ID, "kind": x.Kind, "sender_id": x.SenderID, "created_at": x.CreatedAt.UTC(),
			"deleted": x.DeletedAt != nil}
		if x.DeletedAt == nil {
			e["body"] = x.Body
			if x.ShareType != nil {
				e["share"] = map[string]any{"type": *x.ShareType, "id": *x.ShareID}
			}
		}
		return e
	}
	ctxMsgs := make([]map[string]any, 0, len(prev))
	for i := len(prev) - 1; i >= 0; i-- {
		ctxMsgs = append(ctxMsgs, snap(prev[i]))
	}
	return map[string]any{"conversation_id": r.ConvID, "message": snap(r), "context": ctxMsgs,
		"captured_at": time.Now().UTC()}, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Moderation targets
// ---------------------------------------------------------------------------------------------------------------

type targetFunc func(ctx context.Context, v types.Viewer, t, id string) (moderation.TargetInfo, error)

func (f targetFunc) ResolveTarget(ctx context.Context, v types.Viewer, t, id string) (moderation.TargetInfo, error) {
	return f(ctx, v, t, id)
}

type contextCountKey struct{}

func (m *Module) resolveMessageTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	n, ok := ctx.Value(contextCountKey{}).(int)
	if !ok {
		n = 5
	}
	ev, err := m.EvidenceForReport(ctx, id, v.UserID, n)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	r, _ := m.message(ctx, m.d.DB.Pool, id)
	owner := ""
	if r.SenderID != nil {
		owner = *r.SenderID
	}
	return moderation.TargetInfo{OwnerID: owner, Evidence: ev}, nil
}

func (m *Module) resolveConversationTarget(ctx context.Context, v types.Viewer, _ string, id string) (moderation.TargetInfo, error) {
	c, mem, err := m.viewable(ctx, id, v.UserID, false)
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	rows, err := collectMsgs(m.d.DB.Pool.Query(ctx, `SELECT `+msgCols+` FROM messages WHERE conversation_id = $1
		AND id >= coalesce($2, '') ORDER BY id DESC LIMIT 20`, id, mem.VisibleFrom))
	if err != nil {
		return moderation.TargetInfo{}, err
	}
	var list []map[string]any
	for i := len(rows) - 1; i >= 0; i-- {
		x := rows[i]
		e := map[string]any{"id": x.ID, "kind": x.Kind, "sender_id": x.SenderID, "deleted": x.DeletedAt != nil}
		if x.DeletedAt == nil {
			e["body"] = x.Body
		}
		list = append(list, e)
	}
	owner := ""
	if o := otherOf(c, v.UserID); o != "" {
		owner = o
	}
	return moderation.TargetInfo{OwnerID: owner, Evidence: map[string]any{"conversation_id": id, "kind": c.Kind,
		"messages": list}}, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT c.id, c.kind, c.title, cm.role, cm.state, cm.joined_at
		FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id WHERE cm.user_id = $1
		ORDER BY cm.joined_at`, userID)
	if err != nil {
		return err
	}
	type conv struct {
		ID       string    `json:"id"`
		Kind     string    `json:"kind"`
		Title    *string   `json:"title"`
		Role     string    `json:"role"`
		State    string    `json:"state"`
		JoinedAt time.Time `json:"joined_at"`
	}
	var convs []conv
	for rows.Next() {
		var c conv
		if err := rows.Scan(&c.ID, &c.Kind, &c.Title, &c.Role, &c.State, &c.JoinedAt); err != nil {
			rows.Close()
			return err
		}
		convs = append(convs, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if err := w.WriteJSON("conversations.json", convs); err != nil {
		return err
	}
	// Messages the user was allowed to see: their conversations, inside their history window.
	msgs, err := collectMsgs(m.d.DB.Pool.Query(ctx, `SELECT `+prefixCols("msg.", msgCols)+` FROM messages msg
		JOIN conversation_members cm ON cm.conversation_id = msg.conversation_id AND cm.user_id = $1
		WHERE msg.id >= coalesce(cm.visible_from_message_id, '') AND msg.deleted_at IS NULL
		ORDER BY msg.conversation_id, msg.id`, userID))
	if err != nil {
		return err
	}
	type exp struct {
		ID             string    `json:"id"`
		ConversationID string    `json:"conversation_id"`
		SenderID       *string   `json:"sender_id"`
		Kind           string    `json:"kind"`
		Body           *string   `json:"body"`
		ShareType      *string   `json:"share_type"`
		ShareID        *string   `json:"share_id"`
		CreatedAt      time.Time `json:"created_at"`
	}
	out := make([]exp, 0, len(msgs))
	for _, x := range msgs {
		out = append(out, exp{x.ID, x.ConvID, x.SenderID, x.Kind, x.Body, x.ShareType, x.ShareID, x.CreatedAt.UTC()})
	}
	return w.WriteJSON("messages.json", out)
}

func prefixCols(p, cols string) string {
	out := ""
	field := ""
	flush := func() {
		if field != "" {
			if out != "" {
				out += ", "
			}
			out += p + field
			field = ""
		}
	}
	for _, ch := range cols {
		switch ch {
		case ',':
			flush()
		case ' ', '\n', '\t':
		default:
			field += string(ch)
		}
	}
	flush()
	return out
}

// eraseUser: hard-delete direct conversations of the user and group conversations in which the user is the last
// active member (data-model.md §8 step 5). Idempotent.
func (m *Module) eraseUser(ctx context.Context, userID string) error {
	_, err := m.d.DB.Pool.Exec(ctx, `DELETE FROM conversations c WHERE c.id IN (
		SELECT cm.conversation_id FROM conversation_members cm JOIN conversations cc ON cc.id = cm.conversation_id
		WHERE cm.user_id = $1 AND (cc.kind = 'direct' OR NOT EXISTS (
			SELECT 1 FROM conversation_members o WHERE o.conversation_id = cm.conversation_id
			AND o.user_id <> $1 AND o.state = 'active')))`, userID)
	return err
}
