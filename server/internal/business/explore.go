package business

import (
	"context"

	"webster/server/internal/explore"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
)

// Search documents for Explore's Businesses / Products / Services tabs (A10): business registers one explore.DocSource
// per type in Wire; the explore-indexer re-reads them on `webster.search.index` (emitted by every catalog change,
// indexDoc). Listing rules: a business that is not closed; active products and services of such a business. Every
// hit is re-checked on read with the same visibility as the public business page (visibleBusiness).

type docSource struct {
	m       *Module
	docType string
}

var _ explore.DocSource = docSource{}

func (m *Module) registerDocSources(src explore.Sources) {
	for _, t := range []string{"business", "product", "service"} {
		src.AddDocSource(t, docSource{m: m, docType: t})
	}
}

func notFound(err error) bool { return httpx.IsCode(err, "not_found") }

// Settings implements explore.DocSource.
func (s docSource) Settings() search.Settings {
	switch s.docType {
	case "business":
		return search.Settings{Searchable: []string{"name", "category", "description", "owner_handle", "owner_name"},
			Filterable: []string{"category", "owner_id"}}
	default:
		return search.Settings{Searchable: []string{"title", "description", "business_name"},
			Filterable: []string{"business_id", "owner_id"}}
	}
}

// listedBusiness returns the business when its catalog may be listed publicly (not closed, owner active).
func (s docSource) listedBusiness(ctx context.Context, id string) (Business, bool, error) {
	b, err := s.m.Get(ctx, id)
	if notFound(err) {
		return b, false, nil
	} else if err != nil {
		return b, false, err
	}
	if b.Status == "closed" {
		return b, false, nil
	}
	if err := s.m.ownerVisible(ctx, types.Viewer{}, b.OwnerID); notFound(err) {
		return b, false, nil
	} else if err != nil {
		return b, false, err
	}
	return b, true, nil
}

// Document implements explore.DocSource.
func (s docSource) Document(ctx context.Context, id string) (search.Document, bool, error) {
	switch s.docType {
	case "business":
		b, ok, err := s.listedBusiness(ctx, id)
		if err != nil || !ok {
			return nil, false, err
		}
		doc := search.Document{"name": b.Name, "category": b.Category, "description": b.Description, "owner_id": b.OwnerID}
		if u, err := s.m.users.Get(ctx, b.OwnerID); err == nil {
			doc["owner_handle"], doc["owner_name"] = u.Handle, u.DisplayName
		}
		return doc, true, nil
	case "product":
		p, err := s.m.GetProduct(ctx, id)
		if notFound(err) {
			return nil, false, nil
		} else if err != nil {
			return nil, false, err
		}
		if p.Status != "active" {
			return nil, false, nil
		}
		b, ok, err := s.listedBusiness(ctx, p.BusinessID)
		if err != nil || !ok {
			return nil, false, err
		}
		return search.Document{"title": p.Title, "description": p.Description, "business_id": b.ID,
			"business_name": b.Name, "owner_id": b.OwnerID}, true, nil
	case "service":
		sv, err := s.m.GetService(ctx, id)
		if notFound(err) {
			return nil, false, nil
		} else if err != nil {
			return nil, false, err
		}
		if sv.Status != "active" {
			return nil, false, nil
		}
		b, ok, err := s.listedBusiness(ctx, sv.BusinessID)
		if err != nil || !ok {
			return nil, false, err
		}
		return search.Document{"title": sv.Title, "description": sv.Description, "business_id": b.ID,
			"business_name": b.Name, "owner_id": b.OwnerID}, true, nil
	}
	return nil, false, nil
}

// Render implements explore.DocSource: BusinessSummary / ProductSummary / ServiceSummary of the ids v may see.
func (s docSource) Render(ctx context.Context, v types.Viewer, ids []string) (map[string]any, error) {
	out := map[string]any{}
	visible := map[string]*Business{} // business id → visible business (nil = hidden)
	vis := func(id string) (*Business, error) {
		if b, ok := visible[id]; ok {
			return b, nil
		}
		b, err := s.m.visibleBusiness(ctx, v, id)
		if notFound(err) {
			visible[id] = nil
			return nil, nil
		} else if err != nil {
			return nil, err
		}
		if b.Status == "closed" {
			visible[id] = nil
			return nil, nil
		}
		visible[id] = &b
		return &b, nil
	}
	switch s.docType {
	case "business":
		var list []Business
		owners := []string{}
		for _, id := range ids {
			b, err := vis(id)
			if err != nil {
				return nil, err
			}
			if b != nil {
				list = append(list, *b)
				owners = append(owners, b.OwnerID)
			}
		}
		sm, err := s.m.summaries(ctx, v, owners...)
		if err != nil {
			return nil, err
		}
		for _, b := range list {
			out[b.ID] = businessSummary(b, sm)
		}
	case "product":
		var list []Product
		for _, id := range ids {
			p, err := s.m.GetProduct(ctx, id)
			if notFound(err) {
				continue
			} else if err != nil {
				return nil, err
			}
			if p.Status != "active" {
				continue
			}
			if b, err := vis(p.BusinessID); err != nil {
				return nil, err
			} else if b != nil {
				list = append(list, p)
			}
		}
		sums, err := s.m.productSummaries(ctx, v, list)
		if err != nil {
			return nil, err
		}
		for id, x := range sums {
			out[id] = x
		}
	case "service":
		for _, id := range ids {
			sv, err := s.m.GetService(ctx, id)
			if notFound(err) {
				continue
			} else if err != nil {
				return nil, err
			}
			if sv.Status != "active" {
				continue
			}
			if b, err := vis(sv.BusinessID); err != nil {
				return nil, err
			} else if b != nil {
				out[id] = serviceSummary(sv)
			}
		}
	}
	return out, nil
}
