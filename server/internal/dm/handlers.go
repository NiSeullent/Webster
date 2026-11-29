package dm

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/moderation"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

const maxMembers = 64

// ---------------------------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) emitConv(ctx context.Context, tx db.Querier, actor, convID, change string, affected []string) error {
	active, err := m.activeIDs(ctx, tx, convID)
	if err != nil {
		return err
	}
	if affected == nil {
		affected = []string{}
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.conversation_updated", bus.UserActor(actor), map[string]any{
		"conversation_id": convID, "change": change, "member_ids": active, "affected_user_ids": affected})
	return err
}

// systemMessage inserts a system message (no sender) and returns its id.
func (m *Module) systemMessage(ctx context.Context, tx db.Querier, convID string, data map[string]any) (string, error) {
	id := ids.New(ids.Message)
	raw, _ := json.Marshal(data)
	if _, err := tx.Exec(ctx, `INSERT INTO messages (id, conversation_id, kind, system_data) VALUES ($1, $2, 'system', $3)`,
		id, convID, raw); err != nil {
		return "", err
	}
	_, err := tx.Exec(ctx, `UPDATE conversations SET last_message_id = $2, last_message_at = now() WHERE id = $1`, convID, id)
	if err != nil {
		return "", err
	}
	active, err := m.activeIDs(ctx, tx, convID)
	if err != nil {
		return "", err
	}
	_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.message_created", bus.SystemActor(), map[string]any{
		"message_id": id, "conversation_id": convID, "sender_id": nil, "kind": "system", "member_ids": active})
	return id, err
}

func (m *Module) recount(ctx context.Context, tx db.Querier, convID string) error {
	_, err := tx.Exec(ctx, `UPDATE conversations SET member_count = (SELECT count(*) FROM conversation_members
		WHERE conversation_id = $1 AND state IN ('active', 'requested')) WHERE id = $1`, convID)
	return err
}

// ---------------------------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) listConversations(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var after *httpx.TimeKey
	if p.Cursor != "" {
		after = &httpx.TimeKey{}
		if err := httpx.DecodeCursor("listConversations", p.Cursor, after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	archived := r.URL.Query().Get("folder") == "archived"
	var items []ConversationDTO
	next := ""
	for round := 0; round < 5 && len(items) < p.Limit; round++ {
		var at any
		aid := ""
		if after != nil {
			at, aid = after.T, after.ID
		}
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+prefixCols("c.", convCols)+`, coalesce(c.last_message_at, c.created_at)
			FROM conversation_members cm JOIN conversations c ON c.id = cm.conversation_id
			WHERE cm.user_id = $1 AND cm.state = 'active' AND cm.archived = $2
			  AND ($3::timestamptz IS NULL OR (coalesce(c.last_message_at, c.created_at), c.id) < ($3, $4))
			ORDER BY coalesce(c.last_message_at, c.created_at) DESC, c.id DESC LIMIT $5`,
			v.UserID, archived, at, aid, p.Limit+1)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		var convs []convRow
		var acts []time.Time
		for rows.Next() {
			var c convRow
			var act time.Time
			if err := rows.Scan(&c.ID, &c.Kind, &c.DirectKey, &c.Title, &c.AvatarAssetID, &c.CreatedBy, &c.MemberCount,
				&c.LastMessageID, &c.LastMessageAt, &c.CreatedAt, &c.UpdatedAt, &act); err != nil {
				rows.Close()
				httpx.WriteError(w, r, err)
				return
			}
			convs = append(convs, c)
			acts = append(acts, act)
		}
		rows.Close()
		more := len(convs) > p.Limit
		if more {
			convs, acts = convs[:p.Limit], acts[:p.Limit]
		}
		var others []string
		for _, c := range convs {
			if o := otherOf(c, v.UserID); o != "" {
				others = append(others, o)
			}
		}
		vis, err := m.visibleUsers(ctx, v.UserID, others)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		next = ""
		for i, c := range convs {
			if len(items) == p.Limit {
				break
			}
			after = &httpx.TimeKey{T: acts[i], ID: c.ID}
			if o := otherOf(c, v.UserID); o != "" && !vis[o] {
				continue
			}
			mem, ok, err := m.member(ctx, m.d.DB.Pool, c.ID, v.UserID)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if !ok {
				continue
			}
			dto, err := m.renderConv(ctx, c, mem)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			items = append(items, dto)
		}
		if !more {
			break
		}
		next = httpx.EncodeCursor("listConversations", after)
	}
	if len(items) < p.Limit {
		// Exhausted (or the loop budget ran out with more rows: keep the cursor).
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

type messageIn struct {
	ClientID string  `json:"client_id"`
	Kind     string  `json:"kind"`
	Body     *string `json:"body"`
	Share    *struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
	} `json:"share"`
	AttachmentIDs []string `json:"attachment_ids"`
	ReplyToID     *string  `json:"reply_to_id"`
}

// validateMessage checks the kind-specific shape (beyond the schema) and returns the trimmed body.
func validateMessage(in *messageIn, path string) error {
	var issues []httpx.Issue
	if in.Body != nil {
		b := strings.TrimSpace(*in.Body)
		if utf8.RuneCountInString(*in.Body) > 4000 {
			issues = append(issues, httpx.Issue{Path: path + "/body", Rule: "maxLength", Message: "At most 4000 characters."})
		}
		if b == "" {
			in.Body = nil
		} else {
			in.Body = &b
		}
	}
	switch in.Kind {
	case "text":
		if in.Body == nil {
			issues = append(issues, httpx.Issue{Path: path + "/body", Rule: "required", Message: "A text message needs a body."})
		}
		if in.Share != nil || len(in.AttachmentIDs) > 0 {
			issues = append(issues, httpx.Issue{Path: path, Rule: "kind", Message: "A text message has no share or attachments."})
		}
	case "site_share":
		if in.Share == nil {
			issues = append(issues, httpx.Issue{Path: path + "/share", Rule: "required", Message: "share is required."})
		}
		if len(in.AttachmentIDs) > 0 {
			issues = append(issues, httpx.Issue{Path: path + "/attachment_ids", Rule: "kind", Message: "Not allowed for site_share."})
		}
	case "attachment":
		if len(in.AttachmentIDs) == 0 {
			issues = append(issues, httpx.Issue{Path: path + "/attachment_ids", Rule: "required", Message: "attachment_ids is required."})
		}
		if in.Share != nil {
			issues = append(issues, httpx.Issue{Path: path + "/share", Rule: "kind", Message: "Not allowed for attachment."})
		}
	default:
		issues = append(issues, httpx.Issue{Path: path + "/kind", Rule: "enum", Message: "Unknown kind."})
	}
	if len(issues) > 0 {
		return httpx.ErrValidation(issues...)
	}
	return nil
}

func (m *Module) createConversation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Kind    string     `json:"kind"`
		UserIDs []string   `json:"user_ids"`
		Title   *string    `json:"title"`
		Message *messageIn `json:"message"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Message != nil {
		if err := validateMessage(in.Message, "/message"); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var recips []string
	seen := map[string]bool{v.UserID: true}
	for _, id := range in.UserIDs {
		if !seen[id] {
			seen[id] = true
			recips = append(recips, id)
		}
	}
	if in.Kind == "direct" {
		if len(in.UserIDs) != 1 {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/user_ids", "maxItems", "A direct conversation has exactly one other user."))
			return
		}
		if in.Title != nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/title", "kind", "Direct conversations have no title."))
			return
		}
		if in.UserIDs[0] == v.UserID {
			httpx.WriteError(w, r, httpx.ErrConflict("You cannot message yourself."))
			return
		}
	}
	if len(recips) == 0 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/user_ids", "minItems", "Add at least one other user."))
		return
	}
	var c convRow
	var status int
	var err error
	if in.Kind == "direct" {
		c, status, err = m.openDirect(ctx, v, recips[0])
	} else {
		c, err = m.createGroup(ctx, v, recips, in.Title)
		status = http.StatusCreated
	}
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Message != nil {
		if _, _, err := m.send(ctx, v, c.ID, *in.Message); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		c, _ = m.conv(ctx, m.d.DB.Pool, c.ID)
	}
	mem, _, err := m.member(ctx, m.d.DB.Pool, c.ID, v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderConv(ctx, c, mem)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dto)
}

// openDirect returns the direct conversation with other, creating it (with a message request when CanDM says so).
func (m *Module) openDirect(ctx context.Context, v types.Viewer, other string) (convRow, int, error) {
	key := directKey(v.UserID, other)
	existing, err := scanConv(m.d.DB.Pool.QueryRow(ctx, `SELECT `+convCols+` FROM conversations WHERE direct_key = $1`, key))
	if err == nil {
		om, _, err := m.member(ctx, m.d.DB.Pool, existing.ID, other)
		if err != nil {
			return existing, 0, err
		}
		if _, err := m.d.Policy.CanDM(ctx, v.UserID, other, om.State == "active"); err != nil {
			return existing, 0, err
		}
		return existing, http.StatusOK, nil
	}
	if !db.IsNoRows(err) {
		return existing, 0, err
	}
	mode, err := m.d.Policy.CanDM(ctx, v.UserID, other, false)
	if err != nil {
		return convRow{}, 0, err
	}
	if _, err := m.d.Limiter.Check(ctx, "dm_new_conversation", v.UserID, false); err != nil {
		return convRow{}, 0, err
	}
	if mode == policy.DMRequest {
		if _, err := m.d.Limiter.Check(ctx, "dm_request", v.UserID, false); err != nil {
			return convRow{}, 0, err
		}
	}
	id := ids.New(ids.Conversation)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO conversations (id, kind, direct_key, created_by, member_count)
			VALUES ($1, 'direct', $2, $3, 2)`, id, key, v.UserID); err != nil {
			return err
		}
		state := "active"
		if mode == policy.DMRequest {
			state = "requested"
		}
		if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, state)
			VALUES ($1, $2, 'member', 'active'), ($1, $3, 'member', $4)`, id, v.UserID, other, state); err != nil {
			return err
		}
		if mode == policy.DMRequest {
			if err := m.createRequest(ctx, tx, id, v.UserID, other); err != nil {
				return err
			}
		}
		return m.emitConv(ctx, tx, v.UserID, id, "created", nil)
	})
	if db.IsUnique(err, "conversations_direct_key_key") {
		// A concurrent create won: return that one.
		c, err := scanConv(m.d.DB.Pool.QueryRow(ctx, `SELECT `+convCols+` FROM conversations WHERE direct_key = $1`, key))
		return c, http.StatusOK, err
	}
	if err != nil {
		return convRow{}, 0, err
	}
	c, err := m.conv(ctx, m.d.DB.Pool, id)
	return c, http.StatusCreated, err
}

func (m *Module) createRequest(ctx context.Context, tx db.Querier, convID, from, to string) error {
	rid := ids.New(ids.MessageRequest)
	if _, err := tx.Exec(ctx, `INSERT INTO message_requests (id, conversation_id, from_user_id, to_user_id) VALUES ($1, $2, $3, $4)
		ON CONFLICT (conversation_id, to_user_id) DO UPDATE SET status = 'pending', responded_at = NULL, from_user_id = $3,
		created_at = now()`, rid, convID, from, to); err != nil {
		return err
	}
	var id string
	if err := tx.QueryRow(ctx, `SELECT id FROM message_requests WHERE conversation_id = $1 AND to_user_id = $2`, convID, to).
		Scan(&id); err != nil {
		return err
	}
	_, err := m.d.Bus.Enqueue(ctx, tx, "webster.dm.message_requested", bus.UserActor(from), map[string]any{
		"request_id": id, "conversation_id": convID, "from_user_id": from, "to_user_id": to})
	return err
}

// dmModes evaluates CanDM for each recipient (any deny fails the whole operation).
func (m *Module) dmModes(ctx context.Context, sender string, recips []string) (map[string]policy.DMMode, error) {
	modes := map[string]policy.DMMode{}
	for _, u := range recips {
		mode, err := m.d.Policy.CanDM(ctx, sender, u, false)
		if err != nil {
			if e := httpx.AsError(err); e != nil {
				return nil, e.WithDetail("user_id", u)
			}
			return nil, err
		}
		modes[u] = mode
	}
	return modes, nil
}

func (m *Module) createGroup(ctx context.Context, v types.Viewer, recips []string, title *string) (convRow, error) {
	if len(recips)+1 > maxMembers {
		return convRow{}, httpx.ErrUnprocessable("quota_exceeded", "A group has at most 64 members.")
	}
	if title != nil {
		t := strings.TrimSpace(*title)
		if t == "" {
			return convRow{}, httpx.ErrInvalidField("/title", "minLength", "The title must not be blank.")
		}
		title = &t
	}
	modes, err := m.dmModes(ctx, v.UserID, recips)
	if err != nil {
		return convRow{}, err
	}
	if _, err := m.d.Limiter.Check(ctx, "dm_new_conversation", v.UserID, false); err != nil {
		return convRow{}, err
	}
	id := ids.New(ids.Conversation)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO conversations (id, kind, title, created_by, member_count)
			VALUES ($1, 'group', $2, $3, $4)`, id, title, v.UserID, len(recips)+1); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, state)
			VALUES ($1, $2, 'owner', 'active')`, id, v.UserID); err != nil {
			return err
		}
		for _, u := range recips {
			state := "active"
			if modes[u] == policy.DMRequest {
				state = "requested"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, state)
				VALUES ($1, $2, 'member', $3)`, id, u, state); err != nil {
				return err
			}
			if state == "requested" {
				if err := m.createRequest(ctx, tx, id, v.UserID, u); err != nil {
					return err
				}
			}
		}
		if _, err := m.systemMessage(ctx, tx, id, map[string]any{"event": "created", "by": v.UserID}); err != nil {
			return err
		}
		return m.emitConv(ctx, tx, v.UserID, id, "created", nil)
	})
	if err != nil {
		return convRow{}, err
	}
	return m.conv(ctx, m.d.DB.Pool, id)
}

func (m *Module) getConversation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	c, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderConv(ctx, c, mem)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dto)
}

func (m *Module) respondConv(w http.ResponseWriter, r *http.Request, convID, viewer string) {
	c, mem, err := m.viewable(r.Context(), convID, viewer, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderConv(r.Context(), c, mem)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dto)
}

// activeMember loads a conversation where the viewer is an active member.
func (m *Module) activeMember(ctx context.Context, convID, viewer string) (convRow, memberRow, error) {
	c, mem, err := m.viewable(ctx, convID, viewer, false)
	if err != nil {
		return c, mem, err
	}
	if mem.State != "active" {
		return c, mem, httpx.ErrForbidden("Accept the message request first.")
	}
	return c, mem, nil
}

func (m *Module) updateConversation(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Title         *string                `json:"title"`
		AvatarAssetID httpx.Optional[string] `json:"avatar_asset_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, mem, err := m.activeMember(ctx, httpx.PathParam(r, "conversationId"), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.Kind != "group" {
		httpx.WriteError(w, r, httpx.ErrForbidden("Direct conversations have no title or avatar."))
		return
	}
	if mem.Role == "member" {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the owner or an admin can change the group."))
		return
	}
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		if t == "" {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/title", "minLength", "The title must not be blank."))
			return
		}
		in.Title = &t
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if in.Title != nil {
			if _, err := tx.Exec(ctx, `UPDATE conversations SET title = $2 WHERE id = $1`, c.ID, *in.Title); err != nil {
				return err
			}
			if _, err := m.systemMessage(ctx, tx, c.ID, map[string]any{"event": "title_changed", "by": v.UserID, "title": *in.Title}); err != nil {
				return err
			}
			if err := m.emitConv(ctx, tx, v.UserID, c.ID, "title", nil); err != nil {
				return err
			}
		}
		if in.AvatarAssetID.Set {
			var aid *string
			if !in.AvatarAssetID.Null {
				a, err := m.media.Get(ctx, in.AvatarAssetID.Value)
				if err != nil || a.OwnerID != v.UserID || a.Kind != "image" {
					return httpx.ErrInvalidField("/avatar_asset_id", "ownership", "The avatar must be one of your image uploads.")
				}
				if err := m.mediaW.Attach(ctx, tx, []string{a.ID}, v.UserID, "message", "message"); err != nil {
					return err
				}
				aid = &a.ID
			}
			if _, err := tx.Exec(ctx, `UPDATE conversations SET avatar_asset_id = $2 WHERE id = $1`, c.ID, aid); err != nil {
				return err
			}
			if err := m.emitConv(ctx, tx, v.UserID, c.ID, "avatar", nil); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondConv(w, r, c.ID, v.UserID)
}

func (m *Module) updateMembership(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Muted      *bool                     `json:"muted"`
		MutedUntil httpx.Optional[time.Time] `json:"muted_until"`
		Archived   *bool                     `json:"archived"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if in.Muted != nil {
			mem.Muted = *in.Muted
			if !*in.Muted {
				mem.MutedUntil = nil
			}
		}
		if in.MutedUntil.Set {
			mem.MutedUntil = in.MutedUntil.Ptr()
			if mem.MutedUntil != nil {
				mem.Muted = true
			}
		}
		if in.Archived != nil {
			mem.Archived = *in.Archived
		}
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET muted = $3, muted_until = $4, archived = $5
			WHERE conversation_id = $1 AND user_id = $2`, c.ID, v.UserID, mem.Muted, mem.MutedUntil, mem.Archived); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.dm.conversation_updated", bus.UserActor(v.UserID), map[string]any{
			"conversation_id": c.ID, "change": "membership", "member_ids": []string{}, "affected_user_ids": []string{v.UserID}})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	n, err := m.unread(ctx, mem)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, ViewerState{Role: mem.Role, State: mem.State, Muted: mem.mutedNow(time.Now()),
		MutedUntil: utcPtr(mem.MutedUntil), Archived: mem.Archived, LastReadMessageID: mem.LastRead, UnreadCount: n})
}

func (m *Module) addMembers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		UserIDs []string `json:"user_ids"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, mem, err := m.activeMember(ctx, httpx.PathParam(r, "conversationId"), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.Kind != "group" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "Members can only be added to group conversations."))
		return
	}
	if mem.Role == "member" {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the owner or an admin can add members."))
		return
	}
	all, err := m.members(ctx, m.d.DB.Pool, c.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	cur := map[string]memberRow{}
	count := 0
	for _, x := range all {
		cur[x.UserID] = x
		if x.State == "active" || x.State == "requested" {
			count++
		}
	}
	var add []string
	for _, u := range in.UserIDs {
		if x, ok := cur[u]; ok && (x.State == "active" || x.State == "requested") {
			continue
		}
		if u != v.UserID {
			add = append(add, u)
		}
	}
	if count+len(add) > maxMembers {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("quota_exceeded", "A group has at most 64 members."))
		return
	}
	if len(add) == 0 {
		m.respondConv(w, r, c.ID, v.UserID)
		return
	}
	modes, err := m.dmModes(ctx, v.UserID, add)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		sysID, err := m.systemMessage(ctx, tx, c.ID, map[string]any{"event": "member_added", "by": v.UserID, "user_ids": add})
		if err != nil {
			return err
		}
		for _, u := range add {
			state := "active"
			if modes[u] == policy.DMRequest {
				state = "requested"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO conversation_members (conversation_id, user_id, role, state, visible_from_message_id)
				VALUES ($1, $2, 'member', $3, $4)
				ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'member', state = $3, left_at = NULL,
				joined_at = now(), visible_from_message_id = $4, last_read_message_id = NULL, archived = false`,
				c.ID, u, state, sysID); err != nil {
				return err
			}
			if state == "requested" {
				if err := m.createRequest(ctx, tx, c.ID, v.UserID, u); err != nil {
					return err
				}
			}
		}
		if err := m.recount(ctx, tx, c.ID); err != nil {
			return err
		}
		return m.emitConv(ctx, tx, v.UserID, c.ID, "members", add)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondConv(w, r, c.ID, v.UserID)
}

func (m *Module) removeMember(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	target := httpx.PathParam(r, "userId")
	c, mem, err := m.activeMember(ctx, httpx.PathParam(r, "conversationId"), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.Kind != "group" {
		httpx.WriteError(w, r, httpx.ErrForbidden("Members cannot be removed from direct conversations."))
		return
	}
	if target == v.UserID {
		if err := m.leaveGroup(ctx, v.UserID, c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		httpx.NoContent(w)
		return
	}
	tm, ok, err := m.member(ctx, m.d.DB.Pool, c.ID, target)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok || (tm.State != "active" && tm.State != "requested") {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	rank := map[string]int{"member": 0, "admin": 1, "owner": 2}
	if mem.Role == "member" || rank[tm.Role] >= rank[mem.Role] {
		httpx.WriteError(w, r, httpx.ErrForbidden("You cannot remove this member."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET state = 'removed', left_at = now()
			WHERE conversation_id = $1 AND user_id = $2`, c.ID, target); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE message_requests SET status = 'declined', responded_at = now()
			WHERE conversation_id = $1 AND to_user_id = $2 AND status = 'pending'`, c.ID, target); err != nil {
			return err
		}
		if err := m.recount(ctx, tx, c.ID); err != nil {
			return err
		}
		if _, err := m.systemMessage(ctx, tx, c.ID, map[string]any{"event": "member_removed", "by": v.UserID, "user_ids": []string{target}}); err != nil {
			return err
		}
		return m.emitConv(ctx, tx, v.UserID, c.ID, "removed", []string{target})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) leave(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	c, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if c.Kind != "group" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "Direct conversations cannot be left; archive them instead."))
		return
	}
	_ = mem
	if err := m.leaveGroup(ctx, v.UserID, c); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// leaveGroup marks the member left and hands ownership to the oldest admin, else the oldest member (§4.7).
func (m *Module) leaveGroup(ctx context.Context, userID string, c convRow) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var role string
		if err := tx.QueryRow(ctx, `UPDATE conversation_members SET state = 'left', left_at = now()
			WHERE conversation_id = $1 AND user_id = $2 RETURNING role`, c.ID, userID).Scan(&role); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE message_requests SET status = 'declined', responded_at = now()
			WHERE conversation_id = $1 AND to_user_id = $2 AND status = 'pending'`, c.ID, userID); err != nil {
			return err
		}
		if role == "owner" {
			if _, err := tx.Exec(ctx, `UPDATE conversation_members SET role = 'owner' WHERE conversation_id = $1 AND user_id = (
				SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND state = 'active'
				ORDER BY (role = 'admin') DESC, joined_at, user_id LIMIT 1)`, c.ID); err != nil {
				return err
			}
		}
		if err := m.recount(ctx, tx, c.ID); err != nil {
			return err
		}
		if _, err := m.systemMessage(ctx, tx, c.ID, map[string]any{"event": "member_left", "user_ids": []string{userID}}); err != nil {
			return err
		}
		return m.emitConv(ctx, tx, userID, c.ID, "left", []string{userID})
	})
}

// ---------------------------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------------------------

type afterKey struct {
	After string `json:"a,omitempty"`
	ID    string `json:"id"`
}

func (m *Module) listMessages(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	_, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	asc := false
	cursorID := ""
	if a := r.URL.Query().Get("after"); a != "" {
		asc, cursorID = true, a
	}
	if p.Cursor != "" {
		var k afterKey
		if err := httpx.DecodeCursor("listMessages", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		cursorID, asc = k.ID, k.After != ""
	}
	var items []MessageDTO
	next := ""
	for round := 0; round < 5 && len(items) < p.Limit; round++ {
		q := `SELECT ` + msgCols + ` FROM messages WHERE conversation_id = $1 AND id >= coalesce($2, '')
			AND ($3 = '' OR id < $3) ORDER BY id DESC LIMIT $4`
		if asc {
			q = `SELECT ` + msgCols + ` FROM messages WHERE conversation_id = $1 AND id >= coalesce($2, '')
				AND id > $3 ORDER BY id ASC LIMIT $4`
		}
		rows, err := collectMsgs(m.d.DB.Pool.Query(ctx, q, mem.ConversationID, mem.VisibleFrom, cursorID, p.Limit+1))
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		more := len(rows) > p.Limit
		if more {
			rows = rows[:p.Limit]
		}
		if len(rows) > 0 {
			cursorID = rows[len(rows)-1].ID
		}
		dtos, err := m.render(ctx, v.UserID, rows, true)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		for _, d := range dtos {
			if len(items) < p.Limit {
				items = append(items, d)
			}
		}
		next = ""
		if !more {
			break
		}
		k := afterKey{ID: cursorID}
		if asc {
			k.After = "1"
		}
		next = httpx.EncodeCursor("listMessages", k)
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) sendMessage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in messageIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := validateMessage(&in, ""); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, created, err := m.send(ctx, v, httpx.PathParam(r, "conversationId"), in)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, dto)
}

var errDuplicate = errors.New("duplicate client id")

// send stores a message from v (validated input) and emits dm.message_created. created=false when client_id was
// already used in this conversation (the original is returned).
func (m *Module) send(ctx context.Context, v types.Viewer, convID string, in messageIn) (MessageDTO, bool, error) {
	c, mem, err := m.activeMember(ctx, convID, v.UserID)
	if err != nil {
		return MessageDTO{}, false, err
	}
	if dup, err := m.byClientID(ctx, c.ID, v.UserID, in.ClientID); err != nil || dup != nil {
		if dup != nil {
			return *dup, false, nil
		}
		return MessageDTO{}, false, err
	}
	if o := otherOf(c, v.UserID); o != "" {
		om, _, err := m.member(ctx, m.d.DB.Pool, c.ID, o)
		if err != nil {
			return MessageDTO{}, false, err
		}
		if _, err := m.d.Policy.CanDM(ctx, v.UserID, o, om.State == "active"); err != nil {
			return MessageDTO{}, false, err
		}
	}
	if in.ReplyToID != nil {
		rt, err := m.message(ctx, m.d.DB.Pool, *in.ReplyToID)
		if err != nil || rt.ConvID != c.ID || !mem.sees(rt.ID) {
			return MessageDTO{}, false, httpx.ErrInvalidField("/reply_to_id", "exists", "Unknown message in this conversation.")
		}
	}
	var shareType, shareID *string
	var shareData []byte
	if in.Kind == "site_share" {
		t, ok, err := m.shares.ResolveShare(ctx, v, in.Share.TargetType, in.Share.TargetID)
		if err != nil {
			return MessageDTO{}, false, err
		}
		if !ok || !t.Available {
			return MessageDTO{}, false, httpx.ErrUnprocessable("not_supported", "This content cannot be shared.").
				WithDetail("target_id", in.Share.TargetID)
		}
		shareType, shareID = &in.Share.TargetType, &in.Share.TargetID
		shareData, _ = json.Marshal(shareSnapshot{Title: t.Title, Description: t.Description, ImageAssetID: t.ImageAssetID,
			OwnerID: t.OwnerID, URL: t.URL})
	}
	var attach []string
	if in.Kind == "attachment" {
		seen := map[string]bool{}
		for _, id := range in.AttachmentIDs {
			if seen[id] {
				continue
			}
			seen[id] = true
			a, err := m.media.Get(ctx, id)
			if err != nil || a.OwnerID != v.UserID || (a.Kind != "image" && a.Kind != "video" && a.Kind != "audio") ||
				(a.Purpose != "message" && a.Scope != "message") {
				return MessageDTO{}, false, httpx.ErrInvalidField("/attachment_ids", "ownership",
					"Every attachment must be one of your uploads with purpose message.")
			}
			attach = append(attach, id)
		}
	}
	id := ids.New(ids.Message)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO messages (id, conversation_id, sender_id, kind, body, share_type, share_id,
			share_data, reply_to_id, client_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			id, c.ID, v.UserID, in.Kind, in.Body, shareType, shareID, shareData, in.ReplyToID, in.ClientID)
		if db.IsUnique(err, "messages_client_id") {
			return errDuplicate
		}
		if err != nil {
			return err
		}
		if len(attach) > 0 {
			if err := m.mediaW.Attach(ctx, tx, attach, v.UserID, "message", "message"); err != nil {
				return err
			}
			for i, a := range attach {
				if _, err := tx.Exec(ctx, `INSERT INTO message_attachments (message_id, position, asset_id) VALUES ($1, $2, $3)`,
					id, i, a); err != nil {
					return err
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE conversations SET last_message_id = $2, last_message_at = now() WHERE id = $1`,
			c.ID, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET last_read_message_id = $3, last_read_at = now()
			WHERE conversation_id = $1 AND user_id = $2`, c.ID, v.UserID, id); err != nil {
			return err
		}
		active, err := m.activeIDs(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.message_created", bus.UserActor(v.UserID), map[string]any{
			"message_id": id, "conversation_id": c.ID, "sender_id": v.UserID, "kind": in.Kind, "member_ids": active})
		return err
	})
	if errors.Is(err, errDuplicate) {
		dup, err := m.byClientID(ctx, c.ID, v.UserID, in.ClientID)
		if err != nil || dup == nil {
			return MessageDTO{}, false, err
		}
		return *dup, false, nil
	}
	if err != nil {
		return MessageDTO{}, false, err
	}
	r, err := m.message(ctx, m.d.DB.Pool, id)
	if err != nil {
		return MessageDTO{}, false, err
	}
	dtos, err := m.render(ctx, v.UserID, []msgRow{r}, false)
	if err != nil {
		return MessageDTO{}, false, err
	}
	return dtos[0], true, nil
}

func (m *Module) byClientID(ctx context.Context, convID, sender, clientID string) (*MessageDTO, error) {
	r, err := scanMsg(m.d.DB.Pool.QueryRow(ctx, `SELECT `+msgCols+` FROM messages WHERE conversation_id = $1
		AND sender_id = $2 AND client_id = $3`, convID, sender, clientID))
	if db.IsNoRows(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dtos, err := m.render(ctx, sender, []msgRow{r}, false)
	if err != nil {
		return nil, err
	}
	return &dtos[0], nil
}

func (m *Module) deleteMessage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	c, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	msg, err := m.message(ctx, m.d.DB.Pool, httpx.PathParam(r, "messageId"))
	if err != nil || msg.ConvID != c.ID || !mem.sees(msg.ID) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if msg.SenderID == nil || *msg.SenderID != v.UserID {
		httpx.WriteError(w, r, httpx.ErrForbidden("You can only delete your own messages."))
		return
	}
	if msg.DeletedAt != nil {
		httpx.NoContent(w)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		var at time.Time
		// Tombstone: personal content is cleared at once (D-7.2).
		if err := tx.QueryRow(ctx, `UPDATE messages SET deleted_at = now(), body = NULL, share_data = NULL,
			share_type = NULL, share_id = NULL WHERE id = $1 RETURNING deleted_at`, msg.ID).Scan(&at); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM message_attachments WHERE message_id = $1`, msg.ID); err != nil {
			return err
		}
		active, err := m.activeIDs(ctx, tx, c.ID)
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.message_deleted", bus.UserActor(v.UserID), map[string]any{
			"message_id": msg.ID, "conversation_id": c.ID, "member_ids": active, "deleted_at": at.UTC()})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) markRead(w http.ResponseWriter, r *http.Request) {
	var in struct {
		MessageID string `json:"message_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.markReadAt(r.Context(), httpx.ViewerFrom(r).UserID, httpx.PathParam(r, "conversationId"), in.MessageID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// markReadAt moves last_read_message_id forward only (EV-12.6) and emits dm.read when it moved.
func (m *Module) markReadAt(ctx context.Context, viewer, convID, messageID string) error {
	c, mem, err := m.viewable(ctx, convID, viewer, false)
	if err != nil {
		return err
	}
	msg, err := m.message(ctx, m.d.DB.Pool, messageID)
	if err != nil || msg.ConvID != c.ID || !mem.sees(msg.ID) {
		return httpx.ErrNotFound()
	}
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE conversation_members SET last_read_message_id = $3, last_read_at = now()
			WHERE conversation_id = $1 AND user_id = $2 AND (last_read_message_id IS NULL OR last_read_message_id < $3)`,
			c.ID, viewer, msg.ID)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.read", bus.UserActor(viewer), map[string]any{
			"conversation_id": c.ID, "user_id": viewer, "message_id": msg.ID})
		return err
	})
}

func (m *Module) reportMessage(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Reason         string `json:"reason"`
		Details        string `json:"details"`
		IncludeContext *int   `json:"include_context_messages"`
		BlockUser      bool   `json:"block_user"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	c, mem, err := m.viewable(ctx, httpx.PathParam(r, "conversationId"), v.UserID, false)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	msg, err := m.message(ctx, m.d.DB.Pool, httpx.PathParam(r, "messageId"))
	if err != nil || msg.ConvID != c.ID || !mem.sees(msg.ID) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if msg.SenderID == nil || *msg.SenderID == v.UserID {
		httpx.WriteError(w, r, httpx.ErrConflict("You cannot report this message."))
		return
	}
	n := 5
	if in.IncludeContext != nil {
		n = *in.IncludeContext
	}
	rep, err := m.reports.Create(context.WithValue(ctx, contextCountKey{}, n), v, moderation.CreateReport{
		TargetType: "message", TargetID: msg.ID, Reason: in.Reason, Details: in.Details, BlockUser: in.BlockUser})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, rep)
}

// ---------------------------------------------------------------------------------------------------------------
// Message requests
// ---------------------------------------------------------------------------------------------------------------

type requestDTO struct {
	ID             string            `json:"id"`
	ConversationID string            `json:"conversation_id"`
	From           types.UserSummary `json:"from"`
	Preview        *MessageDTO       `json:"preview"`
	Status         string            `json:"status"`
	CreatedAt      time.Time         `json:"created_at"`
}

func (m *Module) listRequests(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var after *httpx.TimeKey
	if p.Cursor != "" {
		after = &httpx.TimeKey{}
		if err := httpx.DecodeCursor("listMessageRequests", p.Cursor, after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var at any
	aid := ""
	if after != nil {
		at, aid = after.T, after.ID
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT mr.id, mr.conversation_id, mr.from_user_id, mr.status, mr.created_at
		FROM message_requests mr JOIN conversation_members cm ON cm.conversation_id = mr.conversation_id
		  AND cm.user_id = mr.to_user_id AND cm.state = 'requested'
		WHERE mr.to_user_id = $1 AND mr.status = 'pending' AND ($2::timestamptz IS NULL OR (mr.created_at, mr.id) < ($2, $3))
		ORDER BY mr.created_at DESC, mr.id DESC LIMIT $4`, v.UserID, at, aid, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	type row struct {
		id, conv, from, status string
		at                     time.Time
	}
	var list []row
	for rows.Next() {
		var x row
		if err := rows.Scan(&x.id, &x.conv, &x.from, &x.status, &x.at); err != nil {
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
		next = httpx.EncodeCursor("listMessageRequests", httpx.TimeKey{T: last.at, ID: last.id})
	}
	var from []string
	for _, x := range list {
		from = append(from, x.from)
	}
	vis, err := m.visibleUsers(ctx, v.UserID, from)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	sums, err := m.users.SummaryDTOs(ctx, from, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	items := []requestDTO{}
	for _, x := range list {
		s, ok := sums[x.from]
		if !vis[x.from] || !ok {
			continue
		}
		mem, _, err := m.member(ctx, m.d.DB.Pool, x.conv, v.UserID)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		prev, err := m.lastVisible(ctx, mem)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		items = append(items, requestDTO{ID: x.id, ConversationID: x.conv, From: s, Preview: prev, Status: x.status,
			CreatedAt: x.at.UTC()})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) loadRequest(ctx context.Context, id, viewer string) (convID, status string, err error) {
	var to string
	err = m.d.DB.Pool.QueryRow(ctx, `SELECT conversation_id, to_user_id, status FROM message_requests WHERE id = $1`, id).
		Scan(&convID, &to, &status)
	if db.IsNoRows(err) || (err == nil && to != viewer) {
		return "", "", httpx.ErrNotFound()
	}
	if err != nil {
		return "", "", err
	}
	if status != "pending" {
		return convID, status, httpx.ErrConflict("This request was already answered.")
	}
	return convID, status, nil
}

func (m *Module) acceptRequest(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	id := httpx.PathParam(r, "messageRequestId")
	convID, _, err := m.loadRequest(ctx, id, v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE message_requests SET status = 'accepted', responded_at = now()
			WHERE id = $1 AND status = 'pending'`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.ErrConflict("This request was already answered.")
		}
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET state = 'active'
			WHERE conversation_id = $1 AND user_id = $2 AND state = 'requested'`, convID, v.UserID); err != nil {
			return err
		}
		return m.emitConv(ctx, tx, v.UserID, convID, "request_accepted", []string{v.UserID})
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondConv(w, r, convID, v.UserID)
}

func (m *Module) declineRequest(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	id := httpx.PathParam(r, "messageRequestId")
	convID, _, err := m.loadRequest(ctx, id, v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE message_requests SET status = 'declined', responded_at = now()
			WHERE id = $1 AND status = 'pending'`, id)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return httpx.ErrConflict("This request was already answered.")
		}
		// The recipient's membership leaves (hidden from them); the sender is not told (§4.7).
		if _, err := tx.Exec(ctx, `UPDATE conversation_members SET state = 'left', left_at = now()
			WHERE conversation_id = $1 AND user_id = $2 AND state = 'requested'`, convID, v.UserID); err != nil {
			return err
		}
		if err := m.recount(ctx, tx, convID); err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.dm.conversation_updated", bus.UserActor(v.UserID), map[string]any{
			"conversation_id": convID, "change": "left", "member_ids": []string{}, "affected_user_ids": []string{v.UserID}})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

// ---------------------------------------------------------------------------------------------------------------
// Share via DM
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) shareViaDm(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		TargetType      string   `json:"target_type"`
		TargetID        string   `json:"target_id"`
		UserIDs         []string `json:"user_ids"`
		ConversationIDs []string `json:"conversation_ids"`
		Body            *string  `json:"body"`
		ClientID        string   `json:"client_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if len(in.UserIDs)+len(in.ConversationIDs) == 0 {
		httpx.WriteError(w, r, httpx.ErrInvalidField("/user_ids", "required", "Choose at least one recipient."))
		return
	}
	msg := messageIn{ClientID: in.ClientID, Kind: "site_share", Body: in.Body}
	msg.Share = &struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
	}{in.TargetType, in.TargetID}
	if err := validateMessage(&msg, ""); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	t, ok, err := m.shares.ResolveShare(ctx, v, in.TargetType, in.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok || !t.Available {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This content cannot be shared."))
		return
	}
	// Validate every target first so a denied recipient does not leave a partial share behind.
	for _, u := range in.UserIDs {
		if u == v.UserID {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/user_ids", "self", "You cannot share with yourself."))
			return
		}
		if _, err := m.d.Policy.CanDM(ctx, v.UserID, u, m.hasActiveDirect(ctx, v.UserID, u)); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	for _, c := range in.ConversationIDs {
		if _, _, err := m.activeMember(ctx, c, v.UserID); err != nil {
			if httpx.IsCode(err, "not_found") {
				err = httpx.ErrInvalidField("/conversation_ids", "exists", "Unknown conversation.")
			}
			httpx.WriteError(w, r, err)
			return
		}
	}
	targets := append([]string(nil), in.ConversationIDs...)
	for _, u := range in.UserIDs {
		c, _, err := m.openDirect(ctx, v, u)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		targets = append(targets, c.ID)
	}
	out := []MessageDTO{}
	seen := map[string]bool{}
	for _, c := range targets {
		if seen[c] {
			continue
		}
		seen[c] = true
		dto, _, err := m.send(ctx, v, c, msg)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		out = append(out, dto)
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"messages": out})
}

func (m *Module) hasActiveDirect(ctx context.Context, me, other string) bool {
	var ok bool
	_ = m.d.DB.Pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM conversations c JOIN conversation_members cm
		ON cm.conversation_id = c.id AND cm.user_id = $2 AND cm.state = 'active' WHERE c.direct_key = $1)`,
		directKey(me, other), other).Scan(&ok)
	return ok
}
