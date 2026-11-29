-- 0009_share.sql — short share links and click counters
-- Owner: A08 (share). Spec: docs/spec/data-model.md §4.9
--
-- Canonical share URLs are id-based (/s/<siteId>[/<pageSlug>], /st/<storyId>, /@handle) and
-- need no row. A share link adds a short code https://<host>/c/<code> (/l is the external link
-- shim, runtime.md R-10.7) that redirects to the canonical URL after an access check at
-- resolve time: a code never grants access the viewer would not otherwise have.

CREATE TABLE share_links (
  -- base62, 7..12 chars, random (not sequential).
  code            text PRIMARY KEY CHECK (code ~ '^[0-9A-Za-z]{7,12}$'),
  target_type     text NOT NULL CHECK (target_type IN ('site', 'page', 'story', 'profile', 'collection', 'listing')),
  target_id       text NOT NULL CHECK (
                    (target_type = 'site'       AND wid_valid(target_id, 'sit_')) OR
                    (target_type = 'page'       AND wid_valid(target_id, 'pag_')) OR
                    (target_type = 'story'      AND wid_valid(target_id, 'sto_')) OR
                    (target_type = 'profile'    AND wid_valid(target_id, 'usr_')) OR
                    (target_type = 'collection' AND wid_valid(target_id, 'col_')) OR
                    (target_type = 'listing'    AND wid_valid(target_id, 'lst_'))),
  -- Containing site for site/page/story targets (cascade on site hard delete).
  site_id         text REFERENCES sites (id) ON DELETE CASCADE,
  created_by      text REFERENCES users (id) ON DELETE SET NULL,
  channel         text NOT NULL DEFAULT 'link' CHECK (channel IN ('link', 'qr', 'native', 'dm', 'embed', 'other')),
  click_count     bigint NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  last_clicked_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz,
  disabled_at     timestamptz,
  CHECK (target_type NOT IN ('site', 'page', 'story') OR site_id IS NOT NULL)
);
-- Re-use: the same user sharing the same target on the same channel gets the same code.
CREATE UNIQUE INDEX share_links_reuse ON share_links (created_by, target_type, target_id, channel)
  WHERE created_by IS NOT NULL AND disabled_at IS NULL;
CREATE INDEX share_links_target ON share_links (target_type, target_id);
CREATE INDEX share_links_creator ON share_links (created_by, created_at DESC) WHERE created_by IS NOT NULL;

-- Daily click aggregates (counters are flushed from Valkey; no per-click personal data).
CREATE TABLE share_link_daily (
  code   text NOT NULL REFERENCES share_links (code) ON DELETE CASCADE,
  day    date NOT NULL,
  clicks integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  unique_visitors integer NOT NULL DEFAULT 0 CHECK (unique_visitors >= 0),
  PRIMARY KEY (code, day)
);
