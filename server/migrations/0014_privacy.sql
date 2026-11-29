-- 0014_privacy.sql — data export and account deletion requests
-- Owner: A04 (privacy). Spec: docs/spec/data-model.md §8 (deletion cascade)

CREATE TABLE data_export_requests (
  id           text PRIMARY KEY CHECK (wid_valid(id, 'exp_')),
  user_id      text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  format       text NOT NULL DEFAULT 'zip' CHECK (format IN ('zip')),
  -- Object storage key of the archive (bucket prefix "exports/"), set when ready.
  object_key   text CHECK (length(object_key) <= 512),
  bytes        bigint CHECK (bytes >= 0),
  sha256       text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  error        text CHECK (length(error) <= 500),
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  completed_at timestamptz,
  -- Download window: 7 days after completion; the archive object is deleted afterwards.
  expires_at   timestamptz,
  download_count integer NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  CHECK (status <> 'ready' OR (object_key IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE UNIQUE INDEX data_export_requests_active ON data_export_requests (user_id) WHERE status IN ('queued', 'running');
CREATE INDEX data_export_requests_user ON data_export_requests (user_id, requested_at DESC);
CREATE INDEX data_export_requests_expiry ON data_export_requests (expires_at) WHERE status = 'ready';

-- Deliberately no FK to users: the row must survive the deletion it records (proof of
-- erasure). It holds no personal data beyond the pseudonymous user id.
CREATE TABLE deletion_requests (
  id            text PRIMARY KEY CHECK (wid_valid(id, 'del_')),
  user_id       text NOT NULL CHECK (wid_valid(user_id, 'usr_')),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled', 'processing', 'completed', 'failed')),
  reason        text CHECK (reason IN ('no_longer_useful', 'privacy', 'too_many_notifications', 'other')),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  -- Grace period: 14 days; signing in and cancelling during it restores the account.
  scheduled_for timestamptz NOT NULL,
  cancelled_at  timestamptz,
  started_at    timestamptz,
  completed_at  timestamptz,
  -- Per-step progress of the deletion cascade (step name -> completed timestamp).
  progress      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(progress) = 'object'),
  CHECK (scheduled_for >= requested_at),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
CREATE UNIQUE INDEX deletion_requests_active ON deletion_requests (user_id) WHERE status IN ('pending', 'processing');
CREATE INDEX deletion_requests_due ON deletion_requests (scheduled_for) WHERE status = 'pending';
CREATE INDEX deletion_requests_user ON deletion_requests (user_id, requested_at DESC);
