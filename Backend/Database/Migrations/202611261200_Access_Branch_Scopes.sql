-- Station-owned branch identities and trusted staff assignments. Branch business data can extend these tables.
CREATE TABLE app.branches (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.branches');

CREATE TABLE app.worker_branches (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  user_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, branch_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id) ON DELETE CASCADE
);
SELECT app.enable_tenant_rls('app.worker_branches');
CREATE INDEX worker_branches_by_branch ON app.worker_branches (tenant_id, branch_id, user_id);

GRANT SELECT ON app.branches TO app_rw;
GRANT SELECT, INSERT, DELETE ON app.worker_branches TO app_rw;

-- Historical inserts relied on the scope column's 'all' default. Narrow the built-in manager
-- grants without widening custom roles or granting new branch assignments.
DO $$
DECLARE station record;
BEGIN
  FOR station IN SELECT id FROM app.tenants LOOP
    PERFORM set_config('app.tenant_id', station.id::text, true);
    UPDATE app.role_permissions rp SET scope = 'branch'
      FROM app.roles r
      WHERE rp.tenant_id = station.id AND r.tenant_id = rp.tenant_id AND r.id = rp.role_id
        AND r.is_system AND r.name = 'branch_manager' AND rp.scope = 'all';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
