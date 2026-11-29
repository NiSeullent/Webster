// Package search is the full-text search adapter: Meilisearch with namespace-prefixed indexes (`<ns>_<doctype>s`),
// falling back to a per-document-type Postgres source (trigram indexes, data-model.md §11) when Meilisearch is
// unavailable. Modules own their document types: they register settings and a fallback at wiring time, upsert or
// delete documents from their consumers, and post-filter results through policy (explore, server-modules.md §2.11).
package search

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/meilisearch/meilisearch-go"
)

// Document is one search document; it MUST contain a string "id".
type Document = map[string]any

// Query is a search request against one document type.
type Query struct {
	DocType string
	Text    string
	Filter  string // Meilisearch filter expression (fallbacks may ignore unknown filters)
	Limit   int
	Offset  int
}

// Hit is one result.
type Hit struct {
	ID  string
	Doc map[string]any
}

// Result of a query.
type Result struct {
	Hits  []Hit
	Total int
	// Fallback is true when the Postgres fallback answered.
	Fallback bool
}

// FallbackSource answers a query from Postgres (ILIKE/trigram) when Meilisearch is down.
type FallbackSource func(ctx context.Context, q Query) (Result, error)

// Settings configure an index.
type Settings struct {
	Searchable []string
	Filterable []string
	Sortable   []string
}

// Index is the module-facing interface (server-modules.md §2.1).
type Index interface {
	Upsert(ctx context.Context, docType string, docs []Document) error
	Delete(ctx context.Context, docType string, ids []string) error
	Query(ctx context.Context, q Query) (Result, error)
}

// ErrUnavailable is returned when Meilisearch is down and no fallback is registered.
var ErrUnavailable = errors.New("search: unavailable")

// Meili implements Index.
type Meili struct {
	client    meilisearch.ServiceManager
	ns        string
	log       *slog.Logger
	mu        sync.RWMutex
	fallbacks map[string]FallbackSource
	// WaitTasks makes Upsert/Delete wait for Meilisearch to apply the task (tests, seeding).
	WaitTasks bool
}

// New returns the adapter (no network call).
func New(url, key, namespace string, log *slog.Logger) *Meili {
	var opts []meilisearch.Option
	if key != "" {
		opts = append(opts, meilisearch.WithAPIKey(key))
	}
	return &Meili{client: meilisearch.New(url, opts...), ns: namespace, log: log, fallbacks: map[string]FallbackSource{}}
}

// IndexUID returns the namespaced index name for a document type ("site" → "a04_sites").
func (m *Meili) IndexUID(docType string) string {
	uid := docType + "s"
	if m.ns != "" {
		uid = m.ns + "_" + uid
	}
	return uid
}

// RegisterFallback installs the Postgres fallback for docType.
func (m *Meili) RegisterFallback(docType string, f FallbackSource) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fallbacks[docType] = f
}

// EnsureIndex creates the index (primary key "id") and applies settings. Safe to call repeatedly.
func (m *Meili) EnsureIndex(ctx context.Context, docType string, s Settings) error {
	uid := m.IndexUID(docType)
	t, err := m.client.CreateIndexWithContext(ctx, &meilisearch.IndexConfig{Uid: uid, PrimaryKey: "id"})
	if err == nil {
		_, _ = m.client.WaitForTaskWithContext(ctx, t.TaskUID, 50*time.Millisecond)
	}
	idx := m.client.Index(uid)
	if len(s.Filterable) > 0 {
		f := s.Filterable
		if _, err := idx.UpdateFilterableAttributesWithContext(ctx, &f); err != nil {
			return fmt.Errorf("search: filterable %s: %w", uid, err)
		}
	}
	if len(s.Searchable) > 0 {
		sa := s.Searchable
		if _, err := idx.UpdateSearchableAttributesWithContext(ctx, &sa); err != nil {
			return fmt.Errorf("search: searchable %s: %w", uid, err)
		}
	}
	if len(s.Sortable) > 0 {
		so := s.Sortable
		if _, err := idx.UpdateSortableAttributesWithContext(ctx, &so); err != nil {
			return fmt.Errorf("search: sortable %s: %w", uid, err)
		}
	}
	return nil
}

func (m *Meili) wait(ctx context.Context, t *meilisearch.TaskInfo) error {
	if !m.WaitTasks || t == nil {
		return nil
	}
	task, err := m.client.WaitForTaskWithContext(ctx, t.TaskUID, 25*time.Millisecond)
	if err != nil {
		return err
	}
	if task.Status == meilisearch.TaskStatusFailed {
		return fmt.Errorf("search: task %d failed: %s", task.UID, task.Error.Message)
	}
	return nil
}

// Upsert adds or replaces documents (idempotent by id, EV-12.2).
func (m *Meili) Upsert(ctx context.Context, docType string, docs []Document) error {
	if len(docs) == 0 {
		return nil
	}
	for _, d := range docs {
		if _, ok := d["id"].(string); !ok {
			return fmt.Errorf("search: document without string id in %s", docType)
		}
	}
	t, err := m.client.Index(m.IndexUID(docType)).AddDocumentsWithContext(ctx, docs, "id")
	if err != nil {
		return fmt.Errorf("search: upsert %s: %w", docType, err)
	}
	return m.wait(ctx, t)
}

// Delete removes documents by id.
func (m *Meili) Delete(ctx context.Context, docType string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	t, err := m.client.Index(m.IndexUID(docType)).DeleteDocumentsWithContext(ctx, ids)
	if err != nil {
		var me *meilisearch.Error
		if errors.As(err, &me) && me.StatusCode == 404 {
			return nil
		}
		return fmt.Errorf("search: delete %s: %w", docType, err)
	}
	return m.wait(ctx, t)
}

// Query searches Meilisearch, falling back to Postgres when it is unreachable.
func (m *Meili) Query(ctx context.Context, q Query) (Result, error) {
	if q.Limit <= 0 {
		q.Limit = 20
	}
	req := &meilisearch.SearchRequest{Limit: int64(q.Limit), Offset: int64(q.Offset)}
	if q.Filter != "" {
		req.Filter = q.Filter
	}
	resp, err := m.client.Index(m.IndexUID(q.DocType)).SearchWithContext(ctx, q.Text, req)
	if err == nil {
		out := Result{Total: int(resp.EstimatedTotalHits)}
		for _, h := range resp.Hits {
			doc, _ := h.(map[string]any)
			id, _ := doc["id"].(string)
			out.Hits = append(out.Hits, Hit{ID: id, Doc: doc})
		}
		return out, nil
	}
	var me *meilisearch.Error
	if errors.As(err, &me) && me.StatusCode == 404 {
		return Result{}, nil // index not created yet: no documents
	}
	m.mu.RLock()
	fb := m.fallbacks[q.DocType]
	m.mu.RUnlock()
	if fb == nil {
		return Result{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if m.log != nil {
		m.log.WarnContext(ctx, "search: meilisearch unavailable, using postgres fallback", "doc_type", q.DocType, "err", err)
	}
	r, ferr := fb(ctx, q)
	r.Fallback = true
	return r, ferr
}

// Healthy pings Meilisearch.
func (m *Meili) Healthy(ctx context.Context) error {
	h, err := m.client.HealthWithContext(ctx)
	if err != nil {
		return err
	}
	if h.Status != "available" {
		return fmt.Errorf("meilisearch status %q", h.Status)
	}
	return nil
}

// DeleteIndexes removes this namespace's indexes for the given doc types (test kit only).
func (m *Meili) DeleteIndexes(ctx context.Context, docTypes ...string) {
	for _, d := range docTypes {
		_, _ = m.client.DeleteIndexWithContext(ctx, m.IndexUID(d))
	}
}

// Client exposes the raw client for advanced module needs (facets, ranking rules).
func (m *Meili) Client() meilisearch.ServiceManager { return m.client }
