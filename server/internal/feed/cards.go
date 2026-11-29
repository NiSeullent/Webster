package feed

import (
	"context"

	"webster/server/internal/platform/types"
	"webster/server/internal/sites"
)

// ShareURL implements Cards.
func (m *Module) ShareURL(siteID string) string { return m.d.Config.PublicURL + "/s/" + siteID }

// Pages implements Cards (present pages only, in order).
func (m *Module) Pages(siteID string, pages []sites.Page) []SitePage {
	out := make([]SitePage, 0, len(pages))
	for _, p := range pages {
		if !p.Present {
			continue
		}
		out = append(out, SitePage{ID: p.ID, Key: p.Key, Slug: p.Slug, Title: p.Title, Position: p.Position,
			Hidden: p.Hidden, URL: m.ShareURL(siteID) + "/" + p.Slug})
	}
	return out
}

// Bundles implements Cards.
func (m *Module) Bundles(ctx context.Context, buildIDs []string) (map[string]BundleRef, error) {
	out := map[string]BundleRef{}
	for _, id := range uniq(buildIDs) {
		b, err := m.builds.Get(ctx, id)
		if err != nil {
			continue
		}
		if ref, ok := bundleRefOf(m.d.Config.PublicURL, b); ok {
			out[id] = ref
		}
	}
	return out, nil
}

// Counts implements Stats (zero counts for sites without statistics).
func (m *Module) Counts(ctx context.Context, siteIDs []string) (map[string]SiteCounts, error) {
	out := make(map[string]SiteCounts, len(siteIDs))
	if len(siteIDs) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT site_id, reactions, comments, bookmarks FROM site_stats WHERE site_id = ANY($1)`,
		siteIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var c SiteCounts
		if err := rows.Scan(&id, &c.Reactions, &c.Comments, &c.Bookmarks); err != nil {
			return nil, err
		}
		out[id] = c
	}
	return out, rows.Err()
}

// SiteCards implements Cards.
func (m *Module) SiteCards(ctx context.Context, v types.Viewer, list []sites.Site) (map[string]SiteCard, error) {
	out := make(map[string]SiteCard, len(list))
	if len(list) == 0 {
		return out, nil
	}
	var owners, covers, siteIDs []string
	for _, s := range list {
		owners = append(owners, s.OwnerID)
		siteIDs = append(siteIDs, s.ID)
		if s.CoverAssetID != nil {
			covers = append(covers, *s.CoverAssetID)
		}
	}
	sums, err := m.users.SummaryDTOs(ctx, uniq(owners), v)
	if err != nil {
		return nil, err
	}
	refs, err := m.media.Refs(ctx, uniq(covers), v)
	if err != nil {
		return nil, err
	}
	counts, err := m.Counts(ctx, siteIDs)
	if err != nil {
		return nil, err
	}
	pageCounts, err := m.pageCounts(ctx, siteIDs)
	if err != nil {
		return nil, err
	}
	for _, s := range list {
		owner, ok := sums[s.OwnerID]
		if !ok {
			continue
		}
		tags := s.Tags
		if tags == nil {
			tags = []string{}
		}
		c := SiteCard{ID: s.ID, Owner: owner, Kind: s.Kind, Title: s.Title, Description: s.Description, Tags: tags,
			ShareURL: m.ShareURL(s.ID), Counts: counts[s.ID]}
		if s.CoverAssetID != nil {
			if r, ok := refs[*s.CoverAssetID]; ok {
				c.Cover = &r
			}
		}
		if s.LastPublishedAt != nil {
			t := s.LastPublishedAt.UTC()
			c.PublishedAt = &t
		}
		if n, ok := pageCounts[s.ID]; ok {
			c.PageCount = n
		} else if pages, err := m.sites.Pages(ctx, s.ID); err == nil {
			for _, p := range pages {
				if p.Present && !p.Hidden {
					c.PageCount++
				}
			}
		}
		out[s.ID] = c
	}
	return out, nil
}

// pageCounts reads visible page counts from the catalog (sites outside it fall back to sites.Reader.Pages).
func (m *Module) pageCounts(ctx context.Context, siteIDs []string) (map[string]int, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT site_id, page_count FROM feed_sites WHERE site_id = ANY($1)`, siteIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		out[id] = n
	}
	return out, rows.Err()
}

func uniq(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		if s == "" {
			continue
		}
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}
