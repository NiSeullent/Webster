package feed

import (
	"context"
	"strings"
	"time"

	"webster/server/internal/platform/bus"
	"webster/server/internal/platform/httpx"
)

// ---------------------------------------------------------------------------------------------------------------
// Catalog maintenance (feed_sites, ADR-0552)
// ---------------------------------------------------------------------------------------------------------------

// listedVisibility reports whether a visibility can appear on any listing surface of another user (§5.3).
func listedVisibility(v string) bool { return v == "public" || v == "followers" || v == "friends" }

// Sync implements Catalog: re-read the site and upsert or delete its row.
func (m *Module) Sync(ctx context.Context, siteID string) error {
	s, err := m.sites.Get(ctx, siteID)
	if err != nil {
		if httpx.IsCode(err, "not_found") {
			_, err = m.d.DB.Pool.Exec(ctx, `DELETE FROM feed_sites WHERE site_id = $1`, siteID)
		}
		return err
	}
	live := s.State == "published" && s.PublishedBuildID != "" && s.DeletedAt == nil && s.RemovedAt == nil &&
		listedVisibility(s.Visibility) && s.LastPublishedAt != nil
	if !live {
		_, err = m.d.DB.Pool.Exec(ctx, `DELETE FROM feed_sites WHERE site_id = $1`, siteID)
		return err
	}
	pages, err := m.sites.Pages(ctx, siteID)
	if err != nil {
		return err
	}
	n := 0
	for _, p := range pages {
		if p.Present && !p.Hidden {
			n++
		}
	}
	tags := s.Tags
	if tags == nil {
		tags = []string{}
	}
	_, err = m.d.DB.Pool.Exec(ctx, `INSERT INTO feed_sites (site_id, owner_id, kind, visibility, category, tags, title,
		description, page_count, build_id, published_at, first_published_at, synced_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
		ON CONFLICT (site_id) DO UPDATE SET owner_id = EXCLUDED.owner_id, kind = EXCLUDED.kind,
		visibility = EXCLUDED.visibility, category = EXCLUDED.category, tags = EXCLUDED.tags, title = EXCLUDED.title,
		description = EXCLUDED.description, page_count = EXCLUDED.page_count, build_id = EXCLUDED.build_id,
		published_at = EXCLUDED.published_at, first_published_at = EXCLUDED.first_published_at, synced_at = now()`,
		s.ID, s.OwnerID, s.Kind, s.Visibility, s.Category, tags, s.Title, s.Description, n, s.PublishedBuildID,
		*s.LastPublishedAt, s.FirstPublishedAt)
	return err
}

// onSiteEvent is the feed-catalog consumer.
func (m *Module) onSiteEvent(ctx context.Context, ev bus.Event) error {
	var in struct {
		SiteID     string `json:"site_id"`
		DocType    string `json:"doc_type"`
		DocID      string `json:"doc_id"`
		TargetType string `json:"target_type"`
		TargetID   string `json:"target_id"`
	}
	if err := ev.Decode(&in); err != nil {
		return err
	}
	id := in.SiteID
	switch {
	case strings.HasPrefix(ev.Type, "search."):
		if in.DocType != "site" {
			return nil
		}
		id = in.DocID
	case strings.HasPrefix(ev.Type, "moderation."):
		if in.TargetType != "site" {
			return nil
		}
		id = in.TargetID
	}
	if id == "" {
		return nil
	}
	if err := m.Sync(ctx, id); err != nil {
		return bus.Retry(err, 2*time.Second)
	}
	return nil
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog queries
// ---------------------------------------------------------------------------------------------------------------

func (m *Module) ids(ctx context.Context, sql string, args ...any) ([]string, error) {
	rows, err := m.d.DB.Pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func likePattern(s string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(strings.ToLower(s)) + "%"
}

// SearchSites implements Catalog (Postgres fallback of the explore search; public sites only).
func (m *Module) SearchSites(ctx context.Context, text string, kinds []string, limit, offset int) ([]string, error) {
	if kinds == nil {
		kinds = []string{}
	}
	return m.ids(ctx, `SELECT site_id FROM feed_sites WHERE visibility = 'public'
		AND (cardinality($2::text[]) = 0 OR kind = ANY($2))
		AND (lower(title) LIKE $1 OR lower(description) LIKE $1 OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE t LIKE $1))
		ORDER BY similarity(lower(title), $3) DESC, published_at DESC, site_id LIMIT $4 OFFSET $5`,
		likePattern(text), kinds, strings.ToLower(text), limit, offset)
}

// TagSites implements Catalog. sort: "top" (ranking score) or "recent".
func (m *Module) TagSites(ctx context.Context, tag, sort string, limit, offset int) ([]string, error) {
	order := `coalesce(st.score, 0) DESC, f.published_at DESC, f.site_id`
	if sort == "recent" {
		order = `f.published_at DESC, f.site_id`
	}
	return m.ids(ctx, `SELECT f.site_id FROM feed_sites f LEFT JOIN site_stats st ON st.site_id = f.site_id
		WHERE f.visibility = 'public' AND f.kind <> 'story' AND f.tags @> ARRAY[$1::text]
		ORDER BY `+order+` LIMIT $2 OFFSET $3`, tag, limit, offset)
}

// CategorySites implements Catalog (newest first).
func (m *Module) CategorySites(ctx context.Context, category string, limit, offset int) ([]string, error) {
	return m.ids(ctx, `SELECT site_id FROM feed_sites WHERE visibility = 'public' AND kind <> 'story' AND category = $1
		ORDER BY published_at DESC, site_id LIMIT $2 OFFSET $3`, category, limit, offset)
}

// tagStatsSQL aggregates public, non-story catalog rows per tag. Trending = Σ(1 + trending_score of the site) over
// sites published in the last 7 days, plus 0.1 per older site (ADR-0551 §5).
const tagStatsSQL = `SELECT t.tag, count(*)::int,
	sum(CASE WHEN f.published_at > now() - interval '7 days' THEN 1 + coalesce(st.trending_score, 0) ELSE 0.1 END)::float8
	FROM feed_sites f CROSS JOIN LATERAL unnest(f.tags) AS t(tag) LEFT JOIN site_stats st ON st.site_id = f.site_id
	WHERE f.visibility = 'public' AND f.kind <> 'story'`

func scanTagStats(rows interface {
	Next() bool
	Scan(...any) error
	Err() error
	Close()
}) ([]TagStat, error) {
	defer rows.Close()
	var out []TagStat
	for rows.Next() {
		var t TagStat
		if err := rows.Scan(&t.Name, &t.SiteCount, &t.TrendingScore); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// TagStats implements Catalog.
func (m *Module) TagStats(ctx context.Context, tags []string) (map[string]TagStat, error) {
	out := map[string]TagStat{}
	if len(tags) == 0 {
		return out, nil
	}
	rows, err := m.d.DB.Pool.Query(ctx, tagStatsSQL+` AND t.tag = ANY($1) GROUP BY t.tag`, tags)
	if err != nil {
		return nil, err
	}
	list, err := scanTagStats(rows)
	for _, t := range list {
		out[t.Name] = t
	}
	return out, err
}

// TrendingTags implements Catalog.
func (m *Module) TrendingTags(ctx context.Context, limit, offset int) ([]TagStat, error) {
	rows, err := m.d.DB.Pool.Query(ctx, tagStatsSQL+` GROUP BY t.tag ORDER BY 3 DESC, 2 DESC, 1 LIMIT $1 OFFSET $2`,
		limit, offset)
	if err != nil {
		return nil, err
	}
	return scanTagStats(rows)
}

// SearchTags implements Catalog (prefix/substring match, most used first).
func (m *Module) SearchTags(ctx context.Context, text string, limit, offset int) ([]TagStat, error) {
	rows, err := m.d.DB.Pool.Query(ctx, tagStatsSQL+` AND t.tag LIKE $1 GROUP BY t.tag
		ORDER BY (t.tag = $2) DESC, 2 DESC, 1 LIMIT $3 OFFSET $4`, likePattern(text), strings.ToLower(text), limit, offset)
	if err != nil {
		return nil, err
	}
	return scanTagStats(rows)
}

// Categories implements Catalog: number of listed public sites per category.
func (m *Module) Categories(ctx context.Context) (map[string]int, error) {
	rows, err := m.d.DB.Pool.Query(ctx, `SELECT category, count(*)::int FROM feed_sites WHERE visibility = 'public'
		AND kind <> 'story' AND category IS NOT NULL GROUP BY category`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var c string
		var n int
		if err := rows.Scan(&c, &n); err != nil {
			return nil, err
		}
		out[c] = n
	}
	return out, rows.Err()
}

// OwnerSiteIDs implements Catalog.
func (m *Module) OwnerSiteIDs(ctx context.Context, ownerID string) ([]string, error) {
	return m.ids(ctx, `SELECT site_id FROM feed_sites WHERE owner_id = $1 ORDER BY published_at DESC`, ownerID)
}

