package explore

import (
	"context"
	"fmt"
	"sort"
)

// Reindexer rebuilds the search indexes from the source of truth (Postgres, through the owning modules). It is
// what `webster admin reindex` runs after a restore that lost the Meilisearch volume (docs/ops/restore.md). explore
// owns no tables, so the caller enumerates the candidate ids per document type; every document is re-read and the
// listing rules are applied exactly as by the explore-indexer consumer (private, friends-only, unlisted, removed and
// suspended content is never indexed).
type Reindexer interface {
	// DocTypes lists the indexed document types: user, site, story, tag and the module-provided ones.
	DocTypes() []string
	// ResetIndexes deletes this namespace's indexes of docTypes (recreated with their settings on first write).
	ResetIndexes(ctx context.Context, docTypes ...string) error
	// Reindex re-reads and upserts (or removes) the documents. Site documents also refresh their tags.
	Reindex(ctx context.Context, docType string, ids []string) (indexed int, err error)
	// ReindexTrendingTags refreshes the tag documents of the most used tags.
	ReindexTrendingTags(ctx context.Context) error
}

var _ Reindexer = (*Module)(nil)

// DocTypes implements Reindexer.
func (m *Module) DocTypes() []string {
	out := []string{DocUser, DocSite, DocStory, DocTag}
	m.mu.Lock()
	var extra []string
	for t := range m.sources {
		extra = append(extra, t)
	}
	m.mu.Unlock()
	sort.Strings(extra)
	return append(out, extra...)
}

// ResetIndexes implements Reindexer.
func (m *Module) ResetIndexes(ctx context.Context, docTypes ...string) error {
	if m.d.Search == nil {
		return fmt.Errorf("explore: no search engine configured")
	}
	m.d.Search.DeleteIndexes(ctx, docTypes...)
	m.mu.Lock()
	for _, t := range docTypes {
		delete(m.ensured, t)
	}
	m.mu.Unlock()
	return nil
}

// Reindex implements Reindexer.
func (m *Module) Reindex(ctx context.Context, docType string, ids []string) (int, error) {
	n := 0
	for _, id := range ids {
		if err := m.reindex(ctx, docType, id); err != nil {
			return n, fmt.Errorf("reindex %s %s: %w", docType, id, err)
		}
		n++
	}
	return n, nil
}

// ReindexTrendingTags implements Reindexer.
func (m *Module) ReindexTrendingTags(ctx context.Context) error { return m.reindexTrendingTags(ctx) }
