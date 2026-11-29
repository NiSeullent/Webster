# ADR-0652: sites module — implementation choices and interpretations

- Status: Accepted
- Date: 2026-11-29
- Owner: A07a
- Related: server-modules.md §2.6, data-model.md §4.3, ADR-0302, ADR-0306, ADR-0502

## Decisions

1. **No import cycle with compile.** `sites` imports `compile` (Service, Reader, Purger, types). `compile` declares
   the consumer-side interface `compile.Sites` (SiteRef, WorkingCopy, VersionSources) which `sites` provides
   (server-modules.md M-1.3).
2. **Bootstrap defaults replaced** (ADR-0502) by providing the same contracts: `media.SiteResolver` (real
   `InPublishedManifest` over the current publication's build index), `users.ProfileSiteValidator`, moderation target
   resolvers `site` **and** `page`, plus a `media.UsageChecker` (an asset of the current publication cannot be
   deleted: 409). The bootstrap `sites{}` code is now unreachable but left in A04's file.
3. **Additive API**: `sites.Reader.Ref(ctx, id) (policy.SiteRef, ok, error)` and `Site.Ref()` give other modules the
   policy input (the spec's "Reader implements policy.SiteSource"; there is no such interface in `policy`).
   `sites.AcquisitionSource` (consumer-declared) lets marketplace (A09) back `createSite.from_acquisition_id`;
   without a provider that field is 422 `not_supported`.
4. **Publish** (`Publisher.Publish`): ownership (CanEditSite) → removed sites are 403 `forbidden` for the owner too
   (P-3.1) → version must belong to the site (404) → `compile.Service.Compile(release, wait)` (busy → 503
   `unavailable`; failure → 422 `compile_failed` with `details.diagnostics`, `build_id`, `failure_reason`) → in one
   transaction (the caller's when `tx` is given — stories): lock the site, supersede the current publication, insert
   the new one, set state/published_build_id/visibility/timestamps, upsert `site_pages` (all set `present=false`, then
   upsert by `(site_id, page_key)` so ids are stable and slugs unique among present pages), adjust
   `profiles.site_count` on the draft/unpublished → published transition, enqueue `site.published` (and
   `site.visibility_changed`), audit `site.publish` (and `site.visibility_change`).
5. **Confirmation**: `publishSite`/`unpublishSite` are registered with `SkipBodyValidation` so that a missing or false
   `confirm` is 422 `confirmation_required` (the schema's `const: true` would otherwise produce a generic 400); the
   body is still decoded strictly.
6. **Files**: content above 524 288 characters is rejected by the contract validator (400); content within that many
   characters but above 512 KiB of UTF-8 is 413 `payload_too_large`; project limits (500 files, 5 MiB) are 413
   `quota_exceeded`. Every write increments `sites.draft_revision` and clears the restore marker. `putSiteFile`
   accepts a 4 MiB JSON body (escaped content).
7. **Versions**: `site_versions.source = {files:[{path,kind,content}], assets:[{path, asset_id}]}`; the asset map is
   the project's live `assets.path` bindings at save time. A version of an empty project is 422 `not_supported`.
   `restoreVersion` replaces the working copy (revisions continue per path) and sets
   `sites.restored_from_version_id` (migration 0051), which the next `saveVersion` copies into
   `site_versions.restored_from_version_id`.
8. **Slugs**: default slug = ASCII-slugified title (`site` when nothing remains, e.g. a Korean title), de-duplicated
   per owner with `-2`, `-3`…; an explicit duplicate is 409 `conflict`. Restoring a site whose slug was taken
   meanwhile is 409.
9. **Tags**: normalised to lowercase, 1–40 characters without whitespace, `#`, `,`, `/`; at most 10; blocked tags
   (`tags.blocked`) are 400. `tags.site_count` counts `site_tags` rows (maintained transactionally); every added or
   removed tag emits `search.index {doc_type: tag}`; a settings change of a published site emits
   `search.index {doc_type: site}`. Tags are owned by settings; `site.tags` in WIR source is not synced.
10. **Starters**: `createSite.starter` writes `main.wview` from the CLI templates with the site's title and kind written
    into the `site { }` block (ADR-0650 §7).
11. **Forms** (`submitForm`): CanViewSite (404/401) → `not_published` for an unpublished site reached by its owner →
    rate class `form` with subject `<user id | ip>:<site id>` (10/min, 100/day) → `build_id` must be the current
    publication's build or a superseded one ended < 10 min ago, and the form id must be in that build's manifest; both
    violations are 422 `not_supported` (no more specific canonical code exists). Field names, count and value types
    are re-checked in the handler (the contract validator does not enforce `propertyNames`). Form contents are never
    logged or audited.
12. **Deletion**: `deleteSite` unpublishes in the same transaction (`site.unpublished` + `site.deleted {hard:false}`);
    `sites.purge_deleted` (daily) deletes the bundles (compile.Purger) and the row after 30 days and emits
    `site.deleted {hard:true}`. The privacy eraser `sites.bundles` deletes a user's bundle objects; the exporter
    `sites` writes `sites/<id>/site.json`, `files/…`, `versions/<n>.json`, `bundle.wvb`, `form_submissions.json`.
13. **Moderation**: consumer `sites-moderation` on `moderation.action_applied` / `action_reversed`: `remove_content`
    on a site sets `removed_at`, `restore_content` or reversing a removal clears it (idempotent via `bus.Once`).

## Not done here

`compile.completed` "Studio status cache" consumer (Studio polls `getBuild` or listens on `/v1/ws` once A06 forwards
the event); public read routes (`getPublicSite`, `getSiteBundle`, `listSitePages`, `listUserSites`) belong to share (A08).
