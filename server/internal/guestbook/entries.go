package guestbook

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
)

const (
	maxBody   = 500 // data-model.md §4.8, host.ts webster.guestbook.sign (1..500)
	maxPinned = 3
)

type entryRow struct {
	ID          string
	GuestbookID string
	AuthorID    string
	ParentID    *string
	Body        string
	Visibility  string
	Status      string
	PinnedAt    *time.Time
	CreatedAt   time.Time
	EditedAt    *time.Time
	DeletedAt   *time.Time
}

const entryCols = `id, guestbook_id, author_id, parent_id, body, visibility, status, pinned_at, created_at, edited_at, deleted_at`

func scanEntry(row interface{ Scan(...any) error }) (entryRow, error) {
	var e entryRow
	err := row.Scan(&e.ID, &e.GuestbookID, &e.AuthorID, &e.ParentID, &e.Body, &e.Visibility, &e.Status, &e.PinnedAt,
		&e.CreatedAt, &e.EditedAt, &e.DeletedAt)
	return e, err
}

func (m *Module) entry(ctx context.Context, id string) (entryRow, error) {
	e, err := scanEntry(m.d.DB.Pool.QueryRow(ctx, `SELECT `+entryCols+` FROM guestbook_entries WHERE id = $1 AND deleted_at IS NULL`, id))
	if db.IsNoRows(err) {
		return e, httpx.ErrNotFound()
	}
	return e, err
}

func (m *Module) canRead(ctx context.Context, v types.Viewer, ref policy.GuestbookRef, e entryRow) (bool, error) {
	ok, err := m.d.Policy.CanViewGuestbookEntry(ctx, v, ref, e.AuthorID, e.Visibility, e.Status)
	if err != nil || !ok {
		return false, err
	}
	// Moderation gate (`remove_content` / `hide_content` on guestbook_entry): only the author keeps seeing it.
	d, err := m.d.Policy.CanViewContent(ctx, v, "guestbook_entry", e.ID, e.AuthorID)
	return d.Allowed, err
}

// recount maintains guestbooks.entry_count (approved, top-level) and pending_count (D-10).
func recount(ctx context.Context, tx db.Querier, gbID string) error {
	_, err := tx.Exec(ctx, `UPDATE guestbooks SET
		entry_count = (SELECT count(*) FROM guestbook_entries WHERE guestbook_id = $1 AND parent_id IS NULL
			AND deleted_at IS NULL AND status = 'approved'),
		pending_count = (SELECT count(*) FROM guestbook_entries WHERE guestbook_id = $1 AND parent_id IS NULL
			AND deleted_at IS NULL AND status = 'pending') WHERE id = $1`, gbID)
	return err
}

// renderEntries renders top-level entries with their replies for v (rows must already be visibility-checked).
func (m *Module) renderEntries(ctx context.Context, v types.Viewer, rows []entryRow) ([]EntryDTO, error) {
	var idList, authors []string
	for _, e := range rows {
		idList = append(idList, e.ID)
		authors = append(authors, e.AuthorID)
	}
	replies := map[string]entryRow{}
	if len(idList) > 0 {
		res, err := m.d.DB.Pool.Query(ctx, `SELECT `+entryCols+` FROM guestbook_entries WHERE parent_id = ANY($1)
			AND deleted_at IS NULL`, idList)
		if err != nil {
			return nil, err
		}
		for res.Next() {
			r, err := scanEntry(res)
			if err != nil {
				res.Close()
				return nil, err
			}
			if d, err := m.d.Policy.CanViewContent(ctx, v, "guestbook_entry", r.ID, r.AuthorID); err != nil {
				res.Close()
				return nil, err
			} else if !d.Allowed {
				continue
			}
			replies[*r.ParentID] = r
			authors = append(authors, r.AuthorID)
		}
		res.Close()
	}
	sums, err := m.users.SummaryDTOs(ctx, authors, v)
	if err != nil {
		return nil, err
	}
	out := make([]EntryDTO, 0, len(rows))
	for _, e := range rows {
		a, ok := sums[e.AuthorID]
		if !ok {
			continue
		}
		dto := EntryDTO{ID: e.ID, GuestbookID: e.GuestbookID, Author: a, Body: e.Body, Visibility: e.Visibility,
			Status: e.Status, Pinned: e.PinnedAt != nil, CreatedAt: e.CreatedAt.UTC()}
		if e.EditedAt != nil {
			t := e.EditedAt.UTC()
			dto.EditedAt = &t
		}
		if r, ok := replies[e.ID]; ok {
			if ra, ok := sums[r.AuthorID]; ok {
				dto.Reply = &ReplyDTO{ID: r.ID, Author: ra, Body: r.Body, CreatedAt: r.CreatedAt.UTC()}
			}
		}
		out = append(out, dto)
	}
	return out, nil
}

func (m *Module) renderOne(ctx context.Context, v types.Viewer, e entryRow) (EntryDTO, error) {
	out, err := m.renderEntries(ctx, v, []entryRow{e})
	if err != nil {
		return EntryDTO{}, err
	}
	if len(out) == 0 {
		return EntryDTO{}, httpx.ErrNotFound()
	}
	return out[0], nil
}

// EntryForViewer implements Reader.
func (m *Module) EntryForViewer(ctx context.Context, entryID, viewer string) (EntryDTO, error) {
	v := types.Viewer{UserID: viewer}
	e, err := m.entry(ctx, entryID)
	if err != nil {
		return EntryDTO{}, err
	}
	if e.ParentID != nil {
		if e, err = m.entry(ctx, *e.ParentID); err != nil {
			return EntryDTO{}, err
		}
	}
	_, ref, err := m.load(ctx, v, e.GuestbookID)
	if err != nil {
		return EntryDTO{}, err
	}
	ok, err := m.canRead(ctx, v, ref, e)
	if err != nil {
		return EntryDTO{}, err
	}
	if !ok {
		return EntryDTO{}, httpx.ErrNotFound()
	}
	return m.renderOne(ctx, v, e)
}

// ---------------------------------------------------------------------------------------------------------------
// Guestbook endpoints
// ---------------------------------------------------------------------------------------------------------------

type viewerDTO struct {
	IsOwner bool    `json:"is_owner"`
	CanSign bool    `json:"can_sign"`
	Reason  *string `json:"reason"`
}

type guestbookDTO struct {
	ID           string            `json:"id"`
	OwnerType    string            `json:"owner_type"`
	SiteID       *string           `json:"site_id"`
	UserID       *string           `json:"user_id"`
	Owner        types.UserSummary `json:"owner"`
	Moderation   string            `json:"moderation"`
	WhoCanSign   string            `json:"who_can_sign"`
	AllowPrivate bool              `json:"allow_private"`
	Prompt       *string           `json:"prompt"`
	EntryCount   int               `json:"entry_count"`
	PendingCount *int              `json:"pending_count"`
	Viewer       viewerDTO         `json:"viewer"`
}

func (m *Module) renderGB(ctx context.Context, v types.Viewer, g Guestbook, ref policy.GuestbookRef) (guestbookDTO, error) {
	sums, err := m.users.SummaryDTOs(ctx, []string{g.OwnerID}, v)
	if err != nil {
		return guestbookDTO{}, err
	}
	owner, ok := sums[g.OwnerID]
	if !ok {
		return guestbookDTO{}, httpx.ErrNotFound()
	}
	dto := guestbookDTO{ID: g.ID, OwnerType: g.OwnerType, SiteID: g.SiteID, UserID: g.UserID, Owner: owner,
		Moderation: g.Moderation, WhoCanSign: g.WhoCanSign, AllowPrivate: g.AllowPrivate, Prompt: g.Prompt,
		EntryCount: g.EntryCount}
	dto.Viewer.IsOwner = !v.Anonymous() && v.UserID == g.OwnerID
	if dto.Viewer.IsOwner {
		n := g.PendingCount
		dto.PendingCount = &n
	}
	d, err := m.d.Policy.CanSignGuestbook(ctx, v, ref, false)
	if err != nil {
		return dto, err
	}
	dto.Viewer.CanSign = d.Allowed
	if !d.Allowed {
		reason := "audience"
		switch d.Reason {
		case policy.ReasonUnauthenticated:
			reason = "unauthenticated"
		case policy.ReasonClosed:
			reason = "closed"
		case policy.ReasonPrivacyRestricted:
			reason = "privacy"
		case policy.ReasonNotFound, policy.ReasonBlocked:
			if rel, err := m.d.Policy.Relation(ctx, v.UserID, g.OwnerID); err == nil && rel.Blocked() {
				reason = "blocked"
			}
		}
		dto.Viewer.Reason = &reason
	}
	return dto, nil
}

func (m *Module) respondGB(w http.ResponseWriter, r *http.Request, g Guestbook) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	ref, err := m.ref(ctx, g)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	ok, err := m.visible(ctx, v, g, ref)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	dto, err := m.renderGB(ctx, v, g, ref)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dto)
}

func (m *Module) getSiteGuestbook(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	siteID := httpx.PathParam(r, "siteId")
	ref, ok, err := m.sites.SiteRef(ctx, siteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	// The site's own gates apply first, also for profile sites that answer with the user guestbook.
	if d, err := m.d.Policy.CanViewSite(ctx, httpx.ViewerFrom(r), ref); err != nil || !d.Allowed {
		if err == nil {
			err = httpx.ErrNotFound()
		}
		httpx.WriteError(w, r, err)
		return
	}
	g, err := m.ForSite(ctx, siteID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondGB(w, r, g)
}

func (m *Module) getUserGuestbook(w http.ResponseWriter, r *http.Request) {
	g, err := m.ForUser(r.Context(), httpx.PathParam(r, "userId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondGB(w, r, g)
}

func (m *Module) getGuestbook(w http.ResponseWriter, r *http.Request) {
	g, err := m.Get(r.Context(), httpx.PathParam(r, "guestbookId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondGB(w, r, g)
}

// owned loads a visible guestbook and requires the viewer to own it (403 otherwise).
func (m *Module) owned(ctx context.Context, v types.Viewer, id string) (Guestbook, policy.GuestbookRef, error) {
	g, ref, err := m.load(ctx, v, id)
	if err != nil {
		return g, ref, err
	}
	if v.UserID != g.OwnerID {
		return g, ref, httpx.ErrForbidden("Only the guestbook owner can do this.")
	}
	return g, ref, nil
}

func (m *Module) updateSettings(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Moderation   *string                `json:"moderation"`
		WhoCanSign   *string                `json:"who_can_sign"`
		AllowPrivate *bool                  `json:"allow_private"`
		Prompt       httpx.Optional[string] `json:"prompt"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	g, _, err := m.owned(ctx, v, httpx.PathParam(r, "guestbookId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Moderation != nil {
		g.Moderation = *in.Moderation
	}
	if in.WhoCanSign != nil {
		g.WhoCanSign = *in.WhoCanSign
	}
	if in.AllowPrivate != nil {
		g.AllowPrivate = *in.AllowPrivate
	}
	if in.Prompt.Set {
		g.Prompt = in.Prompt.Ptr()
		if g.Prompt != nil {
			p := strings.TrimSpace(*g.Prompt)
			if p == "" {
				g.Prompt = nil
			} else {
				g.Prompt = &p
			}
		}
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE guestbooks SET moderation = $2, who_can_sign = $3, allow_private = $4, prompt = $5
		WHERE id = $1`, g.ID, g.Moderation, g.WhoCanSign, g.AllowPrivate, g.Prompt); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	g, err = m.Get(ctx, g.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.respondGB(w, r, g)
}

// ---------------------------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------------------------

type entryKey struct {
	P  *time.Time `json:"p"`
	T  time.Time  `json:"t"`
	ID string     `json:"id"`
}

func (m *Module) listEntries(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, err := httpx.PageParams(r)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	g, ref, err := m.load(ctx, v, httpx.PathParam(r, "guestbookId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	status := r.URL.Query().Get("status")
	if status == "" {
		status = "approved"
	}
	if status != "approved" && v.UserID != g.OwnerID {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the owner can list pending or rejected entries."))
		return
	}
	var after *entryKey
	if p.Cursor != "" {
		after = &entryKey{}
		if err := httpx.DecodeCursor("listGuestbookEntries", p.Cursor, after); err != nil {
			httpx.WriteError(w, r, err)
			return
		}
	}
	var visible []entryRow
	next := ""
	for round := 0; round < 5 && len(visible) < p.Limit; round++ {
		args := []any{g.ID, status, p.Limit + 1}
		cond := ""
		if after != nil {
			if after.P != nil {
				cond = ` AND (pinned_at < $4 OR (pinned_at = $4 AND (created_at, id) < ($5, $6)) OR pinned_at IS NULL)`
				args = append(args, *after.P, after.T, after.ID)
			} else {
				cond = ` AND pinned_at IS NULL AND (created_at, id) < ($4, $5)`
				args = append(args, after.T, after.ID)
			}
		}
		res, err := m.d.DB.Pool.Query(ctx, `SELECT `+entryCols+` FROM guestbook_entries WHERE guestbook_id = $1
			AND status = $2 AND parent_id IS NULL AND deleted_at IS NULL`+cond+`
			ORDER BY pinned_at DESC NULLS LAST, created_at DESC, id DESC LIMIT $3`, args...)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		var rows []entryRow
		for res.Next() {
			e, err := scanEntry(res)
			if err != nil {
				res.Close()
				httpx.WriteError(w, r, err)
				return
			}
			rows = append(rows, e)
		}
		res.Close()
		more := len(rows) > p.Limit
		if more {
			rows = rows[:p.Limit]
		}
		for _, e := range rows {
			after = &entryKey{P: e.PinnedAt, T: e.CreatedAt, ID: e.ID}
			ok, err := m.canRead(ctx, v, ref, e)
			if err != nil {
				httpx.WriteError(w, r, err)
				return
			}
			if ok && len(visible) < p.Limit {
				visible = append(visible, e)
			}
		}
		next = ""
		if !more {
			break
		}
		next = httpx.EncodeCursor("listGuestbookEntries", after)
	}
	items, err := m.renderEntries(ctx, v, visible)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(items, next))
}

func cleanBody(s string) (string, error) {
	b := strings.TrimSpace(s)
	if b == "" {
		return "", httpx.ErrInvalidField("/body", "minLength", "The message must not be blank.")
	}
	if utf8.RuneCountInString(b) > maxBody {
		return "", httpx.ErrInvalidField("/body", "maxLength", "At most 500 characters.")
	}
	return b, nil
}

func (m *Module) sign(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Body       string  `json:"body"`
		Visibility string  `json:"visibility"`
		ViaSiteID  *string `json:"via_site_id"`
		ViaBuildID *string `json:"via_build_id"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	body, err := cleanBody(in.Body)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Visibility == "" {
		in.Visibility = "public"
	}
	g, ref, err := m.load(ctx, v, httpx.PathParam(r, "guestbookId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	d, err := m.d.Policy.CanSignGuestbook(ctx, v, ref, in.Visibility == "private")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := d.Err(); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	status := "approved"
	if g.Moderation == "approval" && v.UserID != g.OwnerID {
		status = "pending"
	}
	id := ids.New(ids.GuestbookEntry)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO guestbook_entries (id, guestbook_id, author_id, body, visibility, status,
			via_site_id, via_build_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			id, g.ID, v.UserID, body, in.Visibility, status, in.ViaSiteID, in.ViaBuildID); err != nil {
			return err
		}
		if err := recount(ctx, tx, g.ID); err != nil {
			return err
		}
		data := map[string]any{"entry_id": id, "guestbook_id": g.ID, "owner_id": g.OwnerID, "author_id": v.UserID,
			"status": status, "visibility": in.Visibility}
		if g.SiteID != nil {
			data["site_id"] = *g.SiteID
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.guestbook.entry_created", bus.UserActor(v.UserID), data)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	e, err := m.entry(ctx, id)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderOne(ctx, v, e)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, dto)
}

// ownedEntry loads a top-level entry of a guestbook the viewer owns. Entries the owner cannot read (blocked author)
// are not found.
func (m *Module) ownedEntry(ctx context.Context, v types.Viewer, gbID, entryID string) (Guestbook, entryRow, error) {
	g, ref, err := m.load(ctx, v, gbID)
	if err != nil {
		return g, entryRow{}, err
	}
	e, err := m.entry(ctx, entryID)
	if err != nil || e.GuestbookID != g.ID || e.ParentID != nil {
		return g, e, httpx.ErrNotFound()
	}
	ok, err := m.canRead(ctx, v, ref, e)
	if err != nil {
		return g, e, err
	}
	if !ok {
		return g, e, httpx.ErrNotFound()
	}
	if v.UserID != g.OwnerID {
		return g, e, httpx.ErrForbidden("Only the guestbook owner can do this.")
	}
	return g, e, nil
}

func (m *Module) reply(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Body string `json:"body"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	body, err := cleanBody(in.Body)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	g, e, err := m.ownedEntry(ctx, v, httpx.PathParam(r, "guestbookId"), httpx.PathParam(r, "entryId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if e.Status != "approved" {
		httpx.WriteError(w, r, httpx.ErrConflict("Approve the entry before replying."))
		return
	}
	rid := ids.New(ids.GuestbookEntry)
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO guestbook_entries (id, guestbook_id, author_id, parent_id, body, visibility, status)
			VALUES ($1, $2, $3, $4, $5, $6, 'approved')`, rid, g.ID, v.UserID, e.ID, body, e.Visibility)
		if db.IsUnique(err, "guestbook_entries_one_reply") {
			return httpx.ErrConflict("This entry already has a reply.")
		}
		if err != nil {
			return err
		}
		_, err = m.d.Bus.Enqueue(ctx, tx, "webster.guestbook.entry_replied", bus.UserActor(v.UserID), map[string]any{
			"entry_id": e.ID, "reply_id": rid, "guestbook_id": g.ID, "owner_id": g.OwnerID, "author_id": e.AuthorID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderOne(ctx, v, e)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, dto)
}

func (m *Module) pin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	g, e, err := m.ownedEntry(ctx, v, httpx.PathParam(r, "guestbookId"), httpx.PathParam(r, "entryId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if e.PinnedAt != nil {
		httpx.NoContent(w)
		return
	}
	if e.Status != "approved" {
		httpx.WriteError(w, r, httpx.ErrConflict("Only approved entries can be pinned."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		// Serialise pins per guestbook so the limit of 3 holds under concurrency.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM guestbooks WHERE id = $1 FOR UPDATE`, g.ID); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM guestbook_entries WHERE guestbook_id = $1 AND pinned_at IS NOT NULL
			AND deleted_at IS NULL`, g.ID).Scan(&n); err != nil {
			return err
		}
		if n >= maxPinned {
			return httpx.ErrConflict("At most 3 entries can be pinned.")
		}
		_, err := tx.Exec(ctx, `UPDATE guestbook_entries SET pinned_at = now() WHERE id = $1`, e.ID)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) unpin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	_, e, err := m.ownedEntry(ctx, v, httpx.PathParam(r, "guestbookId"), httpx.PathParam(r, "entryId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if _, err := m.d.DB.Pool.Exec(ctx, `UPDATE guestbook_entries SET pinned_at = NULL WHERE id = $1`, e.ID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) deleteEntry(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	g, ref, err := m.load(ctx, v, httpx.PathParam(r, "guestbookId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	e, err := m.entry(ctx, httpx.PathParam(r, "entryId"))
	if err != nil || e.GuestbookID != g.ID {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	top := e
	if e.ParentID != nil {
		if top, err = m.entry(ctx, *e.ParentID); err != nil {
			httpx.WriteError(w, r, httpx.ErrNotFound())
			return
		}
	}
	ok, err := m.canRead(ctx, v, ref, top)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if !ok {
		httpx.WriteError(w, r, httpx.ErrNotFound())
		return
	}
	if v.UserID != g.OwnerID && v.UserID != e.AuthorID {
		httpx.WriteError(w, r, httpx.ErrForbidden("Only the author or the guestbook owner can delete this entry."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		// Soft delete with the body cleared at once (D-7.2); a top-level entry takes its reply along.
		if _, err := tx.Exec(ctx, `UPDATE guestbook_entries SET deleted_at = now(), body = '', pinned_at = NULL
			WHERE (id = $1 OR parent_id = $1) AND deleted_at IS NULL`, e.ID); err != nil {
			return err
		}
		return recount(ctx, tx, g.ID)
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.NoContent(w)
}

func (m *Module) moderate(w http.ResponseWriter, r *http.Request, to string) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	g, e, err := m.ownedEntry(ctx, v, httpx.PathParam(r, "guestbookId"), httpx.PathParam(r, "entryId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if e.Status == to {
		httpx.WriteError(w, r, httpx.ErrConflict("The entry is already "+to+"."))
		return
	}
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE guestbook_entries SET status = $2, moderated_by = $3, moderated_at = now(),
			pinned_at = CASE WHEN $2 = 'approved' THEN pinned_at ELSE NULL END WHERE id = $1`, e.ID, to, v.UserID); err != nil {
			return err
		}
		if err := recount(ctx, tx, g.ID); err != nil {
			return err
		}
		_, err := m.d.Bus.Enqueue(ctx, tx, "webster.guestbook.entry_moderated", bus.UserActor(v.UserID), map[string]any{
			"entry_id": e.ID, "guestbook_id": g.ID, "status": to, "by": v.UserID})
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	e, err = m.entry(ctx, e.ID)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dto, err := m.renderOne(ctx, v, e)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dto)
}

func (m *Module) approve(w http.ResponseWriter, r *http.Request) { m.moderate(w, r, "approved") }
func (m *Module) reject(w http.ResponseWriter, r *http.Request)  { m.moderate(w, r, "rejected") }
