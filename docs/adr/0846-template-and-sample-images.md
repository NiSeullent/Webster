# ADR 0846 — Bundled images for templates, starters and samples

- Status: Accepted
- Date: 2026-11-29

## Context

No official template, starter or sample site had an image: profile templates showed initials, the Gallery portfolio
showed colour swatches where its design calls for photographs of the work. Images in a project are assets
(`asset("…")` → bound media uploads, WV4303 in release builds), so bundling them needs a path through the asset
pipeline, not just files in a folder.

## Decision

1. **Templates** (additive, backward compatible): `Personal(photo: image? = none)` and `LinkInBio(photo: image? =
   none)` pass it to `Avatar(src:)`; `Gallery` has a new slot `shots: list<Shot>` (`type Shot = { image: image,
   caption: string }`) shown as the home hero (first shot) and a grid on the Work page.
2. **Images** are generated procedurally (no third-party content, deterministic) by
   `packages/templates/scripts/genimages.go` (Go standard library only): five starter JPEGs (10–21 KB) and the
   personal sample's photo. Canonical location `packages/templates/starter-assets/<starter>/<project path>`; byte
   copies in `packages/cli/template-assets/` (embedded base64 into `wv.mjs` by `gen-templates.mjs`) and
   `server/internal/sites/starter_assets/` (go:embed). A templates test checks the copies, that every `asset("…")` of a
   starter is bundled, and that each image is a small JPEG.
3. **Pipeline.** `wv init --template <t>` writes the images next to `main.wview`. `createSite` with a starter imports
   them after the site is committed through the new `media.Writer.Import(owner, site, path, bytes)` — the same code as
   `uploadMedia` (sniffing, purpose/size limits, ADR-0843 processing, BlurHash, quota, `media.uploaded`). A failed
   import is logged and does not undo the site (the project then shows WV4303 for that path). The seeder separates a
   sample's source files from its images and imports the images the same way (409 on re-runs is ignored).

## Consequences

- Starter sites publish with real, processed images (placeholders included) and anonymous viewers can load them once
  the site is public (`InPublishedManifest`).
- New internal API `media.Writer.Import`. No OpenAPI, WIR, components or migration change.
