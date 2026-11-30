package main

import (
	"context"
	"fmt"
	"io"

	"webster/server/internal/app"
	"webster/server/internal/explore"
	"webster/server/internal/kernel"
)

// candidates lists, per search document type, the query that enumerates the ids worth re-reading. They are a
// superset: explore.Reindexer re-reads every document through its owning module and applies the listing rules, so
// private, friends-only, unlisted, removed and suspended content is dropped there, not here. The composition root
// is the one place that may enumerate other modules' tables for an operator command (internal/ modules may not).
var candidates = map[string]string{
	explore.DocUser:  `SELECT id FROM users WHERE status = 'active' AND id > $1 ORDER BY id LIMIT $2`,
	explore.DocSite:  `SELECT id FROM sites WHERE deleted_at IS NULL AND published_build_id IS NOT NULL AND kind <> 'story' AND id > $1 ORDER BY id LIMIT $2`,
	explore.DocStory: `SELECT id FROM stories WHERE deleted_at IS NULL AND expires_at > now() AND id > $1 ORDER BY id LIMIT $2`,
	"business":       `SELECT id FROM businesses WHERE status <> 'closed' AND id > $1 ORDER BY id LIMIT $2`,
	"product":        `SELECT id FROM products WHERE status = 'active' AND id > $1 ORDER BY id LIMIT $2`,
	"service":        `SELECT id FROM services WHERE status = 'active' AND id > $1 ORDER BY id LIMIT $2`,
	"listing":        `SELECT id FROM marketplace_listings WHERE status = 'published' AND id > $1 ORDER BY id LIMIT $2`,
}

// reindexAll implements `webster admin reindex`: drop this namespace's search indexes and rebuild every one of them
// (the registered document types: users, sites, stories, tags, businesses, products, services) from Postgres. The
// "listing" enumerator only takes effect once a module registers a listing document source (today listings are
// searched in Postgres by the marketplace module, CONFORMANCE.md D8). Idempotent; safe while
// the server runs (the explore-indexer keeps applying new events meanwhile).
func reindexAll(ctx context.Context, a *app.App, out io.Writer) error {
	rx, err := kernel.MustLookup[explore.Reindexer](a.Deps.Registry)
	if err != nil {
		return err
	}
	types := rx.DocTypes()
	if err := rx.ResetIndexes(ctx, types...); err != nil {
		return err
	}
	for _, t := range types {
		q, ok := candidates[t]
		if !ok {
			continue // tags are rebuilt from the sites; unknown module types have no enumerator
		}
		total, after := 0, ""
		for {
			ids, err := pageIDs(ctx, a, q, after, 500)
			if err != nil {
				return fmt.Errorf("%s: %w", t, err)
			}
			if len(ids) == 0 {
				break
			}
			n, err := rx.Reindex(ctx, t, ids)
			total += n
			if err != nil {
				return err
			}
			after = ids[len(ids)-1]
			if len(ids) < 500 {
				break
			}
		}
		fmt.Fprintf(out, "%-9s %d re-read\n", t, total)
	}
	if err := rx.ReindexTrendingTags(ctx); err != nil {
		return fmt.Errorf("tags: %w", err)
	}
	fmt.Fprintln(out, "tags      rebuilt from the sites")
	return nil
}

func pageIDs(ctx context.Context, a *app.App, q, after string, limit int) ([]string, error) {
	rows, err := a.Deps.DB.Pool.Query(ctx, q, after, limit)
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
