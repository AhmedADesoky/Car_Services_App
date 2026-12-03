-- 202611301300_Outbox_Claim_Station.sql
-- Claim the outbox rows of ONE station (tests, and support re-delivering one station's messages). The normal relay
-- keeps using outbox_claim (all stations). Without this, a test draining the queue delivered other suites' messages.
CREATE OR REPLACE FUNCTION app.outbox_claim_station(p_tenant uuid, batch int, lease_seconds int)
RETURNS TABLE (id uuid, tenant_id uuid, topic text, payload_enc bytea, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp AS $$
  UPDATE app.outbox o
     SET status = 'processing', attempts = o.attempts + 1, locked_until = now() + make_interval(secs => lease_seconds)
   WHERE o.id IN (SELECT x.id FROM app.outbox x
                   WHERE x.tenant_id = p_tenant
                     AND ((x.status = 'pending' AND x.next_attempt_at <= now())
                       OR (x.status = 'processing' AND x.locked_until < now()))
                   ORDER BY x.next_attempt_at
                   LIMIT least(greatest(batch, 1), 100)
                   FOR UPDATE SKIP LOCKED)
  RETURNING o.id, o.tenant_id, o.topic, o.payload_enc, o.attempts
$$;
REVOKE ALL ON FUNCTION app.outbox_claim_station(uuid, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.outbox_claim_station(uuid, int, int) TO app_rw;
