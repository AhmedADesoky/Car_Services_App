import type { Client } from 'pg';
import type { Db_Access_Finding } from './Db_Acl_Baseline';

const ROLE_CTES = `
actors AS (
  SELECT oid, rolname FROM pg_roles
   WHERE rolname IN ('app_rw', 'platform_rw', 'usage_rw', 'anon', 'authenticated')
),
switchable(actor_id, role_id) AS (
  SELECT oid, oid FROM actors
  UNION
  SELECT s.actor_id, m.roleid FROM switchable s
    JOIN pg_auth_members m ON m.member = s.role_id
   WHERE COALESCE((to_jsonb(m)->>'set_option')::boolean, true)
)`;

// PostgreSQL 16 records SET OPTION per membership. Older versions allow SET ROLE along every membership edge.
const ROLE_SQL = `
WITH RECURSIVE ${ROLE_CTES}
SELECT a.rolname AS role, r.rolname AS "viaRole", r.rolsuper AS superuser,
       r.rolbypassrls AS "bypassRls", r.rolcreaterole AS "createRole"
  FROM switchable s
  JOIN actors a ON a.oid = s.actor_id
  JOIN pg_roles r ON r.oid = s.role_id
 ORDER BY 1, 2`;

const MEMBERSHIP_SQL = `
WITH RECURSIVE ${ROLE_CTES},
reachable(role_id) AS (
  SELECT oid FROM actors
  UNION
  SELECT m.roleid FROM reachable r JOIN pg_auth_members m ON m.member = r.role_id
)
SELECT member_role.rolname AS member, granted_role.rolname AS role, grantor_role.rolname AS grantor,
       m.admin_option AS "adminOption",
       COALESCE((to_jsonb(m)->>'inherit_option')::boolean, member_role.rolinherit) AS "inheritOption",
       COALESCE((to_jsonb(m)->>'set_option')::boolean, true) AS "setOption"
  FROM pg_auth_members m
  JOIN reachable r ON r.role_id = m.member
  JOIN pg_roles member_role ON member_role.oid = m.member
  JOIN pg_roles granted_role ON granted_role.oid = m.roleid
  JOIN pg_roles grantor_role ON grantor_role.oid = m.grantor
 ORDER BY 1, 2, 3, 4, 5, 6`;

const OBJECT_SQL = `
WITH RECURSIVE ${ROLE_CTES},
app_schema AS (SELECT * FROM pg_namespace WHERE nspname = 'app'),
app_relations AS (
  SELECT c.* FROM pg_class c JOIN app_schema n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
),
objects(kind, name, object_id, column_number, owner_id, acl, acl_kind, privileges) AS (
  SELECT 'schema', nspname::text, oid, 0, nspowner, nspacl, 'n', ARRAY['USAGE', 'CREATE']
    FROM app_schema
  UNION ALL
  SELECT CASE WHEN relkind = 'S' THEN 'sequence' ELSE 'relation' END, relname::text,
         oid, 0, relowner, relacl, CASE WHEN relkind = 'S' THEN 's' ELSE 'r' END,
         CASE WHEN relkind = 'S' THEN ARRAY['USAGE', 'SELECT', 'UPDATE']
              ELSE ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] END
    FROM app_relations
  UNION ALL
  SELECT 'column', format('%I.%I', c.relname, a.attname), c.oid, a.attnum, c.relowner, a.attacl, 'c',
         ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']
    FROM app_relations c JOIN pg_attribute a ON a.attrelid = c.oid
   WHERE c.relkind <> 'S' AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'routine', format('%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid)),
         p.oid, 0, p.proowner, p.proacl, 'f', ARRAY['EXECUTE']
    FROM pg_proc p JOIN app_schema n ON n.oid = p.pronamespace
),
direct AS (
  SELECT o.kind, o.name, g.privilege_type AS privilege,
         CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(g.grantee) END AS role,
         g.is_grantable AS "grantOption", pg_get_userbyid(g.grantor) AS grantor
    FROM objects o
   CROSS JOIN LATERAL aclexplode(COALESCE(o.acl, acldefault(o.acl_kind::"char", o.owner_id))) g
   WHERE g.grantee <> o.owner_id
),
effective AS (
  SELECT o.kind, o.name, p.privilege, a.rolname AS role, access_role.rolname AS "viaRole"
    FROM objects o CROSS JOIN switchable s
    JOIN actors a ON a.oid = s.actor_id
    JOIN pg_roles access_role ON access_role.oid = s.role_id
   CROSS JOIN LATERAL unnest(o.privileges) p(privilege)
   WHERE CASE o.kind
     WHEN 'schema' THEN has_schema_privilege(s.role_id, o.object_id, p.privilege)
     WHEN 'relation' THEN has_table_privilege(s.role_id, o.object_id, p.privilege)
     WHEN 'sequence' THEN has_sequence_privilege(s.role_id, o.object_id, p.privilege)
     WHEN 'column' THEN has_column_privilege(s.role_id, o.object_id, o.column_number::smallint, p.privilege)
                       AND NOT has_table_privilege(s.role_id, o.object_id, p.privilege)
     WHEN 'routine' THEN has_function_privilege(s.role_id, o.object_id, p.privilege)
   END
  UNION ALL
  SELECT o.kind, o.name, 'OWNERSHIP', a.rolname, access_role.rolname
    FROM objects o CROSS JOIN switchable s
    JOIN actors a ON a.oid = s.actor_id
    JOIN pg_roles access_role ON access_role.oid = s.role_id
   WHERE o.kind <> 'column' AND pg_has_role(s.role_id, o.owner_id, 'USAGE')
)
SELECT 'direct' AS source, kind, name, privilege, role, NULL AS "viaRole", "grantOption", grantor FROM direct
UNION ALL
SELECT 'effective', kind, name, privilege, role, "viaRole", false, NULL FROM effective
ORDER BY 1, 2, 3, 4, 5, 6, 8`;

const DEFAULT_SQL = `
WITH RECURSIVE ${ROLE_CTES},
app_schema AS (SELECT * FROM pg_namespace WHERE nspname = 'app'),
creators AS (
  SELECT nspowner AS oid FROM app_schema
  UNION SELECT relowner FROM pg_class JOIN app_schema n ON n.oid = relnamespace
  UNION SELECT proowner FROM pg_proc JOIN app_schema n ON n.oid = pronamespace
  UNION SELECT defaclrole FROM pg_default_acl JOIN app_schema n ON n.oid = defaclnamespace
  UNION SELECT r.oid FROM pg_roles r CROSS JOIN app_schema n
         WHERE NOT r.rolsuper AND has_schema_privilege(r.oid, n.oid, 'CREATE')
),
object_kinds(catalog_kind, acl_kind, kind) AS (
  VALUES ('r', 'r', 'relation'), ('S', 's', 'sequence'), ('f', 'f', 'routine')
),
defaults AS (
  SELECT c.oid AS owner_id, k.kind, 'global' AS scope,
         COALESCE(d.defaclacl, acldefault(k.acl_kind::"char", c.oid)) AS acl
    FROM creators c CROSS JOIN object_kinds k
    LEFT JOIN pg_default_acl d ON d.defaclrole = c.oid AND d.defaclnamespace = 0
      AND d.defaclobjtype = k.catalog_kind::"char"
  UNION ALL
  SELECT d.defaclrole, k.kind, 'app', d.defaclacl
    FROM pg_default_acl d JOIN app_schema n ON n.oid = d.defaclnamespace
    JOIN object_kinds k ON d.defaclobjtype = k.catalog_kind::"char"
),
grants AS (
  SELECT d.scope, d.kind, pg_get_userbyid(d.owner_id) AS creator, g.grantee,
         g.privilege_type AS privilege, g.is_grantable AS "grantOption", pg_get_userbyid(g.grantor) AS grantor
    FROM defaults d CROSS JOIN LATERAL aclexplode(d.acl) g
   WHERE g.grantee <> d.owner_id
)
SELECT 'direct' AS source, scope, kind, creator,
       CASE WHEN grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grantee) END AS role,
       NULL AS "viaRole", privilege, "grantOption", grantor
  FROM grants g
UNION ALL
SELECT 'effective', g.scope, g.kind, g.creator, a.rolname, access_role.rolname,
       g.privilege, g."grantOption", NULL
  FROM grants g CROSS JOIN switchable s
  JOIN actors a ON a.oid = s.actor_id
  JOIN pg_roles access_role ON access_role.oid = s.role_id
 WHERE CASE WHEN g.grantee = 0 THEN true ELSE pg_has_role(s.role_id, g.grantee, 'USAGE') END
ORDER BY 1, 2, 3, 4, 5, 6, 7, 9`;

const RLS_SQL = `
SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
       EXISTS (
         SELECT 1 FROM pg_policy p
          WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation' AND p.polcmd = '*'
            AND p.polpermissive AND p.polroles = ARRAY[0::oid]
            AND pg_get_expr(p.polqual, c.oid) ~ '^[(]tenant_id = (app[.])?current_tenant_id[(][)][)]$'
            AND pg_get_expr(p.polwithcheck, c.oid) ~ '^[(]tenant_id = (app[.])?current_tenant_id[(][)][)]$'
            AND EXISTS (
              SELECT 1 FROM pg_depend d
              WHERE d.classid = 'pg_policy'::regclass AND d.objid = p.oid
                AND d.refclassid = 'pg_proc'::regclass
                AND d.refobjid = to_regprocedure('app.current_tenant_id()')
            )
       ) AS "tenantPolicy",
       EXISTS (
         SELECT 1 FROM pg_policy p
          WHERE p.polrelid = c.oid AND p.polpermissive AND p.polname <> 'tenant_isolation'
       ) AS "extraPermissivePolicy"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p', 'f')
   AND EXISTS (
     SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
   )
 ORDER BY 1`;

interface Role_Evidence {
  role: string;
  viaRole: string;
  superuser: boolean;
  bypassRls: boolean;
  createRole: boolean;
}

interface Role_Membership {
  member: string;
  role: string;
  grantor: string;
  adminOption: boolean;
  inheritOption: boolean;
  setOption: boolean;
}

interface Grant {
  source: 'direct' | 'effective';
  role: string;
  viaRole: string | null;
  grantor: string | null;
  privilege: string;
  grantOption: boolean;
}

interface Object_Grant extends Grant {
  kind: 'schema' | 'relation' | 'column' | 'sequence' | 'routine';
  name: string;
}

interface Default_Grant extends Grant {
  scope: 'global' | 'app';
  kind: 'relation' | 'sequence' | 'routine';
  creator: string;
}

interface Tenant_Rls {
  name: string;
  enabled: boolean;
  forced: boolean;
  tenantPolicy: boolean;
  extraPermissivePolicy: boolean;
}

export interface Db_Access_Report {
  roles: Role_Evidence[];
  memberships: Role_Membership[];
  objectGrants: Object_Grant[];
  defaultGrants: Default_Grant[];
  tenantRls: Tenant_Rls[];
  normalizedFindings: Db_Access_Finding[];
  findings: string[];
}

const TENANT_TABLES = ['users', 'roles', 'role_permissions', 'user_roles', 'devices', 'refresh_tokens', 'login_attempts'];
const PUBLIC_LOOKUP_TABLES = ['plans', 'tenants', 'permissions'];
const APP_ROUTINES = ['current_tenant_id()', 'uuidv7()'];

function permittedAppGrant(grant: Omit<Object_Grant, 'source'>): boolean {
  if (grant.grantOption || grant.privilege === 'OWNERSHIP') return false;

  if (grant.kind === 'schema') {
    return grant.privilege === 'USAGE';
  }

  if (grant.kind === 'routine') {
    return APP_ROUTINES.includes(grant.name) && grant.privilege === 'EXECUTE';
  }

  if (grant.kind !== 'relation') return false;

  if (PUBLIC_LOOKUP_TABLES.includes(grant.name)) {
    return grant.privilege === 'SELECT';
  }

  if (grant.name === 'login_attempts') {
    return ['SELECT', 'INSERT'].includes(grant.privilege);
  }

  return TENANT_TABLES.includes(grant.name) && ['SELECT', 'INSERT', 'UPDATE', 'DELETE'].includes(grant.privilege);
}

function formatActor(grant: Omit<Grant, 'source'>): string {
  return grant.viaRole && grant.viaRole !== grant.role ? `${grant.role} via ${grant.viaRole}` : grant.role;
}

function formatPrivilege(grant: Omit<Grant, 'source'>): string {
  return grant.grantOption ? `${grant.privilege} WITH GRANT OPTION` : grant.privilege;
}

function normalizeGrants<T extends Grant>(grants: T[], targetOf: (grant: T) => string[]): Omit<T, 'source'>[] {
  const key = (grant: T, role: string) => JSON.stringify([...targetOf(grant), role, grant.privilege]);
  const direct = new Map<string, boolean>();
  for (const grant of grants) {
    if (grant.source !== 'direct') continue;
    const directKey = key(grant, grant.role);
    direct.set(directKey, grant.grantOption || direct.get(directKey) === true);
  }

  const normalized = new Map<string, Omit<T, 'source'>>();
  for (const grant of grants) {
    const viaRole = grant.viaRole === grant.role ? null : grant.viaRole;
    if (grant.source === 'effective' && viaRole === null) {
      const directGrant = direct.get(key(grant, grant.role));
      const publicGrant = direct.get(key(grant, 'PUBLIC'));
      // Retain an explicit grant to a named role, even when PUBLIC separately grants that privilege.
      if (directGrant === true || publicGrant === true ||
          (!grant.grantOption && (directGrant !== undefined || publicGrant !== undefined))) continue;
    }

    const { source, ...details } = grant;
    const identity = JSON.stringify([key(grant, grant.role), viaRole, grant.grantOption, grant.grantor]);
    normalized.set(identity, { ...details, viaRole });
  }
  return [...normalized.values()];
}

export function describeDatabaseAccessFinding(finding: Db_Access_Finding): string {
  switch (finding.code) {
    case 'missing-role':
      return `Required ${finding.role} role is missing`;
    case 'elevated-role':
      return `Elevated role privileges: ${finding.role} can use ${finding.viaRole} (superuser=${finding.superuser}, bypass_rls=${finding.bypassRls}, create_role=${finding.createRole})`;
    case 'role-membership':
      return `Unexpected role membership: ${finding.member} → ${finding.role} granted by ${finding.grantor} (admin=${finding.adminOption}, inherit=${finding.inheritOption}, set=${finding.setOption})`;
    case 'object-grant':
      return `Unexpected object grant: ${formatActor(finding)} ${formatPrivilege(finding)} on ${finding.kind} app.${finding.name}${finding.grantor ? ` (grantor=${finding.grantor})` : ''}`;
    case 'default-grant':
      return `Unexpected ${finding.scope} default grant for ${finding.creator}: ${formatActor(finding)} ${formatPrivilege(finding)} on future ${finding.kind}s${finding.grantor ? ` (grantor=${finding.grantor})` : ''}`;
    case 'missing-tenant-table':
      return `Required tenant table is missing: app.${finding.name}`;
    case 'invalid-rls':
      return `Invalid tenant RLS: app.${finding.name} (enabled=${finding.enabled}, forced=${finding.forced}, tenant_policy=${finding.tenantPolicy}, extra_permissive_policy=${finding.extraPermissivePolicy})`;
  }
}

function reportFindings(report: Omit<Db_Access_Report, 'findings' | 'normalizedFindings'>): Db_Access_Finding[] {
  const findings: Db_Access_Finding[] = [];
  if (!report.roles.some((role) => role.role === 'app_rw')) findings.push({ code: 'missing-role', role: 'app_rw' });

  for (const role of report.roles) {
    if (!role.superuser && !role.bypassRls && !role.createRole) continue;
    findings.push({ code: 'elevated-role', ...role });
  }

  for (const membership of report.memberships) {
    findings.push({ code: 'role-membership', ...membership });
  }

  for (const grant of normalizeGrants(report.objectGrants, ({ kind, name }) => [kind, name])) {
    if (grant.role === 'app_rw' && permittedAppGrant(grant)) continue;
    if (grant.role === 'platform_rw' && !grant.grantOption && grant.kind === 'schema' && grant.privilege === 'USAGE') continue;
    findings.push({ code: 'object-grant', ...grant });
  }

  for (const grant of normalizeGrants(report.defaultGrants, ({ scope, kind, creator }) => [scope, kind, creator])) {
    findings.push({ code: 'default-grant', ...grant });
  }

  for (const table of [...TENANT_TABLES, 'tenant_usage']) {
    if (!report.tenantRls.some((rls) => rls.name === table)) findings.push({ code: 'missing-tenant-table', name: table });
  }

  for (const table of report.tenantRls) {
    if (!table.enabled || !table.forced || !table.tenantPolicy || table.extraPermissivePolicy) {
      findings.push({ code: 'invalid-rls', ...table });
    }
  }
  return findings;
}

export async function inspectDatabaseAccess(client: Pick<Client, 'query'>): Promise<Db_Access_Report> {
  const { rows: roles } = await client.query<Role_Evidence>(ROLE_SQL);
  const { rows: memberships } = await client.query<Role_Membership>(MEMBERSHIP_SQL);
  const { rows: objectGrants } = await client.query<Object_Grant>(OBJECT_SQL);
  const { rows: defaultGrants } = await client.query<Default_Grant>(DEFAULT_SQL);
  const { rows: tenantRls } = await client.query<Tenant_Rls>(RLS_SQL);
  const evidence = { roles, memberships, objectGrants, defaultGrants, tenantRls };
  const normalizedFindings = reportFindings(evidence);
  return { ...evidence, normalizedFindings, findings: normalizedFindings.map(describeDatabaseAccessFinding).sort() };
}

export function assertDatabaseAccess(report: Db_Access_Report): void {
  if (report.findings.length > 0) {
    throw new Error(`${report.findings.length} database access finding(s) require attention`);
  }
}
