// Package logx configures structured logging (log/slog) and attaches request metadata to log records.
package logx

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"

	"webster/server/internal/platform/reqctx"
)

// New returns a logger writing to w (stderr when nil) in the given format ("json" or "text") and level.
func New(w io.Writer, format, level string) *slog.Logger {
	if w == nil {
		w = os.Stderr
	}
	opts := &slog.HandlerOptions{Level: ParseLevel(level)}
	var h slog.Handler
	if format == "json" {
		h = slog.NewJSONHandler(w, opts)
	} else {
		h = slog.NewTextHandler(w, opts)
	}
	return slog.New(&ctxHandler{Handler: h})
}

// ParseLevel maps debug|info|warn|error to a slog level (info by default).
func ParseLevel(s string) slog.Level {
	switch strings.ToLower(s) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	}
	return slog.LevelInfo
}

// Discard is a logger that drops everything (tests).
func Discard() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// ctxHandler adds request_id (and user_id when known) from the context to every record.
type ctxHandler struct{ slog.Handler }

func (h *ctxHandler) Handle(ctx context.Context, r slog.Record) error {
	if ctx != nil {
		if m := reqctx.MetaFrom(ctx); m.RequestID != "" {
			r.AddAttrs(slog.String("request_id", m.RequestID))
		}
		if v := reqctx.Viewer(ctx); v.UserID != "" {
			r.AddAttrs(slog.String("user_id", v.UserID))
		}
	}
	return h.Handler.Handle(ctx, r)
}

func (h *ctxHandler) WithAttrs(a []slog.Attr) slog.Handler {
	return &ctxHandler{Handler: h.Handler.WithAttrs(a)}
}

func (h *ctxHandler) WithGroup(name string) slog.Handler {
	return &ctxHandler{Handler: h.Handler.WithGroup(name)}
}
