CREATE TABLE app.ledger_accounts (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  code text NOT NULL CHECK (code <> '' AND code = btrim(code)),
  name text NOT NULL CHECK (btrim(name) <> ''),
  type text NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense', 'equity')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id)
);

REVOKE ALL ON TABLE app.ledger_accounts
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

-- Run the backfill in this migration's transaction before forcing RLS on the new table.
-- Deleted tenant tombstones must stay empty. Account 4900 is contra-revenue.
INSERT INTO app.ledger_accounts (tenant_id, code, name, type)
SELECT tenants.id, chart.code, chart.name, chart.type
FROM app.tenants AS tenants
CROSS JOIN (VALUES
  ('1000', 'Cash', 'asset'),
  ('1010', 'Card clearing', 'asset'),
  ('2100', 'Tax payable', 'liability'),
  ('4000', 'Service revenue', 'revenue'),
  ('4900', 'Discounts', 'revenue')
) AS chart(code, name, type)
WHERE tenants.status <> 'deleted';

SELECT app.enable_tenant_rls('app.ledger_accounts');
