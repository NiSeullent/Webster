-- 0050_compile_manifest.sql — A07 (compile): per-build index of the verified bundle.
-- compile.Reader.Manifest serves pages (key, title, slug, hidden, position — site_pages, ADR-0302), assets
-- (media.SiteResolver.InPublishedManifest), forms (sites.Reader.HasForm), components and the WIR site metadata from
-- this column instead of re-downloading and decoding the bundle. Written once when a build succeeds (ADR-0651).

ALTER TABLE site_builds ADD COLUMN manifest jsonb
  CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object');

ALTER TABLE site_builds ADD CONSTRAINT site_builds_succeeded_manifest
  CHECK (status <> 'succeeded' OR manifest IS NOT NULL);
