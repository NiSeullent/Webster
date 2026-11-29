// Package reqctx carries per-request metadata (request id, client IP, user agent, viewer) through context.Context so
// that low-level packages (audit, bus, logging) can read it without importing httpx.
package reqctx

import (
	"context"

	"webster/server/internal/platform/types"
)

type key int

const (
	metaKey key = iota
	viewerKey
)

// Meta is request metadata recorded in audit entries and event traces.
type Meta struct {
	RequestID   string
	IP          string // client IP after trusted-proxy resolution ("" when unknown)
	UserAgent   string
	Traceparent string
	OperationID string
}

// WithMeta stores m in ctx.
func WithMeta(ctx context.Context, m Meta) context.Context { return context.WithValue(ctx, metaKey, m) }

// MetaFrom returns the request metadata (zero value outside a request).
func MetaFrom(ctx context.Context) Meta {
	m, _ := ctx.Value(metaKey).(Meta)
	return m
}

// WithViewer stores the viewer in ctx.
func WithViewer(ctx context.Context, v types.Viewer) context.Context {
	return context.WithValue(ctx, viewerKey, v)
}

// Viewer returns the request viewer (anonymous outside a request).
func Viewer(ctx context.Context) types.Viewer {
	v, _ := ctx.Value(viewerKey).(types.Viewer)
	return v
}
