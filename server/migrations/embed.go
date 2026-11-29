// Package migrations embeds the forward-only SQL migrations (data-model.md D-1.6).
//
// Numbering ranges per agent are fixed by ADR-0002: A04 0015–0029, A05 0030–0039, A06 0040–0049, A07 0050–0059,
// A08 0060–0069, A09 0070–0079, A10 0080–0089. A merged migration is never edited; the runner rejects checksum drift.
package migrations

import "embed"

// FS holds every NNNN_name.sql file of this directory.
//
//go:embed *.sql
var FS embed.FS
