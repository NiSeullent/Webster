-- 0015_platform_outbox_notify.sql — low-latency wake-up for the outbox relay
-- Owner: A04 (platform/bus). Spec: docs/spec/realtime.md §8, ADR-0305, ADR-0501.
--
-- The relay polls event_outbox_pending every second as a safety net; this trigger additionally sends a
-- NOTIFY on the channel `webster_outbox` when a row is inserted. NOTIFY is delivered at COMMIT, so the relay
-- never sees an event whose transaction rolled back. One notification per statement keeps bulk inserts cheap.

CREATE FUNCTION event_outbox_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('webster_outbox', '');
  RETURN NULL;
END $$;

CREATE TRIGGER event_outbox_notify AFTER INSERT ON event_outbox
  FOR EACH STATEMENT EXECUTE FUNCTION event_outbox_notify();
