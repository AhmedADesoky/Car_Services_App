-- 202611261000_Security_Foundation.sql - Phase 1 (weeks 1-3)
--   idempotency store (#3) · station audit hash chain (#4) · per-station encryption keys (SEC-04)
--   transactional outbox (messages) · password reset codes (#6)
-- Every new tenant-owned table gets ENABLE + FORCE RLS + tenant_isolation (checked by Db_Rls_Check).

-- ----------------------------------------------------------------------------- idempotency (#3)
-- One row per (station, Idempotency-Key). The row is written in the SAME transaction as the business change,
-- so a committed row always holds the final response: a retry replays it, a concurrent duplicate waits for it.
CREATE TABLE IF NOT EXISTS app.idempotency_keys (
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id),
  key             text NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  user_id         uuid NOT NULL,
  method          text NOT NULL,
  path            text NOT NULL,
  request_hash    text NOT NULL,
  status          text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','done')),
  response_status int,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (tenant_id, key)
);
SELECT app.enable_tenant_rls('app.idempotency_keys');
CREATE INDEX IF NOT EXISTS idempotency_keys_expiry ON app.idempotency_keys (expires_at);
REVOKE DELETE ON app.idempotency_keys FROM app_rw;            -- expired rows are purged by app.purge_expired_security_rows()

-- ------------------------------------------------------------------------ station audit log (#4)
CREATE TABLE IF NOT EXISTS app.audit_logs (
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  seq           bigint NOT NULL,
  actor_kind    text NOT NULL CHECK (actor_kind IN ('user','system','platform')),
  actor_user_id uuid,
  device_id     uuid,
  ip            text,
  action        text NOT NULL,
  target_type   text NOT NULL,
  target_id     text,
  details       jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL,
  prev_hash     text NOT NULL,
  hash          text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);
SELECT app.enable_tenant_rls('app.audit_logs');
CREATE INDEX IF NOT EXISTS audit_logs_actor ON app.audit_logs (tenant_id, actor_user_id, at DESC);

CREATE TABLE IF NOT EXISTS app.audit_heads (
  tenant_id uuid PRIMARY KEY REFERENCES app.tenants(id),
  last_seq  bigint NOT NULL DEFAULT 0,
  last_hash text NOT NULL DEFAULT 'GENESIS'
);
SELECT app.enable_tenant_rls('app.audit_heads');

-- Append-only: no role may change or remove an audit row (the API role also has no UPDATE/DELETE grant).
CREATE OR REPLACE FUNCTION app.audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS audit_logs_append_only ON app.audit_logs;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON app.audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.audit_logs_append_only();
REVOKE UPDATE, DELETE, TRUNCATE ON app.audit_logs FROM app_rw;
REVOKE DELETE, TRUNCATE ON app.audit_heads FROM app_rw;

-- ------------------------------------------------------------------- per-station keys (SEC-04)
-- Envelope encryption: each station has its own data key, stored only WRAPPED by the master key
-- (STATION_SECRETS_KEY today, a cloud KMS later - kek_id says which one).
CREATE TABLE IF NOT EXISTS app.tenant_keys (
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  version     int NOT NULL CHECK (version > 0),
  wrapped_key bytea NOT NULL,
  kek_id      text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, version)
);
SELECT app.enable_tenant_rls('app.tenant_keys');
REVOKE UPDATE, DELETE, TRUNCATE ON app.tenant_keys FROM app_rw;

-- ------------------------------------------------------------------------------ outbox (messages)
CREATE TABLE IF NOT EXISTS app.outbox (
  id              uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id),
  topic           text NOT NULL,
  payload_enc     bytea NOT NULL,                 -- encrypted with the station key (phone numbers, codes)
  dedupe_key      text,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','dead')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until    timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  done_at         timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dedupe_key)
);
SELECT app.enable_tenant_rls('app.outbox');
CREATE INDEX IF NOT EXISTS outbox_due ON app.outbox (next_attempt_at) WHERE status IN ('pending','processing');
REVOKE UPDATE, DELETE, TRUNCATE ON app.outbox FROM app_rw;     -- the API only inserts; the relay uses the functions below

-- The relay works across stations, so these are SECURITY DEFINER with EXPLICIT filters
-- (on Supabase the function owner bypasses RLS - see 202611241200_Platform_Counts_Fix.sql).
CREATE OR REPLACE FUNCTION app.outbox_claim(batch int, lease_seconds int)
RETURNS TABLE (id uuid, tenant_id uuid, topic text, payload_enc bytea, attempts int)
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp AS $$
  UPDATE app.outbox o
     SET status = 'processing', attempts = o.attempts + 1, locked_until = now() + make_interval(secs => lease_seconds)
   WHERE o.id IN (SELECT x.id FROM app.outbox x
                   WHERE (x.status = 'pending' AND x.next_attempt_at <= now())
                      OR (x.status = 'processing' AND x.locked_until < now())      -- relay died mid-delivery
                   ORDER BY x.next_attempt_at
                   LIMIT least(greatest(batch, 1), 100)
                   FOR UPDATE SKIP LOCKED)
  RETURNING o.id, o.tenant_id, o.topic, o.payload_enc, o.attempts
$$;

CREATE OR REPLACE FUNCTION app.outbox_complete(p_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp AS $$
  -- the payload (phone number, code) is erased once delivered: it is no longer needed
  UPDATE app.outbox SET status = 'done', done_at = now(), locked_until = NULL, last_error = NULL, payload_enc = '\x'::bytea
   WHERE id = p_id AND status = 'processing'
$$;

CREATE OR REPLACE FUNCTION app.outbox_fail(p_id uuid, p_error text, p_max_attempts int) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp AS $$
  UPDATE app.outbox
     SET status = CASE WHEN attempts >= p_max_attempts THEN 'dead' ELSE 'pending' END,
         next_attempt_at = now() + least(interval '1 hour', interval '10 seconds' * power(2, greatest(attempts - 1, 0))),
         locked_until = NULL, last_error = left(p_error, 500)
   WHERE id = p_id AND status = 'processing'
$$;

-- ---------------------------------------------------------------------- password reset codes (#6)
CREATE TABLE IF NOT EXISTS app.password_resets (
  id         uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  user_id    uuid NOT NULL,
  code_hash  text NOT NULL,                        -- HMAC with the station key, never the code itself
  device_id  uuid,
  attempts   int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('app.password_resets');
CREATE INDEX IF NOT EXISTS password_resets_user ON app.password_resets (tenant_id, user_id, created_at DESC);
REVOKE DELETE, TRUNCATE ON app.password_resets FROM app_rw;
CREATE INDEX IF NOT EXISTS users_phone_hash ON app.users (tenant_id, phone_hash) WHERE phone_hash IS NOT NULL;

-- ------------------------------------------------------------------------------------ retention
CREATE OR REPLACE FUNCTION app.purge_expired_security_rows() RETURNS TABLE (idempotency int, outbox int, resets int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  DELETE FROM app.idempotency_keys WHERE expires_at < now();
  GET DIAGNOSTICS idempotency = ROW_COUNT;
  DELETE FROM app.outbox WHERE status = 'done' AND done_at < now() - interval '7 days';
  GET DIAGNOSTICS outbox = ROW_COUNT;
  DELETE FROM app.password_resets WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS resets = ROW_COUNT;
  RETURN NEXT;
END $$;

-- ----------------------------------------------------------------------------------------- grants
REVOKE ALL ON FUNCTION app.outbox_claim(int, int), app.outbox_complete(uuid), app.outbox_fail(uuid, text, int),
              app.purge_expired_security_rows() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.outbox_claim(int, int), app.outbox_complete(uuid), app.outbox_fail(uuid, text, int),
                          app.purge_expired_security_rows() TO app_rw;

-- Admin API (platform_rw): creates the station key and opens the station audit chain at station creation.
GRANT SELECT, INSERT ON app.tenant_keys TO platform_rw;
GRANT SELECT, INSERT, UPDATE ON app.audit_heads TO platform_rw;
GRANT INSERT ON app.audit_logs TO platform_rw;
GRANT INSERT ON app.outbox TO platform_rw;
GRANT UPDATE (phone_e164, phone_hash) ON app.users TO platform_rw;
REVOKE ALL ON app.idempotency_keys, app.password_resets FROM platform_rw;
