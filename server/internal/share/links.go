package share

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/redis/go-redis/v9"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/pdata"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

// link is one share_links row.
type link struct {
	Code        string
	TargetType  string
	TargetID    string
	SiteID      *string
	CreatedBy   *string
	Channel     string
	ClickCount  int64
	CreatedAt   time.Time
	ExpiresAt   *time.Time
	DisabledAt  *time.Time
	LastClicked *time.Time
}

func (l link) usable(now time.Time) bool {
	return l.DisabledAt == nil && (l.ExpiresAt == nil || l.ExpiresAt.After(now))
}

type shareLinkDTO struct {
	Code         string    `json:"code"`
	TargetType   string    `json:"target_type"`
	TargetID     string    `json:"target_id"`
	Channel      string    `json:"channel"`
	ShortURL     string    `json:"short_url"`
	CanonicalURL string    `json:"canonical_url"`
	ClickCount   int64     `json:"click_count"`
	CreatedAt    time.Time `json:"created_at"`
}

type shareResolution struct {
	Code         string  `json:"code"`
	TargetType   string  `json:"target_type"`
	TargetID     string  `json:"target_id"`
	CanonicalURL string  `json:"canonical_url"`
	SiteID       *string `json:"site_id"`
	PageSlug     *string `json:"page_slug"`
}

const linkCols = `code, target_type, target_id, site_id, created_by, channel, click_count, created_at, expires_at,
	disabled_at, last_clicked_at`

func scanLink(row pgx.Row) (link, error) {
	var l link
	err := row.Scan(&l.Code, &l.TargetType, &l.TargetID, &l.SiteID, &l.CreatedBy, &l.Channel, &l.ClickCount, &l.CreatedAt,
		&l.ExpiresAt, &l.DisabledAt, &l.LastClicked)
	return l, err
}

func (m *Module) linkByCode(ctx context.Context, code string) (link, error) {
	l, err := scanLink(m.d.DB.Pool.QueryRow(ctx, `SELECT `+linkCols+` FROM share_links WHERE code = $1`, code))
	if db.IsNoRows(err) {
		return l, httpx.ErrNotFound()
	}
	return l, err
}

// targetInfo resolves a share target for the viewer: canonical URL, containing site, page slug, and visibility.
type targetInfo struct {
	Canonical string
	SiteID    string
	PageSlug  string
	Visible   bool
}

func (m *Module) resolveTarget(ctx context.Context, v types.Viewer, targetType, targetID string) (targetInfo, error) {
	var ti targetInfo
	switch targetType {
	case "site":
		ti.SiteID, ti.Canonical = targetID, m.siteURL(targetID, "")
		if _, err := m.loadViewable(ctx, v, targetID); err == nil {
			ti.Visible = true
		} else if !httpx.IsCode(err, "not_found") {
			return ti, err
		}
	case "page":
		p, err := m.sites.PageByID(ctx, targetID)
		if err != nil {
			if httpx.IsCode(err, "not_found") {
				return ti, nil
			}
			return ti, err
		}
		ti.SiteID, ti.PageSlug, ti.Canonical = p.SiteID, p.Slug, m.siteURL(p.SiteID, p.Slug)
		if !p.Present {
			return ti, nil
		}
		if _, err := m.loadViewable(ctx, v, p.SiteID); err == nil {
			ti.Visible = true
		} else if !httpx.IsCode(err, "not_found") {
			return ti, err
		}
	case "story":
		ti.Canonical = m.storyURL(targetID)
		if m.stories == nil {
			return ti, nil
		}
		st, ok, err := m.stories.StoryByID(ctx, targetID)
		if err != nil || !ok {
			return ti, err
		}
		ti.SiteID = st.SiteID
		vs, err := m.loadViewable(ctx, v, st.SiteID)
		if err == nil && vs.Story != nil && vs.Story.ID == st.ID {
			ti.Visible = true
		} else if err != nil && !httpx.IsCode(err, "not_found") {
			return ti, err
		}
	case "profile":
		ti.Canonical = m.origin() + "/u/" + targetID
		if _, err := m.users.Get(ctx, targetID); err != nil {
			if httpx.IsCode(err, "not_found") {
				return ti, nil
			}
			return ti, err
		}
		acc, err := m.d.Policy.CanViewProfile(ctx, v, targetID)
		if err != nil {
			return ti, err
		}
		ti.Visible = acc != policy.ProfileNone
	default: // collection, listing: resolvers registered by their owning modules
		r := m.target(targetType)
		if r == nil {
			return ti, httpx.ErrInvalidField("target_type", "unsupported", "Sharing "+targetType+" links is not available yet.")
		}
		path, visible, err := r.ShareTarget(ctx, v, targetID)
		if err != nil {
			return ti, err
		}
		ti.Canonical, ti.Visible = m.origin()+path, visible
	}
	return ti, nil
}

// targetFor is resolveTarget reduced to (canonical url, visible).
func (m *Module) targetFor(ctx context.Context, v types.Viewer, targetType, targetID string) (string, bool, error) {
	ti, err := m.resolveTarget(ctx, v, targetType, targetID)
	return ti.Canonical, ti.Visible, err
}

const base62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// newCode returns 8 random base62 characters (≈ 47.6 bits; data-model.md D-2: the only unguessable token, and it
// still never grants access).
func newCode() (string, error) {
	var b strings.Builder
	max := big.NewInt(int64(len(base62)))
	for i := 0; i < 8; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b.WriteByte(base62[n.Int64()])
	}
	return b.String(), nil
}

func (m *Module) linkDTO(l link, canonical string, pending int64) shareLinkDTO {
	return shareLinkDTO{Code: l.Code, TargetType: l.TargetType, TargetID: l.TargetID, Channel: l.Channel,
		ShortURL: m.origin() + "/c/" + l.Code, CanonicalURL: canonical, ClickCount: l.ClickCount + pending, CreatedAt: l.CreatedAt.UTC()}
}

// createShareLink creates (or, for the same creator/target/channel, reuses) a short link. The viewer must be able to
// see the target (403 otherwise — the operation declares no 404). Anonymous links have no creator: no reuse, no stats.
func (m *Module) createShareLink(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
		Channel    string `json:"channel"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Channel == "" {
		in.Channel = "link"
	}
	prefix := map[string]string{"site": "sit_", "page": "pag_", "story": "sto_", "profile": "usr_", "collection": "col_", "listing": "lst_"}[in.TargetType]
	if prefix == "" || !validID(in.TargetID, prefix) {
		httpx.WriteError(w, r, httpx.ErrInvalidField("target_id", "pattern", "target_id does not match target_type."))
		return
	}
	ti, err := m.resolveTarget(ctx, v, in.TargetType, in.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ti.Visible {
		httpx.WriteError(w, r, httpx.ErrForbidden("You can’t share this."))
		return
	}
	if !v.Anonymous() {
		existing, err := scanLink(m.d.DB.Pool.QueryRow(ctx, `SELECT `+linkCols+` FROM share_links
			WHERE created_by = $1 AND target_type = $2 AND target_id = $3 AND channel = $4 AND disabled_at IS NULL`,
			v.UserID, in.TargetType, in.TargetID, in.Channel))
		if err == nil && existing.usable(m.d.Clock.Now()) {
			httpx.JSON(w, http.StatusOK, m.linkDTO(existing, ti.Canonical, m.pendingClicks(ctx, existing.Code)))
			return
		}
		if err != nil && !db.IsNoRows(err) {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var siteID *string
	if ti.SiteID != "" && (in.TargetType == "site" || in.TargetType == "page" || in.TargetType == "story") {
		siteID = &ti.SiteID
	}
	var creator *string
	if !v.Anonymous() {
		creator = &v.UserID
	}
	var created link
	for attempt := 0; attempt < 5; attempt++ {
		code, err := newCode()
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
			l, err := scanLink(tx.QueryRow(ctx, `INSERT INTO share_links (code, target_type, target_id, site_id, created_by, channel)
				VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+linkCols, code, in.TargetType, in.TargetID, siteID, creator, in.Channel))
			if err != nil {
				return err
			}
			created = l
			data := map[string]any{"code": code, "target_type": in.TargetType, "target_id": in.TargetID}
			if creator != nil {
				data["created_by"] = *creator
			}
			_, err = m.d.Bus.Enqueue(ctx, tx, "webster.share.link_created", bus.UserActor(v.UserID), data)
			return err
		})
		if err == nil {
			break
		}
		if db.IsUnique(err, "share_links_reuse") && creator != nil {
			// A concurrent request created the same link: return it.
			existing, err2 := scanLink(m.d.DB.Pool.QueryRow(ctx, `SELECT `+linkCols+` FROM share_links
				WHERE created_by = $1 AND target_type = $2 AND target_id = $3 AND channel = $4 AND disabled_at IS NULL`,
				v.UserID, in.TargetType, in.TargetID, in.Channel))
			if err2 != nil {
				httpx.WriteError(w, r, err2)
				return
			}
			httpx.JSON(w, http.StatusOK, m.linkDTO(existing, ti.Canonical, 0))
			return
		}
		if db.IsUnique(err, "share_links_pkey") {
			continue // code collision: draw again
		}
		httpx.WriteError(w, r, err)
		return
	}
	if created.Code == "" {
		httpx.WriteError(w, r, httpx.ErrUnavailable("Could not allocate a code."))
		return
	}
	httpx.JSON(w, http.StatusCreated, m.linkDTO(created, ti.Canonical, 0))
}

// listMyShareLinks: the viewer's links, newest first, with click counts (flushed + still pending in Valkey).
func (m *Module) listMyShareLinks(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	pr, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	args := []any{v.UserID, pr.Limit + 1}
	q := `SELECT ` + linkCols + ` FROM share_links WHERE created_by = $1`
	if pr.Cursor != "" {
		var c httpx.TimeKey
		if err := httpx.DecodeCursor("listMyShareLinks", pr.Cursor, &c); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		args = append(args, c.T, c.ID)
		q += ` AND (created_at, code) < ($3, $4)`
	}
	q += ` ORDER BY created_at DESC, code DESC LIMIT $2`
	rows, err := m.d.DB.Pool.Query(ctx, q, args...)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var list []link
	for rows.Next() {
		l, err := scanLink(rows)
		if err != nil {
			rows.Close()
			httpx.WriteError(w, r, err)
			return
		}
		list = append(list, l)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > pr.Limit {
		last := list[pr.Limit-1]
		next = httpx.EncodeCursor("listMyShareLinks", httpx.TimeKey{T: last.CreatedAt, ID: last.Code})
		list = list[:pr.Limit]
	}
	out := make([]shareLinkDTO, 0, len(list))
	for _, l := range list {
		canon, err := m.Canonical(ctx, l.TargetType, l.TargetID)
		if err != nil {
			canon = m.origin() + "/c/" + l.Code
		}
		out = append(out, m.linkDTO(l, canon, m.pendingClicks(ctx, l.Code)))
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(out, next))
}

// resolveShareLink counts a click and returns the canonical target. Disabled, expired or invisible → 404: a code
// never grants access the viewer would not have otherwise.
func (m *Module) resolveShareLink(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	l, err := m.linkByCode(ctx, httpx.PathParam(r, "code"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !l.usable(m.d.Clock.Now()) {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	ti, err := m.resolveTarget(ctx, v, l.TargetType, l.TargetID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ti.Visible {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	m.countClick(ctx, l.Code, visitorKey(v, httpx.ClientIP(r, m.d.Config.TrustedProxies)))
	out := shareResolution{Code: l.Code, TargetType: l.TargetType, TargetID: l.TargetID, CanonicalURL: ti.Canonical}
	if ti.SiteID != "" {
		out.SiteID = &ti.SiteID
	}
	if ti.PageSlug != "" {
		out.PageSlug = &ti.PageSlug
	}
	httpx.JSON(w, http.StatusOK, out)
}

// visitorKey is a non-reversible per-day visitor token for unique counts (no per-click personal data is stored).
func visitorKey(v types.Viewer, ip string) string {
	id := v.UserID
	if id == "" {
		id = v.AnonID
	}
	if id == "" {
		id = "ip:" + ip
	}
	sum := sha256.Sum256([]byte("share-uv:" + id))
	return hex.EncodeToString(sum[:12])
}

// ---------------------------------------------------------------------------------------------------------------
// Click counters (Valkey, flushed by the share.flush_clicks job)
// ---------------------------------------------------------------------------------------------------------------

func day(t time.Time) string { return t.UTC().Format("2006-01-02") }

func (m *Module) countClick(ctx context.Context, code, visitor string) {
	d := day(m.d.Clock.Now())
	c := m.d.Cache
	pipe := c.TxPipeline()
	pipe.IncrBy(ctx, c.Key("share", "clicks", code, d), 1)
	pipe.PFAdd(ctx, c.Key("share", "uv", code, d), visitor)
	pipe.Expire(ctx, c.Key("share", "uv", code, d), 72*time.Hour)
	pipe.SAdd(ctx, c.Key("share", "dirty"), code+"|"+d)
	if _, err := pipe.Exec(ctx); err != nil {
		// Valkey unavailable: count directly (fail open, data-model.md §4.9 only requires eventual counts).
		m.log.Warn("click counter unavailable, writing through", "err", err)
		_ = m.applyClicks(ctx, code, d, 1, 1)
	}
}

func (m *Module) pendingClicks(ctx context.Context, code string) int64 {
	c := m.d.Cache
	now := m.d.Clock.Now()
	vals, err := c.MGet(ctx, c.Key("share", "clicks", code, day(now)), c.Key("share", "clicks", code, day(now.Add(-24*time.Hour)))).Result()
	if err != nil {
		return 0
	}
	var n int64
	for _, v := range vals {
		if s, ok := v.(string); ok {
			x, _ := strconv.ParseInt(s, 10, 64)
			n += x
		}
	}
	return n
}

func (m *Module) applyClicks(ctx context.Context, code, d string, clicks int64, uv int64) error {
	return m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE share_links SET click_count = click_count + $2, last_clicked_at = now() WHERE code = $1`,
			code, clicks)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return nil // the link is gone (account erased): drop its pending counters instead of failing every flush
		}
		_, err = tx.Exec(ctx, `INSERT INTO share_link_daily (code, day, clicks, unique_visitors) VALUES ($1, $2::date, $3, $4)
			ON CONFLICT (code, day) DO UPDATE SET clicks = share_link_daily.clicks + EXCLUDED.clicks,
			unique_visitors = greatest(share_link_daily.unique_visitors, EXCLUDED.unique_visitors)`, code, d, clicks, uv)
		return err
	})
}

// flushClicks moves the pending counters into share_links.click_count and share_link_daily.
func (m *Module) flushClicks(ctx context.Context) error {
	c := m.d.Cache
	for i := 0; i < 10000; i++ {
		member, err := c.SPop(ctx, c.Key("share", "dirty")).Result()
		if err != nil {
			if errors.Is(err, redis.Nil) {
				return nil
			}
			return err
		}
		code, d, ok := strings.Cut(member, "|")
		if !ok {
			continue
		}
		n, err := c.GetDel(ctx, c.Key("share", "clicks", code, d)).Int64()
		if err != nil && !errors.Is(err, redis.Nil) {
			c.SAdd(ctx, c.Key("share", "dirty"), member)
			return err
		}
		uv, _ := c.PFCount(ctx, c.Key("share", "uv", code, d)).Result()
		if n == 0 && uv == 0 {
			continue
		}
		if err := m.applyClicks(ctx, code, d, n, uv); err != nil {
			c.IncrBy(ctx, c.Key("share", "clicks", code, d), n) // put back
			c.SAdd(ctx, c.Key("share", "dirty"), member)
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// share-cleanup consumer and personal data
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) onCleanup(ctx context.Context, ev bus.Event) error {
	var data struct {
		SiteID  string `json:"site_id"`
		StoryID string `json:"story_id"`
	}
	if err := ev.Decode(&data); err != nil {
		return err
	}
	// The OG caches hold anonymous data only; purge everything for the site's builds / paths.
	m.cards.purge(func(string) bool { return true })
	switch ev.Subject {
	case "webster.site.deleted":
		_, err := m.d.DB.Pool.Exec(ctx, `UPDATE share_links SET disabled_at = now() WHERE site_id = $1 AND disabled_at IS NULL`, data.SiteID)
		return err
	case "webster.story.expired", "webster.story.deleted":
		_, err := m.d.DB.Pool.Exec(ctx, `UPDATE share_links SET disabled_at = now()
			WHERE target_type = 'story' AND target_id = $1 AND disabled_at IS NULL`, data.StoryID)
		return err
	}
	return nil
}

func (m *Module) exportUser(ctx context.Context, userID string, w pdata.ExportWriter) error {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+linkCols+` FROM share_links WHERE created_by = $1 ORDER BY created_at`, userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		l, err := scanLink(rows)
		if err != nil {
			return err
		}
		out = append(out, map[string]any{"code": l.Code, "target_type": l.TargetType, "target_id": l.TargetID,
			"channel": l.Channel, "click_count": l.ClickCount, "created_at": l.CreatedAt, "disabled_at": l.DisabledAt})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return w.WriteJSON("share_links.json", out)
}
