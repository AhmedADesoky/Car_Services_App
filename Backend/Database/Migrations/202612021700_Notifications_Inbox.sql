CREATE TABLE app.notifications (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  user_id uuid NOT NULL,
  type text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,59}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(created_at)),
  read_at timestamptz CHECK (isfinite(read_at) AND read_at >= created_at),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users(tenant_id, id)
);

CREATE INDEX notifications_recipient_cursor ON app.notifications (tenant_id, user_id, id DESC);
SELECT app.enable_tenant_rls('app.notifications');

REVOKE ALL ON TABLE app.notifications
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
GRANT SELECT (id, tenant_id, user_id, type, created_at, read_at) ON app.notifications TO app_rw;
