-- 0051_sites_restore_source.sql — A07 (sites): remember which version the working copy was restored from.
-- restoreVersion sets it; any later file write clears it; saveVersion copies it into
-- site_versions.restored_from_version_id (OpenAPI SiteVersionSummary.restored_from_version_id).

ALTER TABLE sites ADD COLUMN restored_from_version_id text
  REFERENCES site_versions (id) ON DELETE SET NULL;
