// Package pdata declares the personal-data contracts every module that stores personal data implements
// (server-modules.md §2.21, ADR-0303): exporters for the data export archive and erasers for account deletion.
// They live in a neutral package so that any module can implement them without importing privacy.
package pdata

import (
	"context"
	"io"
)

// ExportWriter receives files for the export ZIP. Paths are relative to the exporter's directory.
type ExportWriter interface {
	WriteJSON(path string, v any) error
	WriteFile(path string, r io.Reader) error
}

// Exporter contributes a directory (Name) to the data export.
type Exporter interface {
	Name() string // directory inside the ZIP, e.g. "sites"
	ExportUser(ctx context.Context, userID string, w ExportWriter) error
}

// Eraser removes data the FK cascade does not cover (objects, index docs, cache keys) or tombstones rows that are
// SET NULL. It MUST be idempotent; it is called before DELETE FROM users and may be retried after a crash.
type Eraser interface {
	Name() string
	EraseUser(ctx context.Context, userID string) error
}

// ExporterFunc adapts a function to Exporter.
type ExporterFunc struct {
	N string
	F func(ctx context.Context, userID string, w ExportWriter) error
}

func (e ExporterFunc) Name() string { return e.N }
func (e ExporterFunc) ExportUser(ctx context.Context, userID string, w ExportWriter) error {
	return e.F(ctx, userID, w)
}

// EraserFunc adapts a function to Eraser.
type EraserFunc struct {
	N string
	F func(ctx context.Context, userID string) error
}

func (e EraserFunc) Name() string                                       { return e.N }
func (e EraserFunc) EraseUser(ctx context.Context, userID string) error { return e.F(ctx, userID) }
