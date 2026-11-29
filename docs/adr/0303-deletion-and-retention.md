# ADR-0303: Soft vs. hard deletion, account erasure and retention

- Status: Accepted
- Date: 2026-11-29
- Related: docs/spec/data-model.md §7–§9, server/migrations/*

## Decision

1. **Account deletion** has a 14-day grace period. During it, `users.status = pending_deletion`, so policy hides all of
   the user's content as not found. Cancelling restores it. After the grace period, the privacy erasure job runs
   idempotent steps and finally runs `DELETE FROM users`. The FK actions are chosen so that this single delete
   removes all personal data:
   - `CASCADE` for owned content and relations (sites → files, versions, builds, pages, engagement; DMs sent;
     guestbook entries; follows; and so on).
   - `SET NULL` for references from other people's or legally retained records: comments (tombstoned
     before deletion, so the CHECK holds), orders, acquisitions, reports, moderation actions, file `updated_by`.
2. **Commercial records** (orders, order items, payments, acquisitions) are never deleted by user actions. They keep
   minimal snapshots for 5 years (Korean e-commerce record retention).
3. **Soft delete** (`deleted_at`) applies where users expect undo or where threads must keep their shape: sites (30 days,
   restorable), assets (7 days before the object is removed), comments and messages (tombstones), guestbook entries,
   stories. Everything else is hard-deleted.
4. **Immutable records**: `site_versions` (guard trigger), `listing_versions` (direct UPDATE/DELETE rejected),
   `audit_logs` (append-only and TRUNCATE-proof; only `audit_logs_purge()` deletes, after 400 days).
5. **`deletion_requests` has no FK to users**, so the record outlives the erasure it proves.

## Consequences

Modules MUST implement `privacy.Eraser` and `privacy.Exporter` (server-modules.md). Integration tests MUST delete a fully
populated user and assert that no row references the id, except the listed SET NULL and retention tables.
