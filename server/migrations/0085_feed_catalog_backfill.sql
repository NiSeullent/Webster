-- 0085_feed_catalog_backfill.sql — backfill of the feed listing catalog (A10, integration backlog #15; ADR-0820)
--
-- feed_sites (0030) is maintained by the feed-catalog consumer from webster.site.* events. Sites published before the
-- catalog existed (Stage-A databases, samples seeded by an older binary) never produced such an event for it and
-- were missing from Home, Feed and Explore. This inserts the row the consumer's Sync would write for every live,
-- listable publication that has none. Idempotent (ON CONFLICT DO NOTHING); later changes keep flowing through the
-- consumer, and every read still re-checks policy (the catalog is never authoritative).

INSERT INTO feed_sites (site_id, owner_id, kind, visibility, category, tags, title, description, page_count, build_id,
                        published_at, first_published_at, synced_at)
SELECT s.id, s.owner_id, s.kind, s.visibility, s.category,
       coalesce((SELECT array_agg(t.tag ORDER BY t.position, t.tag) FROM site_tags t WHERE t.site_id = s.id), '{}'),
       s.title, s.description,
       (SELECT count(*) FROM site_pages p WHERE p.site_id = s.id AND p.present AND NOT p.hidden),
       s.published_build_id, s.last_published_at, s.first_published_at, now()
FROM sites s
WHERE s.state = 'published' AND s.published_build_id IS NOT NULL AND s.last_published_at IS NOT NULL
  AND s.deleted_at IS NULL AND s.removed_at IS NULL
  AND s.visibility IN ('public', 'followers', 'friends')
ON CONFLICT (site_id) DO NOTHING;
