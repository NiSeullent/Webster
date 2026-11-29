package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/types"
)

func (m *Module) listNotifications(w http.ResponseWriter, r *http.Request) {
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
		if err := httpx.DecodeCursor("listNotifications", p.Cursor, after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	q := r.URL.Query()
	category := q.Get("category")
	unreadOnly := q.Get("unread_only") == "true"
	var items []NotificationDTO
	next := ""
	for round := 0; round < 5 && len(items) < p.Limit; round++ {
		var at any
		aid := ""
		if after != nil {
			at, aid = after.T, after.ID
		}
		rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+ntfCols+` FROM notifications WHERE recipient_id = $1
			AND ($2 = '' OR category = $2) AND (NOT $3 OR read_at IS NULL)
			AND ($4::timestamptz IS NULL OR (updated_at, id) < ($4, $5))
			ORDER BY updated_at DESC, id DESC LIMIT $6`, v.UserID, category, unreadOnly, at, aid, p.Limit+1)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		var list []ntfRow
		for rows.Next() {
			n, err := scanNtf(rows)
			if err != nil {
				rows.Close()
				httpx.WriteError(w, r, err)
				return
			}
			list = append(list, n)
		}
		rows.Close()
		more := len(list) > p.Limit
		if more {
			list = list[:p.Limit]
		}
		if len(list) > 0 {
			last := list[len(list)-1]
			after = &httpx.TimeKey{T: last.UpdatedAt, ID: last.ID}
		}
		out, err := m.render(ctx, v.UserID, list)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		for _, n := range out {
			if len(items) < p.Limit {
				items = append(items, n)
			}
		}
		next = ""
		if !more {
			break
		}
		next = httpx.EncodeCursor("listNotifications", after)
	}
	// Listing marks the returned items as seen, not read.
	var unseen []string
	for _, n := range items {
		if n.SeenAt == nil {
			unseen = append(unseen, n.ID)
		}
	}
	if len(unseen) > 0 {
		if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE notifications SET seen_at = now() WHERE id = ANY($1) AND seen_at IS NULL`,
			unseen); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func (m *Module) unreadCount(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	by := map[string]int{}
	for c := range categories {
		by[c] = 0
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT category, count(*) FROM notifications WHERE recipient_id = $1
		AND read_at IS NULL GROUP BY category`, v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	total := 0
	for rows.Next() {
		var c string
		var n int
		if err := rows.Scan(&c, &n); err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		by[c] = n
		total += n
	}
	rows.Close()
	convs := 0
	if m.convs != nil {
		if convs, err = m.convs.UnreadConversations(ctx, v.UserID); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"count": total, "by_category": by, "unread_conversations": convs})
}

func (m *Module) markRead(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	tag, err := m.d.DB.Pool.Exec(ctx, `UPDATE notifications SET read_at = coalesce(read_at, now()), seen_at = coalesce(seen_at, now())
		WHERE id = $1 AND recipient_id = $2`, httpx.PathParam(r, "notificationId"), v.UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	httpx.NoContent(w)
}

func (m *Module) markAllRead(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Before   *time.Time `json:"before"`
		Category *string    `json:"category"`
	}
	if r.ContentLength != 0 {
		if err := httpx.Decode(r, &in); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	cat := ""
	if in.Category != nil {
		cat = *in.Category
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE notifications SET read_at = now(), seen_at = coalesce(seen_at, now())
		WHERE recipient_id = $1 AND read_at IS NULL AND ($2 = '' OR category = $2)
		AND ($3::timestamptz IS NULL OR updated_at <= $3)`, v.UserID, cat, in.Before); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

type channelSwitches struct {
	InApp bool `json:"in_app"`
	Push  bool `json:"push"`
	Email bool `json:"email"`
}

type quietHours struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

type settingsDTO struct {
	PushEnabled  bool                       `json:"push_enabled"`
	EmailEnabled bool                       `json:"email_enabled"`
	QuietHours   *quietHours                `json:"quiet_hours"`
	Categories   map[string]channelSwitches `json:"categories"`
}

func (m *Module) settings(ctx context.Context, userID string) (settingsDTO, error) {
	s := settingsDTO{PushEnabled: true, Categories: map[string]channelSwitches{}}
	for c := range categories {
		s.Categories[c] = channelSwitches{InApp: true, Push: true}
	}
	var qs, qe *string
	err := m.d.DB.Pool.QueryRow(ctx, `SELECT push_enabled, email_enabled, to_char(quiet_hours_start, 'HH24:MI'),
		to_char(quiet_hours_end, 'HH24:MI') FROM notification_settings WHERE user_id = $1`, userID).
		Scan(&s.PushEnabled, &s.EmailEnabled, &qs, &qe)
	if err != nil && err != pgx.ErrNoRows {
		return s, err
	}
	if qs != nil && qe != nil {
		s.QuietHours = &quietHours{Start: *qs, End: *qe}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT category, in_app, push, email FROM notification_category_settings
		WHERE user_id = $1`, userID)
	if err != nil {
		return s, err
	}
	defer rows.Close()
	for rows.Next() {
		var c string
		var sw channelSwitches
		if err := rows.Scan(&c, &sw.InApp, &sw.Push, &sw.Email); err != nil {
			return s, err
		}
		s.Categories[c] = sw
	}
	return s, rows.Err()
}

func (m *Module) getSettings(w http.ResponseWriter, r *http.Request) {
	s, err := m.settings(r.Context(), httpx.ViewerFrom(r).UserID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, s)
}

func (m *Module) updateSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in settingsDTO
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var qs, qe *string
	if in.QuietHours != nil {
		qs, qe = &in.QuietHours.Start, &in.QuietHours.End
	}
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO notification_settings (user_id, push_enabled, email_enabled, quiet_hours_start,
			quiet_hours_end) VALUES ($1, $2, $3, $4::time, $5::time) ON CONFLICT (user_id) DO UPDATE SET push_enabled = $2,
			email_enabled = $3, quiet_hours_start = $4::time, quiet_hours_end = $5::time`,
			v.UserID, in.PushEnabled, in.EmailEnabled, qs, qe); err != nil {
			return err
		}
		for c, sw := range in.Categories {
			if _, err := tx.Exec(ctx, `INSERT INTO notification_category_settings (user_id, category, in_app, push, email)
				VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, category) DO UPDATE SET in_app = $3, push = $4, email = $5`,
				v.UserID, c, sw.InApp, sw.Push, sw.Email); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.getSettings(w, r)
}

// ---------------------------------------------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------------------------------------------

type activityDTO struct {
	ID         string         `json:"id"`
	Verb       string         `json:"verb"`
	ObjectType string         `json:"object_type"`
	ObjectID   string         `json:"object_id"`
	Site       any            `json:"site"`
	Data       map[string]any `json:"data"`
	CreatedAt  time.Time      `json:"created_at"`
}

func (m *Module) activities(ctx context.Context, userID, verb string, before int64, limit int) ([]activityDTO, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT seq, verb, object_type, object_id, coalesce(site_id, ''), data, created_at
		FROM activities WHERE actor_id = $1 AND ($2 = '' OR verb = $2) AND ($3 = 0 OR seq < $3) ORDER BY seq DESC LIMIT $4`,
		userID, verb, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []activityDTO{}
	var siteOf, want []string
	seen := map[string]bool{}
	for rows.Next() {
		var a activityDTO
		var seq int64
		var data []byte
		var site string
		if err := rows.Scan(&seq, &a.Verb, &a.ObjectType, &a.ObjectID, &site, &data, &a.CreatedAt); err != nil {
			return nil, err
		}
		a.ID = strconv.FormatInt(seq, 10)
		a.Data = map[string]any{}
		_ = json.Unmarshal(data, &a.Data)
		a.CreatedAt = a.CreatedAt.UTC()
		out = append(out, a)
		siteOf = append(siteOf, site)
		if site != "" && !seen[site] {
			seen[site] = true
			want = append(want, site)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	// Activity.site: the site the activity happened on (the site itself, or the site of the comment, page, story,
	// bookmark…), rendered for the actor and only while policy still lets the actor see it.
	if m.siteCards != nil && len(want) > 0 {
		cards, err := m.siteCards.VisibleSiteCards(ctx, types.Viewer{UserID: userID}, want)
		if err != nil {
			return nil, err
		}
		for i := range out {
			if c, ok := cards[siteOf[i]]; ok {
				out[i].Site = c
			}
		}
	}
	return out, nil
}

func (m *Module) listActivity(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var before int64
	if p.Cursor != "" {
		var k struct {
			Seq int64 `json:"s"`
		}
		if err := httpx.DecodeCursor("listMyActivity", p.Cursor, &k); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		before = k.Seq
	}
	list, err := m.activities(ctx, v.UserID, r.URL.Query().Get("verb"), before, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		seq, _ := strconv.ParseInt(list[len(list)-1].ID, 10, 64)
		next = httpx.EncodeCursor("listMyActivity", struct {
			Seq int64 `json:"s"`
		}{seq})
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(list, next))
}
