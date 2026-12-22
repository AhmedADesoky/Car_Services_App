-- 202612141000_Invitations_Trials.sql
-- 1. Every account is activated with a one-time link (not only the owner): the owner / manager picks SMS or email
--    when adding an employee; the person opens the link and chooses their own password. Nobody else ever knows it.
--    The same link type ("reset") replaces the temporary password a manager used to read out.
-- 2. "Forgot password" codes go by SMS or by email, for every role (owner included).
-- 3. Trials the company controls per station (length, grace, features) and a Free plan stations fall back to.

-- ---------------------------------------------------------------- 1. invitations for every account
ALTER TABLE app.owner_invitations
  ADD COLUMN IF NOT EXISTS purpose         text NOT NULL DEFAULT 'activate',
  ADD COLUMN IF NOT EXISTS channel         text,
  ADD COLUMN IF NOT EXISTS created_by_user uuid;        -- the station user who sent it (NULL = company staff)
ALTER TABLE app.owner_invitations DROP CONSTRAINT IF EXISTS owner_invitations_purpose_check;
ALTER TABLE app.owner_invitations ADD CONSTRAINT owner_invitations_purpose_check CHECK (purpose IN ('activate','reset'));
ALTER TABLE app.owner_invitations DROP CONSTRAINT IF EXISTS owner_invitations_channel_check;
ALTER TABLE app.owner_invitations ADD CONSTRAINT owner_invitations_channel_check CHECK (channel IS NULL OR channel IN ('email','sms'));
CREATE INDEX IF NOT EXISTS owner_invitations_user ON app.owner_invitations (tenant_id, user_id, created_at DESC);
-- app_rw already has SELECT, INSERT, UPDATE on app.owner_invitations (no DELETE); platform_rw the same.

-- ---------------------------------------------------------------- 2. reset codes by SMS or email
ALTER TABLE app.password_resets ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'sms';
ALTER TABLE app.password_resets DROP CONSTRAINT IF EXISTS password_resets_channel_check;
ALTER TABLE app.password_resets ADD CONSTRAINT password_resets_channel_check CHECK (channel IN ('sms','email'));

-- ---------------------------------------------------------------- 3. plans: included features, trial length, Free plan
ALTER TABLE app.plans
  ADD COLUMN IF NOT EXISTS included_features text[] NOT NULL DEFAULT '{}',   -- features every station on the plan gets (Free plan)
  ADD COLUMN IF NOT EXISTS trial_days        int NOT NULL DEFAULT 30;
ALTER TABLE app.plans DROP CONSTRAINT IF EXISTS plans_trial_days_check;
ALTER TABLE app.plans ADD CONSTRAINT plans_trial_days_check CHECK (trial_days BETWEEN 0 AND 180);

INSERT INTO app.plans (code, name, name_ar, tagline_en, tagline_ar, sort_order, is_public, highlight, limits, price_monthly, currency,
                       is_active, included_features, trial_days)
VALUES ('free', 'Free', 'مجانية', 'Start for free, upgrade any time', 'ابدأ مجاناً وارفع باقتك متى شئت', 0, true, false,
        '{"branches": 1, "workers": 2, "plate_scans_month": 50, "orders_month": 150, "custom_roles": false, "fine_tune": false}'::jsonb,
        0, 'KWD', true, '{plate_scan}', 0)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------- 3. station trial state
ALTER TABLE app.tenants
  ADD COLUMN IF NOT EXISTS trial_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS trial_ends_at    timestamptz,
  ADD COLUMN IF NOT EXISTS trial_grace_days int NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS trial_ended_at   timestamptz,
  ADD COLUMN IF NOT EXISTS trial_outcome    text,
  ADD COLUMN IF NOT EXISTS trial_reminders  int[] NOT NULL DEFAULT '{}';      -- reminder days already sent (7, 3, 1, 0)
ALTER TABLE app.tenants DROP CONSTRAINT IF EXISTS tenants_trial_grace_check;
ALTER TABLE app.tenants ADD CONSTRAINT tenants_trial_grace_check CHECK (trial_grace_days BETWEEN 0 AND 30);
ALTER TABLE app.tenants DROP CONSTRAINT IF EXISTS tenants_trial_outcome_check;
ALTER TABLE app.tenants ADD CONSTRAINT tenants_trial_outcome_check CHECK (trial_outcome IS NULL OR trial_outcome IN ('free','paid'));
CREATE INDEX IF NOT EXISTS tenants_trial_due ON app.tenants (trial_ends_at) WHERE status = 'trial';

-- stations already in trial without dates: a full trial from today
UPDATE app.tenants SET trial_started_at = coalesce(trial_started_at, created_at), trial_ends_at = now() + interval '30 days'
 WHERE status = 'trial' AND trial_ends_at IS NULL;

-- ---------------------------------------------------------------- grants
-- station API: reads the trial state (access guard, /auth/me) and the Free plan's features; never changes them
GRANT SELECT (trial_started_at, trial_ends_at, trial_grace_days, trial_ended_at) ON app.tenants TO app_rw;
-- company API: runs trials
GRANT SELECT (trial_started_at, trial_ends_at, trial_grace_days, trial_ended_at, trial_outcome, trial_reminders),
      UPDATE (trial_started_at, trial_ends_at, trial_grace_days, trial_ended_at, trial_outcome, trial_reminders, status, plan_id),
      INSERT (trial_started_at, trial_ends_at, trial_grace_days)
  ON app.tenants TO platform_rw;
