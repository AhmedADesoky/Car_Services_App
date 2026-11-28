-- A committed plate scan operation can be replayed without charging again, even across billing months.
CREATE TABLE app.plate_scan_consumptions (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  operation_id uuid NOT NULL,
  period date NOT NULL CHECK (EXTRACT(DAY FROM period) = 1),
  plate_scans int NOT NULL CHECK (plate_scans > 0),
  PRIMARY KEY (tenant_id, operation_id)
);

SELECT app.enable_tenant_rls('app.plate_scan_consumptions');
GRANT SELECT (tenant_id, operation_id, period, plate_scans), INSERT (tenant_id, operation_id, period, plate_scans)
  ON app.plate_scan_consumptions TO usage_rw;
GRANT SELECT (id, status, plan_id) ON app.tenants TO usage_rw;
GRANT SELECT (id, limits) ON app.plans TO usage_rw;
