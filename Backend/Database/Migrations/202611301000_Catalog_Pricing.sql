-- btree_gist must be provisioned in extensions by the database operator.
-- Explicit opclasses keep the range exclusions independent of the session search_path.

CREATE TABLE app.service_categories (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  name_ar text NOT NULL CHECK (length(btrim(name_ar)) BETWEEN 1 AND 120),
  name_en text NOT NULL CHECK (length(btrim(name_en)) BETWEEN 1 AND 120),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.service_categories');

CREATE TABLE app.services (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  category_id uuid NOT NULL,
  name_ar text NOT NULL CHECK (length(btrim(name_ar)) BETWEEN 1 AND 120),
  name_en text NOT NULL CHECK (length(btrim(name_en)) BETWEEN 1 AND 120),
  description text CHECK (length(description) <= 2000),
  photo_uri text,
  est_minutes integer CHECK (est_minutes > 0),
  tax_category text NOT NULL CHECK (tax_category IN ('standard', 'exempt')),
  is_active boolean NOT NULL DEFAULT true,
  retired_at timestamptz CHECK (isfinite(retired_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.service_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id)
);
CREATE INDEX services_by_category ON app.services (tenant_id, category_id, id);
SELECT app.enable_tenant_rls('app.services');

CREATE TABLE app.service_prices (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  service_id uuid NOT NULL,
  branch_id uuid CHECK (branch_id <> '00000000-0000-0000-0000-000000000000'),
  price numeric(12,2) NOT NULL CHECK (price >= 0 AND price <> 'NaN'::numeric),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  effective_from timestamptz NOT NULL CHECK (isfinite(effective_from)),
  effective_to timestamptz CHECK (isfinite(effective_to) AND effective_to > effective_from),
  set_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, set_by) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id),
  EXCLUDE USING gist (
    tenant_id extensions.gist_uuid_ops WITH =,
    service_id extensions.gist_uuid_ops WITH =,
    (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) extensions.gist_uuid_ops WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);
CREATE INDEX service_prices_by_service ON app.service_prices (tenant_id, service_id, effective_from DESC);
SELECT app.enable_tenant_rls('app.service_prices');

CREATE TABLE app.tax_rates (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  tax_category text NOT NULL CHECK (tax_category IN ('standard', 'exempt')),
  rate numeric(5,2) NOT NULL CHECK (rate BETWEEN 0 AND 100 AND (tax_category <> 'exempt' OR rate = 0)),
  effective_from timestamptz NOT NULL CHECK (isfinite(effective_from)),
  effective_to timestamptz CHECK (isfinite(effective_to) AND effective_to > effective_from),
  set_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, set_by) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users (tenant_id, id),
  EXCLUDE USING gist (
    tenant_id extensions.gist_uuid_ops WITH =,
    tax_category extensions.gist_text_ops WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  )
);
CREATE INDEX tax_rates_by_category ON app.tax_rates (tenant_id, tax_category, effective_from DESC);
SELECT app.enable_tenant_rls('app.tax_rates');

-- The Station runtime can resolve a price. Only a separately approved writer can maintain the catalog.
GRANT SELECT (id, tenant_id, tax_category, is_active, retired_at) ON app.services TO app_rw;
GRANT SELECT (service_id, tenant_id, branch_id, price, currency, effective_from, effective_to) ON app.service_prices TO app_rw;
GRANT SELECT (tax_category, tenant_id, rate, effective_from, effective_to) ON app.tax_rates TO app_rw;
