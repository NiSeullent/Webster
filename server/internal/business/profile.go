package business

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"webster/server/internal/platform/audit"
	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/db"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/ids"
	"webster/server/internal/platform/types"
)

func (m *Module) getMyBusiness(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	b, err := m.myBusiness(ctx, v)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeBusiness(w, r, http.StatusOK, b)
}

func (m *Module) writeBusiness(w http.ResponseWriter, r *http.Request, status int, b Business) {
	dto, err := m.businessDTO(r.Context(), httpx.ViewerFrom(r), b)
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	httpx.JSON(w, status, dto)
}

func (m *Module) getBusiness(w http.ResponseWriter, r *http.Request) {
	b, err := m.visibleBusiness(r.Context(), httpx.ViewerFrom(r), httpx.PathParam(r, "businessId"))
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeBusiness(w, r, http.StatusOK, b)
}

type businessUpsert struct {
	Name            string                         `json:"name"`
	Category        string                         `json:"category"`
	Description     *string                        `json:"description"`
	Phone           httpx.Optional[string]         `json:"phone"`
	Email           httpx.Optional[string]         `json:"email"`
	Address         httpx.Optional[map[string]any] `json:"address"`
	Hours           httpx.Optional[map[string]any] `json:"hours"`
	Timezone        *string                        `json:"timezone"`
	Currency        *string                        `json:"currency"`
	SiteID          httpx.Optional[string]         `json:"site_id"`
	Status          *string                        `json:"status"`
	AcceptsOrders   *bool                          `json:"accepts_orders"`
	AcceptsBookings *bool                          `json:"accepts_bookings"`
}

// upsertMyBusiness creates the viewer's business or updates it. Members absent from the body keep their current value
// (defaults on create); explicit nulls clear nullable members (ADR-0750 §1).
func (m *Module) upsertMyBusiness(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	v := httpx.ViewerFrom(r)
	var in businessUpsert
	if err := httpx.Decode(r, &in); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if in.Timezone != nil {
		if _, err := time.LoadLocation(*in.Timezone); err != nil || *in.Timezone == "" {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/timezone", "format", "Unknown IANA time zone."))
			return
		}
	}
	if err := checkHours(in.Hours.Ptr()); err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	if p := in.SiteID.Ptr(); p != nil {
		s, err := m.sites.Get(ctx, *p)
		if err != nil || s.OwnerID != v.UserID || s.DeletedAt != nil {
			httpx.WriteError(w, r, httpx.ErrInvalidField("/site_id", "owner", "The site must be one of your own live sites."))
			return
		}
	}
	var out Business
	created := false
	err := m.d.DB.Tx(ctx, func(tx pgx.Tx) error {
		cur, err := scanBusiness(tx.QueryRow(ctx, `SELECT `+businessCols+` FROM businesses WHERE owner_id = $1 FOR UPDATE`, v.UserID))
		if db.IsNoRows(err) {
			created = true
			cur = Business{ID: ids.New(ids.Business), OwnerID: v.UserID, Timezone: "Asia/Seoul", Currency: "KRW",
				Status: "active", PaymentProvider: m.d.Payment.Name()}
		} else if err != nil {
			return err
		}
		cur.Name, cur.Category = in.Name, in.Category
		if in.Description != nil {
			cur.Description = *in.Description
		}
		if in.Phone.Set {
			cur.Phone = in.Phone.Ptr()
		}
		if in.Email.Set {
			cur.Email = in.Email.Ptr()
		}
		if in.Address.Set {
			cur.Address = nil
			if p := in.Address.Ptr(); p != nil {
				cur.Address = *p
			}
		}
		if in.Hours.Set {
			cur.Hours = nil
			if p := in.Hours.Ptr(); p != nil {
				cur.Hours = *p
			}
		}
		if in.Timezone != nil {
			cur.Timezone = *in.Timezone
		}
		if in.Currency != nil {
			cur.Currency = *in.Currency
		}
		if in.SiteID.Set {
			cur.SiteID = in.SiteID.Ptr()
		}
		if in.Status != nil {
			cur.Status = *in.Status
		}
		if in.AcceptsOrders != nil {
			cur.AcceptsOrders = *in.AcceptsOrders
		}
		if in.AcceptsBookings != nil {
			cur.AcceptsBookings = *in.AcceptsBookings
		}
		addr, hours := jsonOrNil(cur.Address), jsonOrNil(cur.Hours)
		if created {
			_, err = tx.Exec(ctx, `INSERT INTO businesses (id, owner_id, site_id, name, category, description, phone, email,
				address, hours, timezone, currency, status, accepts_orders, accepts_bookings, payment_provider)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`, cur.ID, cur.OwnerID, cur.SiteID, cur.Name,
				cur.Category, cur.Description, cur.Phone, cur.Email, addr, hours, cur.Timezone, cur.Currency, cur.Status,
				cur.AcceptsOrders, cur.AcceptsBookings, cur.PaymentProvider)
		} else {
			_, err = tx.Exec(ctx, `UPDATE businesses SET site_id=$2, name=$3, category=$4, description=$5, phone=$6, email=$7,
				address=$8, hours=$9, timezone=$10, currency=$11, status=$12, accepts_orders=$13, accepts_bookings=$14
				WHERE id = $1`, cur.ID, cur.SiteID, cur.Name, cur.Category, cur.Description, cur.Phone, cur.Email, addr, hours,
				cur.Timezone, cur.Currency, cur.Status, cur.AcceptsOrders, cur.AcceptsBookings)
		}
		if err != nil {
			return err
		}
		if err := m.indexDoc(ctx, tx, v.UserID, "business", cur.ID, cur.Status != "closed"); err != nil {
			return err
		}
		action := "business.updated"
		if created {
			action = "business.created"
		}
		if err := m.d.Audit.Record(ctx, tx, audit.Entry{ActorID: v.UserID, Action: action, TargetType: "business",
			TargetID: cur.ID}); err != nil {
			return err
		}
		out, err = m.getBusinessRow(ctx, tx, cur.ID, false)
		return err
	})
	if err != nil {
		httpx.WriteError(w, r, err)
		return
	}
	m.writeBusiness(w, r, http.StatusOK, out)
}

func jsonOrNil(v map[string]any) any {
	if v == nil {
		return nil
	}
	b, _ := json.Marshal(v)
	return b
}

// checkHours validates opening hours beyond the schema: each interval opens before it closes.
func checkHours(h *map[string]any) error {
	if h == nil {
		return nil
	}
	for day, raw := range *h {
		list, _ := raw.([]any)
		for i, it := range list {
			iv, _ := it.(map[string]any)
			open, _ := iv["open"].(string)
			cl, _ := iv["close"].(string)
			if open >= cl {
				return httpx.ErrInvalidField("/hours/"+day+"/"+itoa(i), "order", "An interval must open before it closes.")
			}
		}
	}
	return nil
}

// indexDoc enqueues webster.search.index for a business, product or service (explore indexes it, A05).
func (m *Module) indexDoc(ctx context.Context, q db.Querier, actor, docType, id string, live bool) error {
	op := "upsert"
	if !live {
		op = "delete"
	}
	_, err := m.d.Bus.Enqueue(ctx, q, "webster.search.index", bus.UserActor(actor),
		map[string]any{"op": op, "doc_type": docType, "doc_id": id})
	return err
}

func (m *Module) userBusiness(ctx context.Context, q db.Querier, v types.Viewer, forUpdate bool) (Business, error) {
	sql := `SELECT ` + businessCols + ` FROM businesses WHERE owner_id = $1`
	if forUpdate {
		sql += ` FOR UPDATE`
	}
	b, err := scanBusiness(m.q(q).QueryRow(ctx, sql, v.UserID))
	if db.IsNoRows(err) {
		return b, httpx.ErrUnprocessable("not_supported", "Set up your business profile first.")
	}
	return b, err
}
