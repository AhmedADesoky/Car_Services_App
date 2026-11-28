-- A password-authenticated MFA challenge is a short-lived, one-use credential.
-- Keep it separate from refresh families so it cannot authorize an access session.
CREATE TABLE app.station_mfa_challenges (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id, user_id, device_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, device_id) REFERENCES app.devices(tenant_id, id) ON DELETE CASCADE
);

SELECT app.enable_tenant_rls('app.station_mfa_challenges');

GRANT SELECT (tenant_id, user_id, device_id, token_hash, expires_at, consumed_at),
      INSERT (tenant_id, user_id, device_id, token_hash, expires_at),
      UPDATE (token_hash, expires_at, consumed_at)
   ON app.station_mfa_challenges TO app_rw;
