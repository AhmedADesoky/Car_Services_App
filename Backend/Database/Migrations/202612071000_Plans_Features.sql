-- Plans the public website reads live, features each station chooses, owner email for the activation link.
--   * app.plans        : open plan codes (the admin can add plans), Arabic name, taglines, order, public / highlight flags
--   * app.plan_features: the paid features (plate scan, face check-in, ...). A station gets ONLY the ones it chose.
--   * app.tenants      : features text[] (enforced by the station API guard) and owner_email (invitation email)
--   * app.station_requests: the features the visitor ticked on the public form

-- ---------------------------------------------------------------- plans
DO $$ DECLARE c text; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'app.plans'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%basic%'
  LOOP EXECUTE format('ALTER TABLE app.plans DROP CONSTRAINT %I', c); END LOOP;
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'app.station_requests'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%basic%'
  LOOP EXECUTE format('ALTER TABLE app.station_requests DROP CONSTRAINT %I', c); END LOOP;
END $$;
ALTER TABLE app.plans DROP CONSTRAINT IF EXISTS plans_code_format;
ALTER TABLE app.plans ADD CONSTRAINT plans_code_format CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$');
ALTER TABLE app.station_requests DROP CONSTRAINT IF EXISTS station_requests_plan_code_format;
ALTER TABLE app.station_requests ADD CONSTRAINT station_requests_plan_code_format CHECK (plan_code ~ '^[a-z][a-z0-9_]{1,29}$');

ALTER TABLE app.plans
  ADD COLUMN IF NOT EXISTS name_ar     text,
  ADD COLUMN IF NOT EXISTS tagline_en  text,
  ADD COLUMN IF NOT EXISTS tagline_ar  text,
  ADD COLUMN IF NOT EXISTS sort_order  int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_public   boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS highlight   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at  timestamptz NOT NULL DEFAULT now();

UPDATE app.plans SET name_ar = 'أساسية', tagline_en = 'One workshop', tagline_ar = 'ورشة واحدة', sort_order = 1 WHERE code = 'basic' AND name_ar IS NULL;
UPDATE app.plans SET name_ar = 'احترافية', tagline_en = 'Growing stations', tagline_ar = 'محطات تنمو', sort_order = 2, highlight = true WHERE code = 'pro' AND name_ar IS NULL;
UPDATE app.plans SET name_ar = 'مؤسسات', tagline_en = 'Chains', tagline_ar = 'سلاسل المحطات', sort_order = 3 WHERE code = 'enterprise' AND name_ar IS NULL;
UPDATE app.plans SET limits = limits || '{"custom_roles": true}'::jsonb WHERE code IN ('pro', 'enterprise') AND NOT limits ? 'custom_roles';

-- ---------------------------------------------------------------- features
CREATE TABLE IF NOT EXISTS app.plan_features (
  code            text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name_en         text NOT NULL,
  name_ar         text NOT NULL,
  description_en  text NOT NULL DEFAULT '',
  description_ar  text NOT NULL DEFAULT '',
  price_monthly   numeric(12,3) NOT NULL DEFAULT 0 CHECK (price_monthly >= 0),
  needs_limit     text,                      -- e.g. 'fine_tune': only plans whose limits enable it can offer the feature
  sort_order      int NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app.plan_features (code, name_en, name_ar, description_en, description_ar, needs_limit, sort_order) VALUES
  ('plate_scan', 'Plate scanning (AI)', 'قراءة اللوحات بالذكاء الاصطناعي',
     'The camera reads Kuwaiti plates and opens the car in about a second.', 'الكاميرا تقرأ اللوحة الكويتية وتفتح السيارة خلال ثانية تقريباً.', NULL, 1),
  ('face_attendance', 'Face + location check-in', 'الحضور بالوجه والموقع',
     'Workers check in with a live face inside the branch geofence.', 'العامل يسجل حضوره بوجهه الحي من داخل نطاق الفرع.', NULL, 2),
  ('whatsapp_receipts', 'WhatsApp receipts', 'إيصالات واتساب',
     'Receipts reach the customer on WhatsApp from your business number.', 'الإيصال يصل للعميل على واتساب من رقم محطتك.', NULL, 3),
  ('accounting', 'Accounting & finance reports', 'المحاسبة والتقارير المالية',
     'Ledger, journal entries, period locks and the finance dashboard.', 'دفتر الأستاذ والقيود وإقفال الفترات ولوحة المالية.', NULL, 4),
  ('excel', 'Excel import & export', 'استيراد وتصدير Excel',
     'Bring customers and prices from Excel; export any list.', 'استورد العملاء والأسعار من إكسل وصدّر أي قائمة.', NULL, 5),
  ('own_ai_model', 'Your own plate model', 'نموذج لوحات خاص بمحطتك',
     'A plate reader fine-tuned on your station''s own confirmed scans.', 'قارئ لوحات مدرّب على قراءات محطتك المؤكدة.', 'fine_tune', 6)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------- stations + requests
-- Existing stations keep everything they had (the default); new stations get exactly what the admin approves.
ALTER TABLE app.tenants
  ADD COLUMN IF NOT EXISTS features    text[] NOT NULL DEFAULT ARRAY['plate_scan','face_attendance','whatsapp_receipts','accounting','excel','own_ai_model'],
  ADD COLUMN IF NOT EXISTS owner_email text;
ALTER TABLE app.station_requests ADD COLUMN IF NOT EXISTS features text[] NOT NULL DEFAULT '{}';

-- ---------------------------------------------------------------- grants
GRANT SELECT ON app.plan_features TO app_rw;                          -- public catalog
GRANT SELECT (features) ON app.tenants TO app_rw;                     -- the access guard
GRANT INSERT (features) ON app.station_requests TO app_rw;            -- public request form
GRANT SELECT, INSERT, UPDATE ON app.plan_features TO platform_rw;    -- admin: features + prices
GRANT SELECT (features, owner_email), UPDATE (features, owner_email), INSERT (features, owner_email) ON app.tenants TO platform_rw;
GRANT SELECT (features) ON app.station_requests TO platform_rw;
