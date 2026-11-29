-- 0012_marketplace.sql — listings of templates/components/designs, versions, acquisitions, reviews
-- Owner: A09 (marketplace). Spec: docs/spec/data-model.md §4.12
--
-- A listing version is an immutable copy of the exported source files taken from a site
-- project version, so later edits or deletion of the seller's project never change what
-- buyers installed. Installing copies the files into the buyer's own project (site_files).

CREATE TABLE marketplace_listings (
  id                 text PRIMARY KEY CHECK (wid_valid(id, 'lst_')),
  seller_id          text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('template', 'component', 'design')),
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  summary            text NOT NULL DEFAULT '' CHECK (length(summary) <= 200),
  description        text NOT NULL DEFAULT '' CHECK (length(description) <= 10000),
  source_site_id     text REFERENCES sites (id) ON DELETE SET NULL,
  -- Live demo: a published site rendering the listing (optional).
  demo_site_id       text REFERENCES sites (id) ON DELETE SET NULL,
  cover_asset_id     text REFERENCES assets (id) ON DELETE SET NULL,
  category           text CHECK (category ~ '^[a-z][a-z0-9_]{1,31}$'),
  tags               text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
  price_amount       bigint NOT NULL DEFAULT 0 CHECK (price_amount >= 0),
  currency           text NOT NULL DEFAULT 'KRW' CHECK (currency ~ '^[A-Z]{3}$'),
  license            text NOT NULL DEFAULT 'personal' CHECK (license IN ('personal', 'commercial', 'cc0', 'cc_by')),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unlisted', 'removed')),
  current_version_id text,
  acquisition_count  integer NOT NULL DEFAULT 0 CHECK (acquisition_count >= 0),
  rating_count       integer NOT NULL DEFAULT 0 CHECK (rating_count >= 0),
  rating_sum         integer NOT NULL DEFAULT 0 CHECK (rating_sum >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  published_at       timestamptz,
  CHECK (status NOT IN ('published', 'unlisted') OR current_version_id IS NOT NULL)
);
CREATE INDEX marketplace_listings_browse ON marketplace_listings (kind, published_at DESC, id) WHERE status = 'published';
CREATE INDEX marketplace_listings_popular ON marketplace_listings (acquisition_count DESC, id) WHERE status = 'published';
CREATE INDEX marketplace_listings_category ON marketplace_listings (category, published_at DESC) WHERE status = 'published';
CREATE INDEX marketplace_listings_tags ON marketplace_listings USING gin (tags) WHERE status = 'published';
CREATE INDEX marketplace_listings_title_trgm ON marketplace_listings USING gin (title gin_trgm_ops) WHERE status = 'published';
CREATE INDEX marketplace_listings_seller ON marketplace_listings (seller_id, updated_at DESC);
CREATE TRIGGER marketplace_listings_touch BEFORE UPDATE ON marketplace_listings
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE listing_versions (
  id                text PRIMARY KEY CHECK (wid_valid(id, 'lsv_')),
  listing_id        text NOT NULL REFERENCES marketplace_listings (id) ON DELETE CASCADE,
  version           text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  source_version_id text REFERENCES site_versions (id) ON DELETE SET NULL,
  -- Exported symbol (template/component/design name), e.g. "Portfolio".
  entry             text NOT NULL CHECK (entry ~ '^[A-Z][A-Za-z0-9_]{0,63}$'),
  -- Immutable copy: {"files":[{"path","kind","content"}], "assets":[{"path","assetId"}]}
  files             jsonb NOT NULL CHECK (jsonb_typeof(files) = 'object' AND files ? 'files'),
  source_hash       text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  -- Build that proved the version compiles (compile gate at listing-version creation).
  check_build_id    text REFERENCES site_builds (id) ON DELETE SET NULL,
  changelog         text NOT NULL DEFAULT '' CHECK (length(changelog) <= 2000),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, version)
);
CREATE INDEX listing_versions_listing ON listing_versions (listing_id, created_at DESC);
-- Immutable: direct UPDATE/DELETE are rejected; FK actions (listing cascade, SET NULL of
-- source_version_id/check_build_id) run inside RI triggers (depth > 0) and are allowed.
CREATE TRIGGER listing_versions_append_only BEFORE UPDATE OR DELETE ON listing_versions
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION forbid_mutation();

ALTER TABLE marketplace_listings ADD CONSTRAINT marketplace_listings_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES listing_versions (id) ON DELETE SET NULL;

-- A buyer's right to use a listing (free or paid). Retained as a commercial record.
CREATE TABLE acquisitions (
  id                 text PRIMARY KEY CHECK (wid_valid(id, 'acq_')),
  listing_id         text REFERENCES marketplace_listings (id) ON DELETE SET NULL,
  buyer_id           text REFERENCES users (id) ON DELETE SET NULL,
  listing_version_id text REFERENCES listing_versions (id) ON DELETE SET NULL,
  status             text NOT NULL DEFAULT 'completed' CHECK (status IN ('pending_payment', 'completed', 'refunded')),
  price_amount       bigint NOT NULL CHECK (price_amount >= 0),
  currency           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  listing_snapshot   jsonb NOT NULL CHECK (jsonb_typeof(listing_snapshot) = 'object'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  completed_at       timestamptz
);
CREATE UNIQUE INDEX acquisitions_one_per_buyer ON acquisitions (listing_id, buyer_id)
  WHERE status <> 'refunded' AND listing_id IS NOT NULL AND buyer_id IS NOT NULL;
CREATE INDEX acquisitions_buyer ON acquisitions (buyer_id, created_at DESC) WHERE buyer_id IS NOT NULL;
CREATE INDEX acquisitions_listing ON acquisitions (listing_id, created_at DESC) WHERE listing_id IS NOT NULL;

ALTER TABLE payments ADD CONSTRAINT payments_acquisition_fk
  FOREIGN KEY (acquisition_id) REFERENCES acquisitions (id) ON DELETE CASCADE;

-- Installs of an acquired listing version into one of the buyer's site projects.
CREATE TABLE listing_installs (
  acquisition_id     text NOT NULL REFERENCES acquisitions (id) ON DELETE CASCADE,
  site_id            text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  listing_version_id text REFERENCES listing_versions (id) ON DELETE SET NULL,
  -- Directory inside the project where files were copied, e.g. "vendor/portfolio".
  install_path       text NOT NULL CHECK (install_path ~ '^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,99}$' AND install_path !~ '\.\.'),
  installed_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (acquisition_id, site_id)
);
CREATE INDEX listing_installs_site ON listing_installs (site_id);

CREATE TABLE listing_reviews (
  id         text PRIMARY KEY CHECK (wid_valid(id, 'rev_')),
  listing_id text NOT NULL REFERENCES marketplace_listings (id) ON DELETE CASCADE,
  author_id  text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  rating     smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body       text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  seller_reply text CHECK (length(seller_reply) <= 2000),
  status     text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, author_id)
);
CREATE INDEX listing_reviews_listing ON listing_reviews (listing_id, created_at DESC, id) WHERE status = 'visible';
CREATE TRIGGER listing_reviews_touch BEFORE UPDATE ON listing_reviews FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
