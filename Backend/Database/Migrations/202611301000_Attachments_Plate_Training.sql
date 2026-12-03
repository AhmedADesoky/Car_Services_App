-- 202611301000_Attachments_Plate_Training.sql - Phase 4 completion
--   order_attachments: photos + voice notes of an order. Files live in the private storage bucket "station-files"
--     under tenants/<tenant>/orders/<order>/<id>.<ext>; phones get one-path signed URLs only (5 MB, type allow-list).
--   ai_consents: the station's written consent to share plate photos with the platform for model training.
--   plate_training_samples: one consented plate photo per confirmed scan (the label is what the worker confirmed).

CREATE TABLE IF NOT EXISTS app.order_attachments (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  order_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('photo','voice')),
  content_type  text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','audio/mp4','audio/aac','audio/mpeg','audio/ogg','audio/webm')),
  size_bytes    int NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  duration_ms   int CHECK (duration_ms BETWEEN 0 AND 600000),
  storage_path  text NOT NULL CHECK (storage_path ~ '^tenants/[0-9a-f-]{36}/orders/[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,4}$'),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','deleted')),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  confirmed_at  timestamptz,
  deleted_at    timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (storage_path),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders (tenant_id, id),
  CHECK (position(tenant_id::text in storage_path) = 9)            -- the path always starts with the row's own station
);
SELECT app.enable_tenant_rls('app.order_attachments');
CREATE INDEX IF NOT EXISTS order_attachments_order ON app.order_attachments (tenant_id, order_id, created_at);
REVOKE DELETE ON app.order_attachments FROM app_rw;

CREATE TABLE IF NOT EXISTS app.ai_consents (
  tenant_id      uuid PRIMARY KEY REFERENCES app.tenants(id),
  plate_training boolean NOT NULL DEFAULT false,
  text_version   text NOT NULL DEFAULT 'plate-training-v1',
  set_by         uuid,
  set_at         timestamptz NOT NULL DEFAULT now()
);
SELECT app.enable_tenant_rls('app.ai_consents');
REVOKE DELETE ON app.ai_consents FROM app_rw;

CREATE TABLE IF NOT EXISTS app.plate_training_samples (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  scan_id       uuid NOT NULL,
  plate_key     text NOT NULL CHECK (plate_key ~ '^[1-9][0-9]?-[0-9]{1,5}$'),
  predicted     text,
  ran_on        text NOT NULL,
  storage_path  text NOT NULL CHECK (storage_path ~ '^tenants/[0-9a-f-]{36}/plate_training/[0-9a-f-]{36}\.jpg$'),
  consent_version text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  exported_at   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, scan_id),
  FOREIGN KEY (tenant_id, scan_id) REFERENCES app.plate_scans (tenant_id, id),
  CHECK (position(tenant_id::text in storage_path) = 9)
);
SELECT app.enable_tenant_rls('app.plate_training_samples');
CREATE INDEX IF NOT EXISTS plate_training_new ON app.plate_training_samples (created_at) WHERE exported_at IS NULL;
REVOKE UPDATE, DELETE ON app.plate_training_samples FROM app_rw;

-- the admin API never reads station business data (the training export uses the migration connection)
REVOKE ALL ON app.order_attachments, app.ai_consents, app.plate_training_samples FROM platform_rw;
