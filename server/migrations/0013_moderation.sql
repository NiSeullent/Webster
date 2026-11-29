-- 0013_moderation.sql — reports, moderation actions, roles, audit log, content flags
-- Owners: A10 (moderation) with A04 (audit hooks). Spec: docs/spec/data-model.md §4.13, §9

CREATE FUNCTION moderation_target_ok(target_type text, target_id text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
  SELECT CASE target_type
    WHEN 'user'            THEN wid_valid(target_id, 'usr_')
    WHEN 'site'            THEN wid_valid(target_id, 'sit_')
    WHEN 'page'            THEN wid_valid(target_id, 'pag_')
    WHEN 'story'           THEN wid_valid(target_id, 'sto_')
    WHEN 'comment'         THEN wid_valid(target_id, 'cmt_')
    WHEN 'message'         THEN wid_valid(target_id, 'msg_')
    WHEN 'conversation'    THEN wid_valid(target_id, 'cnv_')
    WHEN 'guestbook_entry' THEN wid_valid(target_id, 'gbe_')
    WHEN 'collection'      THEN wid_valid(target_id, 'col_')
    WHEN 'business'        THEN wid_valid(target_id, 'biz_')
    WHEN 'product'         THEN wid_valid(target_id, 'prd_')
    WHEN 'service'         THEN wid_valid(target_id, 'svc_')
    WHEN 'listing'         THEN wid_valid(target_id, 'lst_')
    WHEN 'review'          THEN wid_valid(target_id, 'rev_')
    WHEN 'asset'           THEN wid_valid(target_id, 'ast_')
    ELSE false END
$$;

CREATE TABLE user_roles (
  user_id    text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('admin', 'moderator')),
  granted_by text REFERENCES users (id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE reports (
  id              text PRIMARY KEY CHECK (wid_valid(id, 'rpt_')),
  reporter_id     text REFERENCES users (id) ON DELETE SET NULL,
  target_type     text NOT NULL,
  target_id       text NOT NULL,
  -- Owner/author of the reported content, resolved at report time.
  target_owner_id text REFERENCES users (id) ON DELETE SET NULL,
  reason          text NOT NULL CHECK (reason IN ('spam', 'harassment', 'hate', 'violence', 'sexual', 'child_safety',
                                                  'self_harm', 'illegal', 'impersonation', 'intellectual_property',
                                                  'scam', 'privacy', 'other')),
  details         text NOT NULL DEFAULT '' CHECK (length(details) <= 1000),
  -- Evidence snapshot captured at report time (e.g. reported message body, site build id).
  -- For DM reports the reporter consents to share the reported message(s) with moderators.
  evidence        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'actioned', 'dismissed')),
  priority        smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 3),
  assignee_id     text REFERENCES users (id) ON DELETE SET NULL,
  resolved_by     text REFERENCES users (id) ON DELETE SET NULL,
  resolved_at     timestamptz,
  resolution_note text CHECK (length(resolution_note) <= 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (moderation_target_ok(target_type, target_id)),
  CHECK ((status IN ('actioned', 'dismissed')) = (resolved_at IS NOT NULL))
);
-- One open report per reporter and target.
CREATE UNIQUE INDEX reports_open_per_reporter ON reports (reporter_id, target_type, target_id)
  WHERE status IN ('open', 'triaged') AND reporter_id IS NOT NULL;
CREATE INDEX reports_queue ON reports (status, priority, created_at) WHERE status IN ('open', 'triaged');
CREATE INDEX reports_target ON reports (target_type, target_id);
CREATE INDEX reports_reporter ON reports (reporter_id, created_at DESC) WHERE reporter_id IS NOT NULL;
CREATE INDEX reports_all ON reports (created_at DESC, id);
CREATE TRIGGER reports_touch BEFORE UPDATE ON reports FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

CREATE TABLE moderation_actions (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'mda_')),
  report_id    text REFERENCES reports (id) ON DELETE SET NULL,
  moderator_id text REFERENCES users (id) ON DELETE SET NULL,
  action       text NOT NULL CHECK (action IN ('warn', 'hide_content', 'remove_content', 'restore_content',
                                               'limit_reach', 'age_restrict', 'suspend_user', 'unsuspend_user',
                                               'ban_user', 'revoke_sessions', 'dismiss')),
  target_type  text NOT NULL,
  target_id    text NOT NULL,
  reason       text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  -- Message shown to the affected user (Korean/English UI strings allowed).
  user_message text CHECK (length(user_message) <= 1000),
  expires_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  reversed_at  timestamptz,
  reversed_by  text REFERENCES users (id) ON DELETE SET NULL,
  CHECK (moderation_target_ok(target_type, target_id))
);
CREATE INDEX moderation_actions_target ON moderation_actions (target_type, target_id, created_at DESC);
CREATE INDEX moderation_actions_recent ON moderation_actions (created_at DESC, id);
CREATE INDEX moderation_actions_expiring ON moderation_actions (expires_at)
  WHERE expires_at IS NOT NULL AND reversed_at IS NULL;

-- Machine or human flags that change how content is served. Checked by policy:
-- removed => not_found for everyone but the owner (who sees a notice); hidden => hidden from
-- everyone but owner; limited_reach => excluded from feed/explore; age_restricted => requires
-- an adult, signed-in viewer; nsfw_suspected/spam_suspected => moderation queue only.
CREATE TABLE content_flags (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_type text NOT NULL,
  target_id   text NOT NULL,
  flag        text NOT NULL CHECK (flag IN ('removed', 'hidden', 'limited_reach', 'age_restricted',
                                            'nsfw_suspected', 'spam_suspected', 'malware_suspected')),
  source      text NOT NULL CHECK (source IN ('auto', 'moderator', 'owner')),
  action_id   text REFERENCES moderation_actions (id) ON DELETE SET NULL,
  created_by  text REFERENCES users (id) ON DELETE SET NULL,
  note        text CHECK (length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,
  CHECK (moderation_target_ok(target_type, target_id))
);
CREATE UNIQUE INDEX content_flags_one ON content_flags (target_type, target_id, flag);
CREATE INDEX content_flags_flag ON content_flags (flag, created_at DESC);

-- ---------------------------------------------------------------------------
-- Audit log: append-only. No FKs (entries outlive their subjects). UPDATE/DELETE/TRUNCATE are
-- rejected by trigger. Retention purge (rows older than 400 days) runs through
-- audit_logs_purge(), the only code path allowed to delete.
-- ---------------------------------------------------------------------------

CREATE TABLE audit_logs (
  seq         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  -- Pseudonymous actor id (usr_…); NULL for system jobs. Kept after account deletion.
  actor_id    text CHECK (actor_id IS NULL OR wid_valid(actor_id, 'usr_')),
  actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'moderator', 'admin', 'system')),
  -- dot.case action name, e.g. "auth.login", "site.publish", "moderation.suspend_user".
  action      text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  target_type text CHECK (length(target_type) <= 32),
  target_id   text CHECK (length(target_id) <= 40),
  outcome     text NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'denied', 'failure')),
  request_id  text CHECK (length(request_id) <= 64),
  ip          inet,
  user_agent  text CHECK (length(user_agent) <= 512),
  -- Never contains secrets, tokens, passwords or message bodies.
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object')
);
CREATE INDEX audit_logs_time ON audit_logs (occurred_at DESC);
CREATE INDEX audit_logs_actor ON audit_logs (actor_id, occurred_at DESC) WHERE actor_id IS NOT NULL;
CREATE INDEX audit_logs_target ON audit_logs (target_type, target_id, occurred_at DESC) WHERE target_id IS NOT NULL;
CREATE INDEX audit_logs_action ON audit_logs (action, occurred_at DESC);

CREATE FUNCTION audit_logs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('webster.audit_purge', true) = 'on'
     AND OLD.occurred_at < now() - interval '400 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only (% not allowed)', TG_OP USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_guard();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Retention purge; returns the number of rows deleted.
CREATE FUNCTION audit_logs_purge() RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('webster.audit_purge', 'on', true);
  DELETE FROM audit_logs WHERE occurred_at < now() - interval '400 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('webster.audit_purge', 'off', true);
  RETURN n;
END $$;
