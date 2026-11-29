-- 0003_sites.sql — site projects (Studio), versions, builds, publications, pages, assets, tags
-- Owners: A07 (sites/compile), A04 (assets/media). Spec: docs/spec/data-model.md §4.3

-- ---------------------------------------------------------------------------
-- Sites (stable id, handle-independent)
-- ---------------------------------------------------------------------------

CREATE TABLE sites (
  id                 text PRIMARY KEY CHECK (wid_valid(id, 'sit_')),
  owner_id           text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('profile', 'story', 'portfolio', 'business', 'page')),
  visibility         text NOT NULL DEFAULT 'private'
                     CHECK (visibility IN ('public', 'unlisted', 'followers', 'friends', 'private')),
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description        text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  -- Owner-scoped vanity slug: /@handle/<slug> resolves to /s/<id>. Never part of the id URL.
  slug               text NOT NULL CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$'),
  lang               text NOT NULL DEFAULT 'ko-KR' CHECK (length(lang) BETWEEN 2 AND 35),
  category           text CHECK (category ~ '^[a-z][a-z0-9_]{1,31}$'),
  cover_asset_id     text,
  comments_enabled   boolean NOT NULL DEFAULT true,
  reactions_enabled  boolean NOT NULL DEFAULT true,
  -- Publication state (denormalised from site_publications for the hot read path).
  state              text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published', 'unpublished')),
  published_build_id text,
  first_published_at timestamptz,
  last_published_at  timestamptz,
  head_version_id    text,
  -- Incremented on every working-copy file change (compile cache key, optimistic concurrency).
  draft_revision     bigint NOT NULL DEFAULT 0 CHECK (draft_revision >= 0),
  template_listing_id text CHECK (template_listing_id IS NULL OR wid_valid(template_listing_id, 'lst_')),
  -- Moderation removal (content_flags holds the detail); removed sites behave as not_found.
  removed_at         timestamptz,
  -- Owner soft delete; hard-deleted by the purge job 30 days later.
  deleted_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'published') = (published_build_id IS NOT NULL))
);
CREATE UNIQUE INDEX sites_owner_slug ON sites (owner_id, slug) WHERE deleted_at IS NULL;
-- One profile site per user.
CREATE UNIQUE INDEX sites_one_profile ON sites (owner_id) WHERE kind = 'profile' AND deleted_at IS NULL;
CREATE INDEX sites_owner_recent ON sites (owner_id, updated_at DESC, id) WHERE deleted_at IS NULL;
CREATE INDEX sites_owner_published ON sites (owner_id, last_published_at DESC, id)
  WHERE state = 'published' AND deleted_at IS NULL AND removed_at IS NULL;
-- Explore / feed candidate scan: listed sites only (public + published + live).
CREATE INDEX sites_listed ON sites (last_published_at DESC, id)
  WHERE state = 'published' AND visibility = 'public' AND deleted_at IS NULL AND removed_at IS NULL;
CREATE INDEX sites_category ON sites (category, last_published_at DESC)
  WHERE state = 'published' AND visibility = 'public' AND deleted_at IS NULL AND removed_at IS NULL;
CREATE INDEX sites_title_trgm ON sites USING gin (title gin_trgm_ops) WHERE deleted_at IS NULL;
CREATE INDEX sites_purge ON sites (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TRIGGER sites_touch BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Working copy: project source files
-- ---------------------------------------------------------------------------

CREATE TABLE site_files (
  site_id    text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  -- Project-relative POSIX path, max depth 8, no "..", must end with the kind extension.
  path       text NOT NULL CHECK (
               length(path) <= 200
               AND path ~ '^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}/){0,8}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$'
               AND path !~ '(^|/)\.\.?(/|$)'),
  kind       text NOT NULL CHECK (kind IN ('wview', 'wcomp', 'wdesign', 'wtemplate')),
  content    text NOT NULL,
  bytes      integer NOT NULL CHECK (bytes BETWEEN 0 AND 524288),
  sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- Per-file revision for If-Match / ETag optimistic concurrency.
  revision   integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by text REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, path),
  CHECK (right(path, length(kind) + 1) = '.' || kind)
);
CREATE TRIGGER site_files_touch BEFORE UPDATE ON site_files FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Immutable versions (snapshots of the working copy)
-- ---------------------------------------------------------------------------

CREATE TABLE site_versions (
  id                     text PRIMARY KEY CHECK (wid_valid(id, 'ver_')),
  site_id                text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  number                 integer NOT NULL CHECK (number >= 1),
  message                text NOT NULL DEFAULT '' CHECK (length(message) <= 500),
  author_id              text REFERENCES users (id) ON DELETE SET NULL,
  -- Canonical source snapshot: {"files":[{"path":"…","kind":"wview","content":"…"}…]}
  -- sorted by path; plus the project asset map {"assets":[{"path":"…","assetId":"ast_…"}]}.
  source                 jsonb NOT NULL CHECK (jsonb_typeof(source) = 'object' AND source ? 'files'),
  -- sha256 hex of the canonical source set (language.md §14.3; equals bundle manifest.sourceHash).
  source_hash            text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  file_count             integer NOT NULL CHECK (file_count BETWEEN 1 AND 500),
  source_bytes           integer NOT NULL CHECK (source_bytes BETWEEN 0 AND 5242880),
  restored_from_version_id text REFERENCES site_versions (id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, number)
);
CREATE INDEX site_versions_site_recent ON site_versions (site_id, number DESC);

-- Versions are immutable. Only FK-driven nulling of author_id / restored_from_version_id
-- (ON DELETE SET NULL) is allowed; deletion happens only via the site cascade.
CREATE FUNCTION site_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.number IS DISTINCT FROM OLD.number OR NEW.message IS DISTINCT FROM OLD.message
     OR NEW.source IS DISTINCT FROM OLD.source OR NEW.source_hash IS DISTINCT FROM OLD.source_hash
     OR NEW.file_count IS DISTINCT FROM OLD.file_count OR NEW.source_bytes IS DISTINCT FROM OLD.source_bytes
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.author_id IS NOT NULL AND NEW.author_id IS DISTINCT FROM OLD.author_id)
     OR (NEW.restored_from_version_id IS NOT NULL
         AND NEW.restored_from_version_id IS DISTINCT FROM OLD.restored_from_version_id) THEN
    RAISE EXCEPTION 'site_versions rows are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_versions_immutable BEFORE UPDATE ON site_versions
  FOR EACH ROW EXECUTE FUNCTION site_versions_guard();

ALTER TABLE sites ADD CONSTRAINT sites_head_version_fk
  FOREIGN KEY (head_version_id) REFERENCES site_versions (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Builds (server-side compile results; bundles live in object storage)
-- ---------------------------------------------------------------------------

CREATE TABLE site_builds (
  id               text PRIMARY KEY CHECK (wid_valid(id, 'bld_')),
  site_id          text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  -- release builds compile a saved version (version_id set at creation; app-enforced because
  -- the FK is nulled during site cascade); preview builds compile the working copy.
  kind             text NOT NULL CHECK (kind IN ('preview', 'release')),
  version_id       text REFERENCES site_versions (id) ON DELETE SET NULL,
  draft_revision   bigint,
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  source_hash      text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  -- sha256 hex of the canonical JSON of the asset bindings ([{path, asset_id}] sorted by path) the build was compiled
  -- with. manifest.sourceHash covers source files only (wir.md §9.4), so the compile cache keys on both (ADR-0306).
  asset_bindings_hash text NOT NULL CHECK (asset_bindings_hash ~ '^[0-9a-f]{64}$'),
  compiler_name    text NOT NULL DEFAULT 'wview-lang' CHECK (length(compiler_name) <= 64),
  compiler_version text NOT NULL CHECK (length(compiler_version) <= 64),
  wir_version      text CHECK (wir_version ~ '^[0-9]+\.[0-9]+$'),
  -- Object storage key of the .wvb bundle, e.g. "bundles/sit_…/bld_….wvb".
  bundle_key       text UNIQUE CHECK (length(bundle_key) <= 512),
  bundle_bytes     integer CHECK (bundle_bytes > 0),
  -- manifest.contentHash: sha256 hex of canonical WIR JSON = out-of-band integrity (runtime.md R-3.1).
  content_hash     text CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  -- sha256 hex of the .wvb bytes (ETag / cache key).
  bundle_sha256    text CHECK (bundle_sha256 ~ '^[0-9a-f]{64}$'),
  page_count       integer CHECK (page_count >= 0),
  -- manifest.forms of the bundle: Form ids declared in the WIR (wir.md §7.1). webster.form.submit is accepted only for
  -- these ids (sites.Reader.HasForm, runtime.md R-7.7). Empty for failed builds.
  forms            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(forms) <= 500),
  -- Array of compiler diagnostics: [{code, severity, message, file, range:{start,end}, hint?}] (OpenAPI Diagnostic)
  diagnostics      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(diagnostics) = 'array'),
  error_count      integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  warning_count    integer NOT NULL DEFAULT 0 CHECK (warning_count >= 0),
  -- Sandbox and WIR limit statistics, OpenAPI BuildStats: {duration_ms, cpu_ms, peak_rss_bytes, wir_bytes, node_count, …}
  stats            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stats) = 'object'),
  failure_reason   text CHECK (failure_reason IN ('diagnostics', 'timeout', 'memory', 'output_too_large',
                                                  'internal', 'cancelled')),
  requested_by     text REFERENCES users (id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  -- Preview builds are garbage-collected (bundle object + row) after expires_at.
  expires_at       timestamptz,
  CHECK (status <> 'succeeded' OR (bundle_key IS NOT NULL AND content_hash IS NOT NULL
                                    AND bundle_sha256 IS NOT NULL AND bundle_bytes IS NOT NULL
                                    AND error_count = 0)),
  CHECK (status NOT IN ('succeeded', 'failed', 'cancelled') OR finished_at IS NOT NULL)
);
CREATE INDEX site_builds_site_recent ON site_builds (site_id, created_at DESC, id);
-- Compile cache: reuse a succeeded build for the same sources + compiler.
CREATE INDEX site_builds_cache ON site_builds (site_id, source_hash, asset_bindings_hash, compiler_version, kind) WHERE status = 'succeeded';
CREATE INDEX site_builds_pending ON site_builds (created_at) WHERE status IN ('queued', 'running');
CREATE INDEX site_builds_gc ON site_builds (expires_at) WHERE expires_at IS NOT NULL;

-- A published build must never be deleted while it is current. NO ACTION (checked at end of
-- statement) rather than RESTRICT so that deleting the whole site cascades cleanly.
ALTER TABLE sites ADD CONSTRAINT sites_published_build_fk
  FOREIGN KEY (published_build_id) REFERENCES site_builds (id) ON DELETE NO ACTION;

-- ---------------------------------------------------------------------------
-- Publications (history; exactly one current per published site)
-- ---------------------------------------------------------------------------

CREATE TABLE site_publications (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'pub_')),
  site_id      text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  build_id     text NOT NULL REFERENCES site_builds (id) ON DELETE NO ACTION,
  version_id   text REFERENCES site_versions (id) ON DELETE SET NULL,
  status       text NOT NULL DEFAULT 'current' CHECK (status IN ('current', 'superseded', 'unpublished')),
  -- Visibility in force at publish time (informational; sites.visibility is authoritative).
  visibility   text NOT NULL CHECK (visibility IN ('public', 'unlisted', 'followers', 'friends', 'private')),
  published_by text REFERENCES users (id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  CHECK ((status = 'current') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX site_publications_current ON site_publications (site_id) WHERE status = 'current';
CREATE INDEX site_publications_history ON site_publications (site_id, published_at DESC, id);
CREATE INDEX site_publications_build ON site_publications (build_id);

-- ---------------------------------------------------------------------------
-- Published page index (routing / share / engagement targets)
-- ---------------------------------------------------------------------------

-- pag_ ids are allocated the first time a WIR page id (page_key) is published for a site and
-- stay stable across later publications; a page dropped from the current build keeps its row
-- with present = false (its share URL resolves to the site's first page).
CREATE TABLE site_pages (
  id             text PRIMARY KEY CHECK (wid_valid(id, 'pag_')),
  site_id        text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  page_key       text NOT NULL CHECK (page_key ~ '^[A-Za-z_][A-Za-z0-9_]{0,63}$'),
  slug           text NOT NULL CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$'),
  title          text NOT NULL CHECK (length(title) <= 120),
  position       integer NOT NULL CHECK (position >= 0),
  hidden         boolean NOT NULL DEFAULT false,
  present        boolean NOT NULL DEFAULT true,
  first_build_id text REFERENCES site_builds (id) ON DELETE SET NULL,
  last_build_id  text REFERENCES site_builds (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, page_key)
);
CREATE UNIQUE INDEX site_pages_slug ON site_pages (site_id, slug) WHERE present;
CREATE INDEX site_pages_order ON site_pages (site_id, position) WHERE present;
CREATE TRIGGER site_pages_touch BEFORE UPDATE ON site_pages FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------------
-- Assets (media objects)
-- ---------------------------------------------------------------------------

CREATE TABLE assets (
  id          text PRIMARY KEY CHECK (wid_valid(id, 'ast_')),
  owner_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Access scope. 'site' => visibility derived from sites.visibility of site_id at request time;
  -- 'public' => anyone (avatars, covers, product images); 'message' => members of a conversation
  -- holding a message that attaches it; 'private' => owner only (uploads not yet attached).
  scope       text NOT NULL CHECK (scope IN ('public', 'site', 'message', 'private')),
  purpose     text NOT NULL CHECK (purpose IN ('avatar', 'cover', 'site', 'story', 'message', 'product',
                                               'service', 'business', 'listing', 'collection', 'guestbook')),
  site_id     text REFERENCES sites (id) ON DELETE CASCADE,
  -- Project-relative path for site assets, referenced from source as asset("path").
  path        text CHECK (length(path) <= 200 AND path !~ '(^|/)\.\.?(/|$)' AND path ~ '^[A-Za-z0-9_./-]+$'),
  kind        text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'font', 'file')),
  mime        text NOT NULL CHECK (mime ~ '^[a-z]+/[a-z0-9.+-]+$'),
  bytes       bigint NOT NULL CHECK (bytes > 0 AND bytes <= 104857600),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL UNIQUE CHECK (length(storage_key) <= 512),
  width       integer CHECK (width BETWEEN 1 AND 20000),
  height      integer CHECK (height BETWEEN 1 AND 20000),
  duration_ms integer CHECK (duration_ms >= 0),
  alt         text CHECK (length(alt) <= 300),
  -- Low-res placeholder (blurhash) for progressive rendering.
  placeholder text CHECK (length(placeholder) <= 100),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed', 'quarantined')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  CHECK (scope <> 'site' OR site_id IS NOT NULL),
  CHECK (path IS NULL OR site_id IS NOT NULL)
);
CREATE UNIQUE INDEX assets_site_path ON assets (site_id, path) WHERE path IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX assets_owner_recent ON assets (owner_id, created_at DESC, id) WHERE deleted_at IS NULL;
CREATE INDEX assets_site ON assets (site_id) WHERE site_id IS NOT NULL;
CREATE INDEX assets_sha256 ON assets (owner_id, sha256);
CREATE INDEX assets_purge ON assets (deleted_at) WHERE deleted_at IS NOT NULL;

ALTER TABLE sites ADD CONSTRAINT sites_cover_fk
  FOREIGN KEY (cover_asset_id) REFERENCES assets (id) ON DELETE SET NULL;
ALTER TABLE profiles ADD CONSTRAINT profiles_avatar_fk
  FOREIGN KEY (avatar_asset_id) REFERENCES assets (id) ON DELETE SET NULL;
ALTER TABLE profiles ADD CONSTRAINT profiles_cover_fk
  FOREIGN KEY (cover_asset_id) REFERENCES assets (id) ON DELETE SET NULL;
ALTER TABLE profiles ADD CONSTRAINT profiles_profile_site_fk
  FOREIGN KEY (profile_site_id) REFERENCES sites (id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
-- Form submissions (webster.form.submit). Delivered to the site owner.
-- ---------------------------------------------------------------------------

CREATE TABLE form_submissions (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'frm_')),
  site_id      text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  build_id     text REFERENCES site_builds (id) ON DELETE SET NULL,
  -- formId declared in the published build (validated by the server against the WIR).
  form_key     text NOT NULL CHECK (form_key ~ '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$'),
  submitter_id text REFERENCES users (id) ON DELETE SET NULL,
  fields       jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz
);
CREATE INDEX form_submissions_site ON form_submissions (site_id, created_at DESC, id);
CREATE INDEX form_submissions_submitter ON form_submissions (submitter_id, created_at DESC) WHERE submitter_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Tags
-- ---------------------------------------------------------------------------

-- Tag names are lowercase (Unicode allowed, e.g. Korean), 1..40 chars, no whitespace/#/,.
CREATE TABLE tags (
  name       text PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 40 AND name = lower(name)
                                     AND name !~ '[[:space:]#,/]'),
  site_count integer NOT NULL DEFAULT 0 CHECK (site_count >= 0),
  blocked    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tags_name_trgm ON tags USING gin (name gin_trgm_ops);
CREATE INDEX tags_popular ON tags (site_count DESC) WHERE NOT blocked;

CREATE TABLE site_tags (
  site_id    text NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  tag        text NOT NULL REFERENCES tags (name) ON DELETE CASCADE,
  position   smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 9),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, tag)
);
CREATE INDEX site_tags_tag ON site_tags (tag, created_at DESC, site_id);
