package business

import (
	"context"
	"time"

	"webster/server/internal/platform/types"
)

// OpenAPI DTOs (snake_case; every required member present, nullable members as pointers/maps).

type businessJSON struct {
	ID              string            `json:"id"`
	Owner           types.UserSummary `json:"owner"`
	Name            string            `json:"name"`
	Category        string            `json:"category"`
	Description     string            `json:"description"`
	Phone           *string           `json:"phone"`
	Email           *string           `json:"email"`
	Address         map[string]any    `json:"address"`
	Hours           map[string]any    `json:"hours"`
	Timezone        string            `json:"timezone"`
	Currency        string            `json:"currency"`
	SiteID          *string           `json:"site_id"`
	Status          string            `json:"status"`
	AcceptsOrders   bool              `json:"accepts_orders"`
	AcceptsBookings bool              `json:"accepts_bookings"`
	CreatedAt       time.Time         `json:"created_at"`
	UpdatedAt       time.Time         `json:"updated_at"`
}

type businessSummaryJSON struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Category string            `json:"category"`
	Owner    types.UserSummary `json:"owner"`
	SiteID   *string           `json:"site_id"`
	Logo     *types.AssetRef   `json:"logo"`
}

type variantJSON struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	SKU    *string `json:"sku"`
	Price  *Money  `json:"price"`
	Stock  *int    `json:"stock"`
	Active bool    `json:"active"`
}

type productJSON struct {
	ID          string           `json:"id"`
	BusinessID  string           `json:"business_id"`
	Title       string           `json:"title"`
	Description string           `json:"description"`
	Price       Money            `json:"price"`
	Stock       *int             `json:"stock"`
	InStock     bool             `json:"in_stock"`
	Status      string           `json:"status"`
	Images      []types.AssetRef `json:"images"`
	Variants    []variantJSON    `json:"variants"`
	CreatedAt   time.Time        `json:"created_at"`
	UpdatedAt   time.Time        `json:"updated_at"`
}

type productSummaryJSON struct {
	ID         string          `json:"id"`
	BusinessID string          `json:"business_id"`
	Title      string          `json:"title"`
	Price      Money           `json:"price"`
	Image      *types.AssetRef `json:"image"`
	InStock    bool            `json:"in_stock"`
}

type serviceJSON struct {
	ID              string           `json:"id"`
	BusinessID      string           `json:"business_id"`
	Title           string           `json:"title"`
	Description     string           `json:"description"`
	DurationMinutes int              `json:"duration_minutes"`
	Price           *Money           `json:"price"`
	Capacity        int              `json:"capacity"`
	Availability    map[string]any   `json:"availability"`
	Status          string           `json:"status"`
	Images          []types.AssetRef `json:"images"`
	CreatedAt       time.Time        `json:"created_at"`
	UpdatedAt       time.Time        `json:"updated_at"`
}

type serviceSummaryJSON struct {
	ID              string `json:"id"`
	BusinessID      string `json:"business_id"`
	Title           string `json:"title"`
	DurationMinutes int    `json:"duration_minutes"`
	Price           *Money `json:"price"`
}

// owners renders the owner summaries of businesses (anonymous viewer view for missing ones).
func (m *Module) summaries(ctx context.Context, v types.Viewer, ids ...string) (map[string]types.UserSummary, error) {
	uniq := map[string]bool{}
	var list []string
	for _, id := range ids {
		if id != "" && !uniq[id] {
			uniq[id] = true
			list = append(list, id)
		}
	}
	if len(list) == 0 {
		return map[string]types.UserSummary{}, nil
	}
	return m.users.SummaryDTOs(ctx, list, v)
}

func summaryOr(m map[string]types.UserSummary, id string) types.UserSummary {
	if s, ok := m[id]; ok {
		return s
	}
	return types.UserSummary{ID: id, Handle: "unknown", DisplayName: "(unknown)"}
}

func (m *Module) businessDTO(ctx context.Context, v types.Viewer, b Business) (businessJSON, error) {
	sm, err := m.summaries(ctx, v, b.OwnerID)
	if err != nil {
		return businessJSON{}, err
	}
	return businessJSON{ID: b.ID, Owner: summaryOr(sm, b.OwnerID), Name: b.Name, Category: b.Category,
		Description: b.Description, Phone: b.Phone, Email: b.Email, Address: b.Address, Hours: b.Hours,
		Timezone: b.Timezone, Currency: b.Currency, SiteID: b.SiteID, Status: b.Status, AcceptsOrders: b.AcceptsOrders,
		AcceptsBookings: b.AcceptsBookings, CreatedAt: b.CreatedAt, UpdatedAt: b.UpdatedAt}, nil
}

func businessSummary(b Business, owners map[string]types.UserSummary) businessSummaryJSON {
	o := summaryOr(owners, b.OwnerID)
	return businessSummaryJSON{ID: b.ID, Name: b.Name, Category: b.Category, Owner: o, SiteID: b.SiteID, Logo: o.Avatar}
}

// assetRefs renders the visible assets of ids in order.
func (m *Module) assetRefs(ctx context.Context, v types.Viewer, ids []string) (map[string]types.AssetRef, error) {
	if len(ids) == 0 {
		return map[string]types.AssetRef{}, nil
	}
	return m.media.Refs(ctx, ids, v)
}

func orderedRefs(refs map[string]types.AssetRef, ids []string) []types.AssetRef {
	out := []types.AssetRef{}
	for _, id := range ids {
		if r, ok := refs[id]; ok {
			out = append(out, r)
		}
	}
	return out
}

func (m *Module) productDTOs(ctx context.Context, v types.Viewer, list []Product) ([]productJSON, error) {
	var imgs, pids []string
	for _, p := range list {
		imgs = append(imgs, p.ImageIDs...)
		pids = append(pids, p.ID)
	}
	refs, err := m.assetRefs(ctx, v, imgs)
	if err != nil {
		return nil, err
	}
	vars, err := m.variantsOf(ctx, pids)
	if err != nil {
		return nil, err
	}
	out := make([]productJSON, 0, len(list))
	for _, p := range list {
		vs := []variantJSON{}
		for _, x := range vars[p.ID] {
			vj := variantJSON{ID: x.ID, Name: x.Name, SKU: x.SKU, Stock: x.Stock, Active: x.Active}
			if x.PriceAmount != nil {
				vj.Price = &Money{Amount: *x.PriceAmount, Currency: p.Currency}
			}
			vs = append(vs, vj)
		}
		out = append(out, productJSON{ID: p.ID, BusinessID: p.BusinessID, Title: p.Title, Description: p.Description,
			Price: Money{Amount: p.PriceAmount, Currency: p.Currency}, Stock: p.Stock, InStock: p.InStock() && p.Status == "active",
			Status: p.Status, Images: orderedRefs(refs, p.ImageIDs), Variants: vs, CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt})
	}
	return out, nil
}

func (m *Module) productSummaries(ctx context.Context, v types.Viewer, list []Product) (map[string]productSummaryJSON, error) {
	var imgs []string
	for _, p := range list {
		if len(p.ImageIDs) > 0 {
			imgs = append(imgs, p.ImageIDs[0])
		}
	}
	refs, err := m.assetRefs(ctx, v, imgs)
	if err != nil {
		return nil, err
	}
	out := map[string]productSummaryJSON{}
	for _, p := range list {
		s := productSummaryJSON{ID: p.ID, BusinessID: p.BusinessID, Title: p.Title,
			Price: Money{Amount: p.PriceAmount, Currency: p.Currency}, InStock: p.InStock() && p.Status == "active"}
		if len(p.ImageIDs) > 0 {
			if r, ok := refs[p.ImageIDs[0]]; ok {
				s.Image = &r
			}
		}
		out[p.ID] = s
	}
	return out, nil
}

func (m *Module) serviceDTOs(ctx context.Context, v types.Viewer, list []Service) ([]serviceJSON, error) {
	var imgs []string
	for _, s := range list {
		imgs = append(imgs, s.ImageIDs...)
	}
	refs, err := m.assetRefs(ctx, v, imgs)
	if err != nil {
		return nil, err
	}
	out := make([]serviceJSON, 0, len(list))
	for _, s := range list {
		out = append(out, serviceJSON{ID: s.ID, BusinessID: s.BusinessID, Title: s.Title, Description: s.Description,
			DurationMinutes: s.DurationMinutes, Price: priceOf(s), Capacity: s.Capacity, Availability: s.Availability,
			Status: s.Status, Images: orderedRefs(refs, s.ImageIDs), CreatedAt: s.CreatedAt, UpdatedAt: s.UpdatedAt})
	}
	return out, nil
}

func priceOf(s Service) *Money {
	if s.PriceAmount == nil {
		return nil
	}
	return &Money{Amount: *s.PriceAmount, Currency: s.Currency}
}

func serviceSummary(s Service) serviceSummaryJSON {
	return serviceSummaryJSON{ID: s.ID, BusinessID: s.BusinessID, Title: s.Title, DurationMinutes: s.DurationMinutes, Price: priceOf(s)}
}

// PaymentDTO implements Payments.
func (m *Module) PaymentDTO(p Payment) PaymentJSON {
	return PaymentJSON{ID: p.ID, OrderID: p.OrderID, AcquisitionID: p.AcquisitionID, Provider: p.Provider, Status: p.Status,
		Amount: Money{Amount: p.Amount, Currency: p.Currency}, NextAction: p.NextAction, FailureCode: p.FailureCode,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt}
}
