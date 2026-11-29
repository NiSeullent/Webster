# ADR-0306: Publish flow, compile trust and story creation

- Status: Accepted
- Date: 2026-11-29
- Related: brief §4 (server compiles via `wv compile --json`, never trusts client bundles), runtime.md R-3.1

## Decision

- Publishing requires `POST /v1/studio/sites/{siteId}/publish {versionId, confirm: true}`. The server compiles a **release**
  build of that immutable version **synchronously**, or reuses a succeeded release build of the same site with the same `sourceHash`, the same asset
  bindings (`site_versions.source.assets`, which `sourceHash` does not cover, wir.md §9.4) and the same compiler version. It then switches `site_publications.current`, updates `sites.published_build_id`, upserts
  `site_pages` (ADR-0302) and emits `webster.site.published`. All of this happens in one transaction after the compile.
  A compile failure returns 422 `compile_failed` with diagnostics, and the current publication is unchanged.
- Client-compiled bundles are only ever used for Preview Mode in memory (`buildId = "preview"`). The API has no endpoint
  to upload a bundle.
- `PublicSite.build.integrity` is `site_builds.content_hash` (= manifest `contentHash`), delivered out of band.
- **Stories**: `POST /v1/stories {siteId, versionId, hours}` publishes a `story`-kind site version and creates the
  `stories` row atomically. Expiry is `published_at + hours` (default 24, max 168).
- **Visibility changes** take effect immediately through `sites.visibility`. Republishing is not needed.
  `site_publications.visibility` is informational history.

## Consequences

Publish latency includes compile time (bounded by the compile sandbox limit, default 10 s). Studio SHOULD compile a
release build while the owner reviews the publish dialog, so that publish usually hits the cache.
