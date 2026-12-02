CREATE TABLE app.worker_documents (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  worker_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('contract', 'id', 'certificate', 'other')),
  file_uri text NOT NULL CHECK (
    starts_with(file_uri, 'tenants/' || tenant_id::text || '/workers/' || worker_id::text || '/docs/')
    AND split_part(file_uri, '/', 6) ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$'
    AND length(file_uri) = length('tenants/' || tenant_id::text || '/workers/' || worker_id::text || '/docs/')
      + length(split_part(file_uri, '/', 6))
  ),
  file_sha256 bytea NOT NULL CHECK (octet_length(file_sha256) = 32),
  expires_on date CHECK (isfinite(expires_on)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, file_uri),
  FOREIGN KEY (tenant_id, worker_id) REFERENCES app.worker_profiles(tenant_id, id)
);

CREATE INDEX worker_documents_by_worker ON app.worker_documents (tenant_id, worker_id, id);
CREATE INDEX worker_documents_by_expiry ON app.worker_documents (tenant_id, expires_on, id) WHERE expires_on IS NOT NULL;
SELECT app.enable_tenant_rls('app.worker_documents');

-- Object encryption, scoped signed links and deletion require an approved storage contract.
REVOKE ALL ON TABLE app.worker_documents
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
