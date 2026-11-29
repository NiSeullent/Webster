# ADR 0751 — Marketplace: compile gate, installation and acquisition rules

- Status: Accepted
- Date: 2026-11-29
- Owner: A09
- Spec: server-modules.md §2.19; data-model.md §4.12; openapi.yaml (marketplace tag); docs/status/A07a.md

## Decisions

1. **A listing version is a whole project version.** `listing_versions.files` holds every file of the source version
   (`sites.Projects.SnapshotForListing`), including its `main.wview`, which is the listing's **demo**.
2. **Compile gate** (createListing, createListingVersion): the source version belongs to the caller's site; a file of
   the listing kind declares `entry` (`template X` in a `.wtemplate`, `component X` in a `.wcomp`, `design X` in a
   `.wdesign`); the demo `main.wview` imports the entry; the version compiles in the **server sandbox** as a release build
   of the source site (`compile.Service.Compile` with `compile.Sites.VersionSources` — the bundle is never taken from the
   client; a cached release build of the same sources is reused); and the build has no `WV4406` "unused import" for the
   entry. Reason: the compiler only type-checks a template or component **where it is used** (an unused template import is
   info-only and its body is not checked), so "a synthetic project that imports entry" (server-modules.md §2.19) would
   accept broken templates. The demo proves the entry compiles in a real instantiation. `check_build_id` records the build.
   Failures: 422 `not_supported` (entry/demo rules) or 422 `compile_failed` with `details.diagnostics`.
3. **Install** copies the library files (every non-`.wview` file) of the requested version (default: the listing's
   current version, so buyers get updates) into the buyer's project under `install_path` (default
   `vendor/<slug of title>`, falling back to the listing id for non-ASCII titles) through `sites.Projects.WriteFiles`
   (409 on existing paths unless `overwrite`), and records `listing_installs`. It never publishes.
4. **createSite.from_acquisition_id** (`sites.AcquisitionSource`) copies **all** files, the demo included, so the new
   project compiles and publishes as the seller's demo did.
5. **Acquisition.** One live acquisition per (listing, buyer) (409 `already_exists`); sellers cannot acquire their own
   listing (409). Free listings complete at once. Paid ones charge through `business.Payments` inside the acquisition
   transaction: `succeeded` → `completed` (+ `acquisition_count`), `requires_action` → `pending_payment` (completed by the
   `marketplace-payments` consumer of `webster.business.payment_updated`), a decline rolls back (422 `payment_failed`).
   A pending acquisition whose payment did not succeed is charged again on the next attempt. Install/createSite require
   `completed` (422 `payment_required`).
6. **Visibility.** Published and unlisted listings are visible unless the viewer cannot see the seller at all
   (`policy.CanViewProfile` → none); drafts are the seller's; withdrawn (`removed`) listings stay visible to their buyers.
   `deleteListing` deletes drafts without acquisitions and marks the rest `removed`.
7. **Browse** sorts by popularity, recency or rating with an **offset cursor** (signed, endpoint-scoped) because the rating
   sort is computed; listings of sellers hidden from the viewer are skipped page by page.
8. **Reviews** are for buyers with a completed acquisition, one per listing; `rating_count`/`rating_sum` are maintained in
   the same transaction; sellers reply once.

## Consequences

Asset bindings are recorded with the version but not copied into buyers' projects (a listing whose files use `asset()`
needs the buyer to upload the same paths). No new migration was needed (0012 suffices).
