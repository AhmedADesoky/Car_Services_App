-- 202612111200_Station_Email_Codes.sql - station accounts can use 2-step verification by a code sent to their email
-- (mfa_type 'email') instead of an authenticator app. One live code per user; only an HMAC is stored; 10 minutes;
-- 5 wrong tries; one code per minute, five per hour. Row-level security keeps every station's codes apart.
ALTER TABLE app.users DROP CONSTRAINT IF EXISTS users_mfa_type_check;
ALTER TABLE app.users ADD CONSTRAINT users_mfa_type_check CHECK (mfa_type IN ('none','totp','sms','email'));

CREATE TABLE IF NOT EXISTS app.user_email_codes (
  tenant_id        uuid NOT NULL REFERENCES app.tenants(id),
  user_id          uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('setup','signin')),
  code_hash        text NOT NULL,
  expires_at       timestamptz NOT NULL,
  attempts         int NOT NULL DEFAULT 0,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  window_start     timestamptz NOT NULL DEFAULT now(),
  sends_in_window  int NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('app.user_email_codes');
REVOKE ALL ON app.user_email_codes FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.user_email_codes TO app_rw;

-- The owner's sign-in email: copied from the station record for owners created before this change.
UPDATE app.users u SET email = t.owner_email
  FROM app.tenants t, app.user_roles ur, app.roles r
 WHERE t.id = u.tenant_id AND ur.tenant_id = u.tenant_id AND ur.user_id = u.id AND r.tenant_id = ur.tenant_id AND r.id = ur.role_id
   AND r.name = 'owner' AND u.email IS NULL AND t.owner_email IS NOT NULL;
