package business

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

// ---------------------------------------------------------------------------------------------------------------
// Inquiries
// ---------------------------------------------------------------------------------------------------------------

type inquiryRow struct {
	ID             string
	BusinessID     string
	UserID         *string
	ProductID      *string
	ServiceID      *string
	Subject        string
	Body           string
	Contact        map[string]any
	Status         string
	ConversationID *string
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

const inquiryCols = `id, business_id, user_id, product_id, service_id, subject, body, contact, status, conversation_id,
	created_at, updated_at`

func scanInquiry(row pgx.Row) (inquiryRow, error) {
	var x inquiryRow
	var contact []byte
	err := row.Scan(&x.ID, &x.BusinessID, &x.UserID, &x.ProductID, &x.ServiceID, &x.Subject, &x.Body, &contact, &x.Status,
		&x.ConversationID, &x.CreatedAt, &x.UpdatedAt)
	if len(contact) > 0 {
		_ = json.Unmarshal(contact, &x.Contact)
	}
	x.CreatedAt, x.UpdatedAt = x.CreatedAt.UTC(), x.UpdatedAt.UTC()
	return x, err
}

type inquiryJSON struct {
	ID             string             `json:"id"`
	BusinessID     string             `json:"business_id"`
	User           *types.UserSummary `json:"user"`
	ProductID      *string            `json:"product_id"`
	ServiceID      *string            `json:"service_id"`
	Subject        string             `json:"subject"`
	Body           string             `json:"body"`
	Contact        map[string]any     `json:"contact"`
	Status         string             `json:"status"`
	ConversationID *string            `json:"conversation_id"`
	CreatedAt      time.Time          `json:"created_at"`
	UpdatedAt      time.Time          `json:"updated_at"`
}

func (m *Module) inquiryDTOs(ctx context.Context, v types.Viewer, list []inquiryRow) ([]inquiryJSON, error) {
	var uids []string
	for _, x := range list {
		if x.UserID != nil {
			uids = append(uids, *x.UserID)
		}
	}
	sm, err := m.summaries(ctx, v, uids...)
	if err != nil {
		return nil, err
	}
	out := make([]inquiryJSON, 0, len(list))
	for _, x := range list {
		j := inquiryJSON{ID: x.ID, BusinessID: x.BusinessID, ProductID: x.ProductID, ServiceID: x.ServiceID, Subject: x.Subject,
			Body: x.Body, Contact: x.Contact, Status: x.Status, ConversationID: x.ConversationID, CreatedAt: x.CreatedAt, UpdatedAt: x.UpdatedAt}
		if x.UserID != nil {
			s := summaryOr(sm, *x.UserID)
			j.User = &s
		}
		out = append(out, j)
	}
	return out, nil
}

type inquiryIn struct {
	Subject   string         `json:"subject"`
	Body      string         `json:"body"`
	ProductID *string        `json:"product_id"`
	ServiceID *string        `json:"service_id"`
	Contact   map[string]any `json:"contact"`
	ViaSiteID *string        `json:"via_site_id"`
}

func (m *Module) createInquiry(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in inquiryIn
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	b, err := m.visibleBusiness(ctx, v, httpx.PathParam(r, "businessId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.transactGate(ctx, v, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.viaSiteGate(ctx, in.ViaSiteID, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.ProductID != nil {
		if p, err := m.GetProduct(ctx, *in.ProductID); err != nil || p.BusinessID != b.ID {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/product_id", "exists", "Unknown product of this business."))
			return
		}
	}
	if in.ServiceID != nil {
		if s, err := m.GetService(ctx, *in.ServiceID); err != nil || s.BusinessID != b.ID {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/service_id", "exists", "Unknown service of this business."))
			return
		}
	}
	var out inquiryRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		id := ids.New(ids.Inquiry)
		if _, err := tx.Exec(ctx, `INSERT INTO inquiries (id, business_id, user_id, product_id, service_id, via_site_id,
			subject, body, contact) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, id, b.ID, v.UserID, in.ProductID, in.ServiceID,
			in.ViaSiteID, in.Subject, in.Body, jsonOrNil(in.Contact)); err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.inquiry_created", bus.UserActor(v.UserID),
			map[string]any{"inquiry_id": id, "business_id": b.ID, "seller_id": b.OwnerID, "user_id": v.UserID}); err != nil {
			return err
		}
		var err error
		out, err = scanInquiry(tx.QueryRow(ctx, `SELECT `+inquiryCols+` FROM inquiries WHERE id = $1`, id))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.inquiryDTOs(ctx, v, []inquiryRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, dtos[0])
}

func (m *Module) listBusinessInquiries(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	b, err := m.myBusiness(ctx, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	p, k, err := timePage(r, "listBusinessInquiries")
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+inquiryCols+` FROM inquiries WHERE business_id = $1
		AND ($2 = '' OR status = $2) AND ($3 = '' OR (created_at, id) < ($4, $3))
		ORDER BY created_at DESC, id DESC LIMIT $5`, b.ID, r.URL.Query().Get("status"), k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (inquiryRow, error) { return scanInquiry(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor("listBusinessInquiries", httpx.TimeKey{T: l.CreatedAt, ID: l.ID})
	}
	dtos, err := m.inquiryDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

func (m *Module) updateInquiry(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Status string `json:"status"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out inquiryRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, err := scanInquiry(tx.QueryRow(ctx, `SELECT `+inquiryCols+` FROM inquiries WHERE id = $1 FOR UPDATE`,
			httpx.PathParam(r, "inquiryId")))
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		b, err := m.Get(ctx, x.BusinessID)
		if err != nil {
			return err
		}
		if b.OwnerID != v.UserID {
			if x.UserID != nil && *x.UserID == v.UserID {
				return httpx.ErrForbidden("Only the business owner can change the status.")
			}
			return httpx.ErrNotFound()
		}
		if _, err := tx.Exec(ctx, `UPDATE inquiries SET status = $2 WHERE id = $1`, x.ID, in.Status); err != nil {
			return err
		}
		out, err = scanInquiry(tx.QueryRow(ctx, `SELECT `+inquiryCols+` FROM inquiries WHERE id = $1`, x.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.inquiryDTOs(ctx, v, []inquiryRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dtos[0])
}

func timePage(r *http.Request, op string) (types.PageReq, httpx.TimeKey, error) {
	var k httpx.TimeKey
	p, err := httpx.PageParams(r)
	if err != nil {
		return p, k, err
	}
	if p.Cursor != "" {
		if err := httpx.DecodeCursor(op, p.Cursor, &k); err != nil {
			return p, k, err
		}
	}
	return p, k, nil
}

// ---------------------------------------------------------------------------------------------------------------
// Bookings (webster.booking.request)
// ---------------------------------------------------------------------------------------------------------------

type bookingRow struct {
	ID          string
	BusinessID  string
	ServiceID   string
	UserID      string
	SlotStart   *time.Time
	SlotEnd     *time.Time
	Note        *string
	Status      string
	OwnerNote   *string
	CreatedAt   time.Time
	RespondedAt *time.Time
}

const bookingCols = `id, business_id, service_id, user_id, slot_start, slot_end, note, status, owner_note, created_at, responded_at`

func scanBooking(row pgx.Row) (bookingRow, error) {
	var x bookingRow
	err := row.Scan(&x.ID, &x.BusinessID, &x.ServiceID, &x.UserID, &x.SlotStart, &x.SlotEnd, &x.Note, &x.Status, &x.OwnerNote,
		&x.CreatedAt, &x.RespondedAt)
	x.CreatedAt = x.CreatedAt.UTC()
	for _, t := range []*time.Time{x.SlotStart, x.SlotEnd, x.RespondedAt} {
		if t != nil {
			*t = t.UTC()
		}
	}
	return x, err
}

type bookingJSON struct {
	ID          string             `json:"id"`
	BusinessID  string             `json:"business_id"`
	Service     serviceSummaryJSON `json:"service"`
	User        types.UserSummary  `json:"user"`
	SlotStart   *time.Time         `json:"slot_start"`
	SlotEnd     *time.Time         `json:"slot_end"`
	Note        *string            `json:"note"`
	Status      string             `json:"status"`
	OwnerNote   *string            `json:"owner_note"`
	CreatedAt   time.Time          `json:"created_at"`
	RespondedAt *time.Time         `json:"responded_at"`
}

func (m *Module) bookingDTOs(ctx context.Context, v types.Viewer, list []bookingRow) ([]bookingJSON, error) {
	var uids []string
	svcs := map[string]Service{}
	for _, x := range list {
		uids = append(uids, x.UserID)
		if _, ok := svcs[x.ServiceID]; !ok {
			s, err := m.GetService(ctx, x.ServiceID)
			if err != nil {
				return nil, err
			}
			svcs[x.ServiceID] = s
		}
	}
	sm, err := m.summaries(ctx, v, uids...)
	if err != nil {
		return nil, err
	}
	out := make([]bookingJSON, 0, len(list))
	for _, x := range list {
		out = append(out, bookingJSON{ID: x.ID, BusinessID: x.BusinessID, Service: serviceSummary(svcs[x.ServiceID]),
			User: summaryOr(sm, x.UserID), SlotStart: x.SlotStart, SlotEnd: x.SlotEnd, Note: x.Note, Status: x.Status,
			OwnerNote: x.OwnerNote, CreatedAt: x.CreatedAt, RespondedAt: x.RespondedAt})
	}
	return out, nil
}

type bookingIn struct {
	Slot      *time.Time `json:"slot"`
	Note      *string    `json:"note"`
	ViaSiteID *string    `json:"via_site_id"`
}

func (m *Module) requestBooking(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in bookingIn
	if r.ContentLength != 0 {
		if err := httpx.Decode(r, &in); err != nil && !(r.ContentLength < 0 && httpx.IsCode(err, "invalid_json")) {
			httpx.WriteError(w, r, err)
			return
		}
	}
	s, b, err := m.visibleService(ctx, v, httpx.PathParam(r, "serviceId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.transactGate(ctx, v, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if err := m.viaSiteGate(ctx, in.ViaSiteID, b.OwnerID); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if b.Status != "active" || !b.AcceptsBookings || s.Status != "active" {
		httpx.WriteError(w, r, httpx.ErrUnprocessable("not_supported", "This business does not take bookings right now."))
		return
	}
	var start, end *time.Time
	if in.Slot != nil {
		ok, err := m.slotAvailable(ctx, s, b.Timezone, *in.Slot)
		if err != nil {
			httpx.WriteError(w, r, err)
			return
		}
		if !ok {
			httpx.WriteError(w, r, httpx.ErrUnprocessable("slot_unavailable", "This time is not available."))
			return
		}
		st := in.Slot.UTC()
		en := st.Add(time.Duration(s.DurationMinutes) * time.Minute)
		start, end = &st, &en
	}
	var out bookingRow
	err = m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		id := ids.New(ids.Booking)
		_, err := tx.Exec(ctx, `INSERT INTO booking_requests (id, business_id, service_id, user_id, slot_start, slot_end, note,
			via_site_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, id, b.ID, s.ID, v.UserID, start, end, in.Note, in.ViaSiteID)
		if db.IsUnique(err, "booking_requests_no_dup") {
			return httpx.ErrConflict("You already requested this time.")
		}
		if err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.booking_requested", bus.UserActor(v.UserID),
			map[string]any{"booking_id": id, "business_id": b.ID, "seller_id": b.OwnerID, "user_id": v.UserID, "status": "requested"}); err != nil {
			return err
		}
		out, err = scanBooking(tx.QueryRow(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE id = $1`, id))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.bookingDTOs(ctx, v, []bookingRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"status": "requested", "booking": dtos[0]})
}

func (m *Module) listBookings(w http.ResponseWriter, r *http.Request, op, where string, arg string) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	p, k, err := timePage(r, op)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	q := r.URL.Query()
	var from, to *time.Time
	for name, dst := range map[string]**time.Time{"from": &from, "to": &to} {
		if s := q.Get(name); s != "" {
			t, err := time.Parse(time.RFC3339, s)
			if err != nil {
				httpx.WriteError(w, r, httpx.ErrInvalidField("query."+name, "format", "Expected an RFC 3339 timestamp."))
				return
			}
			*dst = &t
		}
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE `+where+`
		AND ($2 = '' OR status = $2) AND ($3::timestamptz IS NULL OR slot_start >= $3) AND ($4::timestamptz IS NULL OR slot_start < $4)
		AND ($5 = '' OR (created_at, id) < ($6, $5)) ORDER BY created_at DESC, id DESC LIMIT $7`,
		arg, q.Get("status"), from, to, k.ID, k.T, p.Limit+1)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (bookingRow, error) { return scanBooking(row) })
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	next := ""
	if len(list) > p.Limit {
		list = list[:p.Limit]
		l := list[len(list)-1]
		next = httpx.EncodeCursor(op, httpx.TimeKey{T: l.CreatedAt, ID: l.ID})
	}
	dtos, err := m.bookingDTOs(ctx, v, list)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, types.NewPage(dtos, next))
}

func (m *Module) listMyBookings(w http.ResponseWriter, r *http.Request) {
	m.listBookings(w, r, "listMyBookings", "user_id = $1", httpx.ViewerFrom(r).UserID)
}

func (m *Module) listBusinessBookings(w http.ResponseWriter, r *http.Request) {
	b, err := m.myBusiness(r.Context(), httpx.ViewerFrom(r))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.listBookings(w, r, "listBusinessBookings", "business_id = $1", b.ID)
}

// bookingTransitions lists the owner's allowed status changes.
var bookingTransitions = map[string][]string{
	"requested": {"confirmed", "declined"},
	"confirmed": {"completed", "no_show", "declined"},
}

func allowed(m map[string][]string, from, to string) bool {
	for _, s := range m[from] {
		if s == to {
			return true
		}
	}
	return false
}

func (m *Module) updateBooking(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in struct {
		Status    string  `json:"status"`
		OwnerNote *string `json:"owner_note"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	var out bookingRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, err := scanBooking(tx.QueryRow(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE id = $1 FOR UPDATE`,
			httpx.PathParam(r, "bookingId")))
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		b, err := m.Get(ctx, x.BusinessID)
		if err != nil {
			return err
		}
		if b.OwnerID != v.UserID {
			if x.UserID == v.UserID {
				return httpx.ErrForbidden("Only the business owner can confirm or decline.")
			}
			return httpx.ErrNotFound()
		}
		if !allowed(bookingTransitions, x.Status, in.Status) {
			return httpx.ErrConflict("A " + x.Status + " booking cannot become " + in.Status + ".").WithDetail("status", x.Status)
		}
		if in.Status == "confirmed" && x.SlotStart != nil {
			s, err := m.serviceRow(ctx, tx, x.ServiceID)
			if err != nil {
				return err
			}
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM booking_requests WHERE service_id = $1 AND slot_start = $2
				AND status = 'confirmed'`, x.ServiceID, *x.SlotStart).Scan(&n); err != nil {
				return err
			}
			if n >= s.Capacity {
				return httpx.ErrUnprocessable("slot_unavailable", "This time is already fully booked.")
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE booking_requests SET status = $2, owner_note = coalesce($3, owner_note),
			responded_at = coalesce(responded_at, now()) WHERE id = $1`, x.ID, in.Status, in.OwnerNote); err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.booking_updated", bus.UserActor(v.UserID),
			map[string]any{"booking_id": x.ID, "business_id": b.ID, "seller_id": b.OwnerID, "user_id": x.UserID, "status": in.Status}); err != nil {
			return err
		}
		out, err = scanBooking(tx.QueryRow(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE id = $1`, x.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.bookingDTOs(ctx, v, []bookingRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dtos[0])
}

func (m *Module) cancelBooking(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var out bookingRow
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		x, err := scanBooking(tx.QueryRow(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE id = $1 FOR UPDATE`,
			httpx.PathParam(r, "bookingId")))
		if db.IsNoRows(err) {
			return httpx.ErrNotFound()
		}
		if err != nil {
			return err
		}
		if x.UserID != v.UserID {
			b, err := m.Get(ctx, x.BusinessID)
			if err == nil && b.OwnerID == v.UserID {
				return httpx.ErrForbidden("Owners decline bookings with updateBooking.")
			}
			return httpx.ErrNotFound()
		}
		if x.Status != "requested" && x.Status != "confirmed" {
			return httpx.ErrConflict("This booking can no longer be cancelled.").WithDetail("status", x.Status)
		}
		if _, err := tx.Exec(ctx, `UPDATE booking_requests SET status = 'cancelled' WHERE id = $1`, x.ID); err != nil {
			return err
		}
		b, err := m.Get(ctx, x.BusinessID)
		if err != nil {
			return err
		}
		if _, err := m.d.Bus.Enqueue(ctx, tx, "webster.business.booking_updated", bus.UserActor(v.UserID),
			map[string]any{"booking_id": x.ID, "business_id": b.ID, "seller_id": b.OwnerID, "user_id": x.UserID, "status": "cancelled"}); err != nil {
			return err
		}
		out, err = scanBooking(tx.QueryRow(ctx, `SELECT `+bookingCols+` FROM booking_requests WHERE id = $1`, x.ID))
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	dtos, err := m.bookingDTOs(ctx, v, []bookingRow{out})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, dtos[0])
}
