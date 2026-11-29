package dm

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// ---------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------

type convRow struct {
	ID            string
	Kind          string
	DirectKey     *string
	Title         *string
	AvatarAssetID *string
	CreatedBy     *string
	MemberCount   int
	LastMessageID *string
	LastMessageAt *time.Time
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

const convCols = `id, kind, direct_key, title, avatar_asset_id, created_by, member_count, last_message_id, last_message_at,
	created_at, updated_at`

func scanConv(row pgx.Row) (convRow, error) {
	var c convRow
	err := row.Scan(&c.ID, &c.Kind, &c.DirectKey, &c.Title, &c.AvatarAssetID, &c.CreatedBy, &c.MemberCount,
		&c.LastMessageID, &c.LastMessageAt, &c.CreatedAt, &c.UpdatedAt)
	return c, err
}

type memberRow struct {
	ConversationID string
	UserID         string
	Role           string
	State          string
	JoinedAt       time.Time
	LeftAt         *time.Time
	LastRead       *string
	LastReadAt     *time.Time
	Muted          bool
	MutedUntil     *time.Time
	Archived       bool
	VisibleFrom    *string
}

const memberCols = `conversation_id, user_id, role, state, joined_at, left_at, last_read_message_id, last_read_at, muted,
	muted_until, archived, visible_from_message_id`

func scanMember(row pgx.Row) (memberRow, error) {
	var m memberRow
	err := row.Scan(&m.ConversationID, &m.UserID, &m.Role, &m.State, &m.JoinedAt, &m.LeftAt, &m.LastRead, &m.LastReadAt,
		&m.Muted, &m.MutedUntil, &m.Archived, &m.VisibleFrom)
	return m, err
}

// mutedNow reports an effective mute (muted_until in the past ends it).
func (m memberRow) mutedNow(now time.Time) bool {
	return m.Muted && (m.MutedUntil == nil || m.MutedUntil.After(now))
}

// sees reports whether the member's history window includes message id.
func (m memberRow) sees(id string) bool { return m.VisibleFrom == nil || id >= *m.VisibleFrom }

type msgRow struct {
	ID          string
	ConvID      string
	SenderID    *string
	Kind        string
	Body        *string
	ShareType   *string
	ShareID     *string
	ShareData   []byte
	SystemData  []byte
	ReplyTo     *string
	ClientID    *string
	CreatedAt   time.Time
	EditedAt    *time.Time
	DeletedAt   *time.Time
	Attachments []string
}

const msgCols = `id, conversation_id, sender_id, kind, body, share_type, share_id, share_data, system_data, reply_to_id,
	client_id, created_at, edited_at, deleted_at`

func scanMsg(row pgx.Row) (msgRow, error) {
	var m msgRow
	err := row.Scan(&m.ID, &m.ConvID, &m.SenderID, &m.Kind, &m.Body, &m.ShareType, &m.ShareID, &m.ShareData, &m.SystemData,
		&m.ReplyTo, &m.ClientID, &m.CreatedAt, &m.EditedAt, &m.DeletedAt)
	return m, err
}

func collectMsgs(rows pgx.Rows, err error) ([]msgRow, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []msgRow
	for rows.Next() {
		m, err := scanMsg(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func (m *Module) conv(ctx context.Context, q db.Querier, id string) (convRow, error) {
	c, err := scanConv(q.QueryRow(ctx, `SELECT `+convCols+` FROM conversations WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return c, httpx.ErrNotFound()
	}
	return c, err
}

func (m *Module) member(ctx context.Context, q db.Querier, convID, userID string) (memberRow, bool, error) {
	r, err := scanMember(q.QueryRow(ctx, `SELECT `+memberCols+` FROM conversation_members
		WHERE conversation_id = $1 AND user_id = $2`, convID, userID))
	if db.IsNoRows(err) {
		return r, false, nil
	}
	return r, err == nil, err
}

func (m *Module) members(ctx context.Context, q db.Querier, convID string) ([]memberRow, error) {
	rows, err := q.Query(ctx, `SELECT `+memberCols+` FROM conversation_members WHERE conversation_id = $1
		ORDER BY joined_at, user_id`, convID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []memberRow
	for rows.Next() {
		r, err := scanMember(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// activeIDs returns the active member ids of a conversation (event audiences).
func (m *Module) activeIDs(ctx context.Context, q db.Querier, convID string) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND state = 'active'
		ORDER BY user_id`, convID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func (m *Module) message(ctx context.Context, q db.Querier, id string) (msgRow, error) {
	r, err := scanMsg(q.QueryRow(ctx, `SELECT `+msgCols+` FROM messages WHERE id = $1`, id))
	if db.IsNoRows(err) {
		return r, httpx.ErrNotFound()
	}
	return r, err
}

func (m *Module) loadAttachments(ctx context.Context, rows []msgRow) error {
	var idList []string
	for _, r := range rows {
		if r.Kind == "attachment" && r.DeletedAt == nil {
			idList = append(idList, r.ID)
		}
	}
	if len(idList) == 0 {
		return nil
	}
	res, err := m.d.DB.Pool.Query(ctx, `SELECT message_id, asset_id FROM message_attachments WHERE message_id = ANY($1)
		ORDER BY message_id, position`, idList)
	if err != nil {
		return err
	}
	defer res.Close()
	by := map[string][]string{}
	for res.Next() {
		var mid, aid string
		if err := res.Scan(&mid, &aid); err != nil {
			return err
		}
		by[mid] = append(by[mid], aid)
	}
	for i := range rows {
		rows[i].Attachments = by[rows[i].ID]
	}
	return res.Err()
}

// ---------------------------------------------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------------------------------------------

// otherOf returns the counterpart of a direct conversation.
func otherOf(c convRow, me string) string {
	if c.DirectKey == nil {
		return ""
	}
	a, b, _ := strings.Cut(*c.DirectKey, ":")
	if a == me {
		return b
	}
	return a
}

func directKey(a, b string) string {
	if a > b {
		a, b = b, a
	}
	return a + ":" + b
}

// visibleUsers drops users blocked in either direction (and inactive accounts) for the viewer.
func (m *Module) visibleUsers(ctx context.Context, viewer string, idList []string) (map[string]bool, error) {
	return m.d.Policy.VisibleUserIDs(ctx, types.Viewer{UserID: viewer}, idList, policy.SurfaceProfile)
}

// viewable loads a conversation the viewer may open: an active or requested member, and for direct conversations a
// counterpart who is not blocked in either direction (D-5.2). allowLeft also admits left/removed memberships.
func (m *Module) viewable(ctx context.Context, convID, viewer string, allowLeft bool) (convRow, memberRow, error) {
	c, err := m.conv(ctx, m.d.DB.Pool, convID)
	if err != nil {
		return c, memberRow{}, err
	}
	mem, ok, err := m.member(ctx, m.d.DB.Pool, convID, viewer)
	if err != nil {
		return c, mem, err
	}
	if !ok || (!allowLeft && mem.State != "active" && mem.State != "requested") {
		return c, mem, httpx.ErrNotFound()
	}
	if o := otherOf(c, viewer); o != "" && !allowLeft {
		vis, err := m.visibleUsers(ctx, viewer, []string{o})
		if err != nil {
			return c, mem, err
		}
		if !vis[o] {
			return c, mem, httpx.ErrNotFound()
		}
	}
	return c, mem, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------------------------

type shareSnapshot struct {
	Title        string `json:"title"`
	Description  string `json:"description"`
	ImageAssetID string `json:"image_asset_id,omitempty"`
	OwnerID      string `json:"owner_id,omitempty"`
	URL          string `json:"url"`
}

// render renders message rows for viewer. Rows by senders hidden from the viewer are dropped when filter is set.
func (m *Module) render(ctx context.Context, viewer string, rows []msgRow, filter bool) ([]MessageDTO, error) {
	v := types.Viewer{UserID: viewer}
	if err := m.loadAttachments(ctx, rows); err != nil {
		return nil, err
	}
	userIDs := []string{}
	var assetIDs []string
	type shareRes struct {
		t  ShareTarget
		ok bool
	}
	shares := map[string]shareRes{}
	for _, r := range rows {
		if r.SenderID != nil {
			userIDs = append(userIDs, *r.SenderID)
		}
		assetIDs = append(assetIDs, r.Attachments...)
		if r.Kind == "site_share" && r.DeletedAt == nil && r.ShareType != nil && r.ShareID != nil {
			key := *r.ShareType + ":" + *r.ShareID
			if _, done := shares[key]; done {
				continue
			}
			t, ok, err := m.shares.ResolveShare(ctx, v, *r.ShareType, *r.ShareID)
			if err != nil {
				return nil, err
			}
			if !ok {
				var snap shareSnapshot
				_ = json.Unmarshal(r.ShareData, &snap)
				t = ShareTarget{URL: snap.URL}
			}
			shares[key] = shareRes{t: t, ok: ok}
			if t.Available {
				if t.ImageAssetID != "" {
					assetIDs = append(assetIDs, t.ImageAssetID)
				}
				if t.OwnerID != "" {
					userIDs = append(userIDs, t.OwnerID)
				}
			}
		}
	}
	var visible map[string]bool
	if filter {
		var err error
		if visible, err = m.visibleUsers(ctx, viewer, userIDs); err != nil {
			return nil, err
		}
	}
	// Moderation gate (`remove_content` / `hide_content` on a message): a tombstone for everyone but its sender.
	senders := make(map[string]string, len(rows))
	for _, r := range rows {
		if r.SenderID != nil && r.DeletedAt == nil {
			senders[r.ID] = *r.SenderID
		}
	}
	flagged, err := m.d.Policy.HiddenContent(ctx, v, "message", senders)
	if err != nil {
		return nil, err
	}
	sums, err := m.users.SummaryDTOs(ctx, userIDs, v)
	if err != nil {
		return nil, err
	}
	refs, err := m.media.Refs(ctx, assetIDs, v)
	if err != nil {
		return nil, err
	}
	out := make([]MessageDTO, 0, len(rows))
	for _, r := range rows {
		if filter && r.SenderID != nil && !visible[*r.SenderID] {
			continue
		}
		dto := MessageDTO{ID: r.ID, ConversationID: r.ConvID, Kind: r.Kind, ReplyToID: r.ReplyTo, ClientID: r.ClientID,
			CreatedAt: r.CreatedAt.UTC(), EditedAt: utcPtr(r.EditedAt), Deleted: r.DeletedAt != nil || flagged[r.ID],
			Attachments: []types.AssetRef{}}
		if r.SenderID != nil {
			if s, ok := sums[*r.SenderID]; ok {
				dto.Sender = &s
			}
		}
		if r.DeletedAt == nil && !flagged[r.ID] {
			dto.Body = r.Body
			for _, a := range r.Attachments {
				if ref, ok := refs[a]; ok {
					dto.Attachments = append(dto.Attachments, ref)
				}
			}
			if r.Kind == "site_share" && r.ShareType != nil && r.ShareID != nil {
				sr := shares[*r.ShareType+":"+*r.ShareID]
				p := &SharePreview{TargetType: *r.ShareType, TargetID: *r.ShareID, URL: sr.t.URL, Available: sr.t.Available}
				if p.URL == "" {
					p.URL = m.d.Config.PublicURL + "/"
				}
				if sr.t.Available {
					p.Title, p.Description = sr.t.Title, sr.t.Description
					if ref, ok := refs[sr.t.ImageAssetID]; ok {
						p.Image = &ref
					}
					if s, ok := sums[sr.t.OwnerID]; ok {
						p.Owner = &s
					}
				}
				dto.Share = p
			}
		}
		if len(r.SystemData) > 0 {
			_ = json.Unmarshal(r.SystemData, &dto.System)
		}
		out = append(out, dto)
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

// unread counts messages after the read pointer that others sent and that are not deleted.
func (m *Module) unread(ctx context.Context, mem memberRow) (int, error) {
	var n int
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM messages WHERE conversation_id = $1 AND id > coalesce($2, '')
		AND sender_id IS NOT NULL AND sender_id <> $3 AND deleted_at IS NULL AND id >= coalesce($4, '')`,
		mem.ConversationID, mem.LastRead, mem.UserID, mem.VisibleFrom).Scan(&n)
	return n, err
}

// lastVisible returns the newest message the member may see (history window, hidden senders).
func (m *Module) lastVisible(ctx context.Context, mem memberRow) (*MessageDTO, error) {
	rows, err := collectMsgs(m.d.DB.Pool.Query(ctx, `SELECT `+msgCols+` FROM messages WHERE conversation_id = $1
		AND id >= coalesce($2, '') ORDER BY id DESC LIMIT 10`, mem.ConversationID, mem.VisibleFrom))
	if err != nil {
		return nil, err
	}
	dtos, err := m.render(ctx, mem.UserID, rows, true)
	if err != nil || len(dtos) == 0 {
		return nil, err
	}
	return &dtos[0], nil
}

// renderConv renders a conversation for the member mem.
func (m *Module) renderConv(ctx context.Context, c convRow, mem memberRow) (ConversationDTO, error) {
	v := types.Viewer{UserID: mem.UserID}
	all, err := m.members(ctx, m.d.DB.Pool, c.ID)
	if err != nil {
		return ConversationDTO{}, err
	}
	var idList []string
	for _, x := range all {
		if x.State == "active" || x.State == "requested" {
			idList = append(idList, x.UserID)
		}
	}
	vis, err := m.visibleUsers(ctx, mem.UserID, idList)
	if err != nil {
		return ConversationDTO{}, err
	}
	sums, err := m.users.SummaryDTOs(ctx, idList, v)
	if err != nil {
		return ConversationDTO{}, err
	}
	dto := ConversationDTO{ID: c.ID, Kind: c.Kind, Title: c.Title, MemberCount: c.MemberCount, Members: []MemberDTO{},
		CreatedAt: c.CreatedAt.UTC(), UpdatedAt: c.UpdatedAt.UTC()}
	for _, x := range all {
		if (x.State != "active" && x.State != "requested") || (!vis[x.UserID] && x.UserID != mem.UserID) {
			continue
		}
		s, ok := sums[x.UserID]
		if !ok {
			continue
		}
		md := MemberDTO{User: s, Role: x.Role, State: x.State, JoinedAt: x.JoinedAt.UTC(), LastReadMessageID: x.LastRead}
		// Read pointers are shown only when both sides share read receipts (reciprocal, data-model.md §5.5).
		if x.UserID != mem.UserID {
			ok, err := m.receiptsVisible(ctx, mem.UserID, x.UserID)
			if err != nil {
				return dto, err
			}
			if !ok || x.State != "active" {
				md.LastReadMessageID = nil
			}
		}
		dto.Members = append(dto.Members, md)
	}
	if c.AvatarAssetID != nil {
		refs, err := m.media.Refs(ctx, []string{*c.AvatarAssetID}, v)
		if err != nil {
			return dto, err
		}
		if r, ok := refs[*c.AvatarAssetID]; ok {
			dto.Avatar = &r
		}
	}
	if mem.State == "active" || mem.State == "requested" {
		if dto.LastMessage, err = m.lastVisible(ctx, mem); err != nil {
			return dto, err
		}
	}
	n, err := m.unread(ctx, mem)
	if err != nil {
		return dto, err
	}
	dto.Viewer = ViewerState{Role: mem.Role, State: mem.State, Muted: mem.mutedNow(time.Now()), MutedUntil: utcPtr(mem.MutedUntil),
		Archived: mem.Archived, LastReadMessageID: mem.LastRead, UnreadCount: n}
	if mem.State != "active" {
		dto.Viewer.UnreadCount = 0
		if mem.State == "requested" {
			dto.Viewer.UnreadCount = n
		}
	}
	return dto, nil
}

// receiptsVisible: both a and b have show_read_receipts (reciprocal).
func (m *Module) receiptsVisible(ctx context.Context, a, b string) (bool, error) {
	ps, err := m.privacy.GetMany(ctx, []string{a, b})
	if err != nil {
		return false, err
	}
	pa, okA := ps[a]
	pb, okB := ps[b]
	if !okA {
		pa = policy.DefaultPrivacy()
	}
	if !okB {
		pb = policy.DefaultPrivacy()
	}
	return pa.ShowReadReceipts && pb.ShowReadReceipts, nil
}
