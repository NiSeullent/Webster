-- 0050_compile_manifest.sql — A07 (compile): per-build index of the verified bundle.
-- compile.Reader.Manifest serves pages (key, title, slug, hidden, position — site_pages, ADR-0302), assets
-- (media.SiteResolver.InPublishedManifest), forms (sites.Reader.HasForm), components and the WIR site metadata from
-- this column instead of re-downloading and decoding the bundle. The compile module writes it once when a build
-- succeeds (ADR-0651). It is nullable on purpose: rows inserted by other modules' test fixtures (or before this
-- migration) have no index, and readers treat a missing index as "no pages/assets/forms".

ALTER TABLE site_builds ADD COLUMN manifest jsonb
  CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object');
