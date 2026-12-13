-- 202612111100_Staff_Email_Codes.sql - admin console 2-step sign-in by a 6-digit code sent to the staff member's own email.
-- One live code per staff member. Only an HMAC of the code is stored; it expires after 10 minutes, dies after 5 wrong
-- tries, and sending is limited (one per minute, five per hour). The authenticator app stays available as well.
CREATE TABLE IF NOT EXISTS app.platform_email_codes (
  user_id          uuid PRIMARY KEY REFERENCES app.platform_users(id) ON DELETE CASCADE,
  code_hash        text NOT NULL,
  expires_at       timestamptz NOT NULL,
  attempts         int NOT NULL DEFAULT 0,
  sent_at          timestamptz NOT NULL DEFAULT now(),
  window_start     timestamptz NOT NULL DEFAULT now(),
  sends_in_window  int NOT NULL DEFAULT 1
);
REVOKE ALL ON app.platform_email_codes FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.platform_email_codes TO platform_rw;
