-- 0060_share_link_site_index.sql — share (A08)
-- share-cleanup disables the live short links of a deleted site (webster.site.deleted): index that lookup.
CREATE INDEX share_links_site ON share_links (site_id) WHERE site_id IS NOT NULL AND disabled_at IS NULL;
