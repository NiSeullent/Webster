// Package explore owns discovery (server-modules.md §2.11): the explore-indexer consumer that keeps the Meilisearch
// documents (namespace-prefixed indexes `<ns>_users`, `<ns>_sites`, `<ns>_stories`, `<ns>_tags`, …) in line with the
// listing rules, unified search with a type filter, trending tags and categories. It owns no tables: the Postgres
// fallback and the tag/category pages read the feed catalog (feed.Catalog). Unlisted and private content is never
// indexed, and every hit is re-checked through policy on read. Decisions: ADR-0555.
package explore

import (
	"context"

	"webster/server/internal/platform/search"
	"webster/server/internal/platform/types"
)

// DocSource lets a module own a search document type without explore knowing its tables (business, product,
// service, listing from A09). Provide it through Sources.AddDocSource in Wire.
type DocSource interface {
	// Document re-reads the source and returns the document to index; ok=false deletes it (not listable any more).
	Document(ctx context.Context, id string) (doc search.Document, ok bool, err error)
	// Render returns the hit payload (OpenAPI BusinessSummary / ProductSummary / ServiceSummary …) of the ids the
	// viewer may see; others are omitted.
	Render(ctx context.Context, v types.Viewer, ids []string) (map[string]any, error)
	// Settings are the index settings (searchable/filterable attributes).
	Settings() search.Settings
}

// Sources is provided by explore. Doc types: "business", "product", "service", "listing".
type Sources interface {
	AddDocSource(docType string, s DocSource)
}
