package business

import (
	"context"
	"strings"

	"webster/server/internal/explore"
	"webster/server/internal/platform/httpx"
	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
	"webster/server/internal/policy"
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
	if m.d.Search != nil {
		// Postgres fallbacks (ILIKE on the trigram-indexed names) while Meilisearch is unavailable.
		m.d.Search.RegisterFallback("business", m.fallback(`SELECT id FROM businesses WHERE status <> 'closed'
			AND (name ILIKE $1 OR category ILIKE $1) ORDER BY similarity(name, $2) DESC, id LIMIT $3 OFFSET $4`))
		m.d.Search.RegisterFallback("product", m.fallback(`SELECT p.id FROM products p JOIN businesses b ON b.id = p.business_id
			WHERE p.status = 'active' AND b.status <> 'closed' AND p.title ILIKE $1
			ORDER BY similarity(p.title, $2) DESC, p.id LIMIT $3 OFFSET $4`))
		m.d.Search.RegisterFallback("service", m.fallback(`SELECT s.id FROM services s JOIN businesses b ON b.id = s.business_id
			WHERE s.status = 'active' AND b.status <> 'closed' AND s.title ILIKE $1
			ORDER BY similarity(s.title, $2) DESC, s.id LIMIT $3 OFFSET $4`))
	}
}

// fallback answers a query from Postgres; Render re-checks every hit (visibility, status) as for Meilisearch hits.
func (m *Module) fallback(sql string) search.FallbackSource {
	return func(ctx context.Context, q search.Query) (search.Result, error) {
		pattern := "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(strings.ToLower(q.Text)) + "%"
		rows, err := m.d.DB.Pool.Query(ctx, sql, pattern, strings.ToLower(q.Text), q.Limit, q.Offset)
		if err != nil {
			return search.Result{}, err
		}
		defer rows.Close()
		res := search.Result{Fallback: true}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return res, err
			}
			res.Hits = append(res.Hits, search.Hit{ID: id, Doc: map[string]any{"id": id}})
		}
		res.Total = len(res.Hits)
		return res, rows.Err()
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
	// A business removed or hidden by moderation takes its catalogue off Explore (visibleBusiness on read).
	if err := s.m.flagGate(ctx, types.Viewer{}, "business", b.ID, b.OwnerID); notFound(err) {
		return b, false, nil
	} else if err != nil {
		return b, false, err
	}
	return b, true, nil
}

// unlisted applies the Explore listing gate of the item itself (policy.UnlistedContent: removed/hidden, and
// limited_reach, D-5.6) for the anonymous index viewer.
func (s docSource) unlisted(ctx context.Context, targetType, id, ownerID string) (bool, error) {
	hidden, err := s.m.d.Policy.UnlistedContent(ctx, types.Viewer{}, targetType, map[string]string{id: ownerID}, policy.SurfaceExplore)
	return hidden[id], err
}

// Document implements explore.DocSource. Flagged items are not indexed; the explore-indexer re-reads the document on
// every moderation action and reversal on a business, product or service (explore.onEvent).
func (s docSource) Document(ctx context.Context, id string) (search.Document, bool, error) {
	switch s.docType {
	case "business":
		b, ok, err := s.listedBusiness(ctx, id)
		if err != nil || !ok {
			return nil, false, err
		}
		if hide, err := s.unlisted(ctx, "business", b.ID, b.OwnerID); err != nil || hide {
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
		if hide, err := s.unlisted(ctx, "product", p.ID, b.OwnerID); err != nil || hide {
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
		if hide, err := s.unlisted(ctx, "service", sv.ID, b.OwnerID); err != nil || hide {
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
	// unlisted: the item's own Explore listing gate (removed/hidden except for the owner, limited_reach for everyone;
	// policy.UnlistedContent, D-5.6), batched for the page.
	unlisted := func(owners map[string]string) (map[string]bool, error) {
		return s.m.d.Policy.UnlistedContent(ctx, v, s.docType, owners, policy.SurfaceExplore)
	}
	switch s.docType {
	case "business":
		var list []Business
		owners := []string{}
		byID := map[string]string{}
		for _, id := range ids {
			b, err := vis(id)
			if err != nil {
				return nil, err
			}
			if b != nil {
				list = append(list, *b)
				owners = append(owners, b.OwnerID)
				byID[b.ID] = b.OwnerID
			}
		}
		hidden, err := unlisted(byID)
		if err != nil {
			return nil, err
		}
		sm, err := s.m.summaries(ctx, v, owners...)
		if err != nil {
			return nil, err
		}
		for _, b := range list {
			if !hidden[b.ID] {
				out[b.ID] = businessSummary(b, sm)
			}
		}
	case "product":
		var list []Product
		byID := map[string]string{}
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
				byID[p.ID] = b.OwnerID
			}
		}
		hidden, err := unlisted(byID)
		if err != nil {
			return nil, err
		}
		sums, err := s.m.productSummaries(ctx, v, list)
		if err != nil {
			return nil, err
		}
		for id, x := range sums {
			if !hidden[id] {
				out[id] = x
			}
		}
	case "service":
		var list []Service
		byID := map[string]string{}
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
				list = append(list, sv)
				byID[sv.ID] = b.OwnerID
			}
		}
		hidden, err := unlisted(byID)
		if err != nil {
			return nil, err
		}
		for _, sv := range list {
			if !hidden[sv.ID] {
				out[sv.ID] = serviceSummary(sv)
			}
		}
	}
	return out, nil
}
