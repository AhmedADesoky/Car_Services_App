import { createHash } from 'node:crypto';
import type { Client } from 'pg';
import type { Db_Access_Report } from './Db_Acl';
import { RUNTIME_GRANTS } from './Runtime_Acl_Policy';

const RUNTIME_ROLES = ['app_rw', 'platform_rw', 'usage_rw'];
const DATA_API_ROLES = ['anon', 'authenticated'];
const METRICS_OWNER = 'app_metrics_reader';
const COMPANY_RECORDS = new Set(['platform_audit_logs', 'station_requests']);
const TENANT_TABLES = ['branches', 'devices', 'login_attempts', 'owner_invitations', 'plate_scan_consumptions', 'refresh_tokens',
  'role_permissions', 'roles', 'station_mfa_challenges', 'tenant_usage', 'user_recovery_codes', 'user_roles', 'users', 'worker_branches'];
type Routine_Rule = [definer: boolean, language: 'sql' | 'plpgsql', volatility: 's' | 'v', result: string, sha256: string];
const ROUTINES: Record<string, Routine_Rule> = {
  'platform_tenant_counts()': [true, 'sql', 's', 'TABLE(tenant_id uuid, active_users integer, invited_users integer, devices integer)',
    '18d7ff9c094abbde14290f33a77f1056f36df5610cb9418c70f3a7d883953953'],
  'admin_current_tenant_usage()': [true, 'sql', 's', 'TABLE(tenant_id uuid, plate_scans integer)',
    'd700607b290f245bdfab34f6b35e52c443454b0b2614cf4f517ad1042d775f51'],
  'current_tenant_id()': [false, 'sql', 's', 'uuid', '5f996a57fb297eb41cbb6e52005184e2b73df2551a68049a7118551fccd87f47'],
  'uuidv7()': [false, 'plpgsql', 'v', 'uuid', '498409842fdc238431098be3093631c564780f63a3d33dd024523de2f0e1f3a3'],
  'enable_tenant_rls(tbl regclass)': [false, 'plpgsql', 'v', 'void', 'c53051feebb9276f147ae02b12798eb4747f253ab2824b81cfeaf6988afc0e93'],
  'touch_updated_at()': [false, 'plpgsql', 'v', 'trigger', 'ee656380d665e980c124d6cdc34b7908fbd8661c87fb42e1dba28754c38f3587'],
  'validate_platform_audit_append()': [false, 'plpgsql', 'v', 'trigger', '9a5aa03d470f9276bc13d82bbcefc6e6a4afd687206a7e420d4b1fdc256530e1'],
  'validate_platform_audit_head()': [false, 'plpgsql', 'v', 'trigger', '080448682843f93b3051ea7dd2d41f32fe870e58d843b22014755c0a5c46ccab'],
  'require_platform_audit_head_advance()': [false, 'plpgsql', 'v', 'trigger', '593fccdfbf71dca45bffc2192f96e289e2173eba8cb46d6bff9f693e54f6e357'],
};
const AUDIT_TRIGGERS = [
  ['platform_audit_logs', 'platform_audit_validate_append', 'validate_platform_audit_append', 7, false],
  ['platform_audit_head', 'platform_audit_validate_head', 'validate_platform_audit_head', 19, false],
  ['platform_audit_logs', 'platform_audit_require_head', 'require_platform_audit_head_advance', 5, true],
] as const;

const REQUIRED_GRANTS = new Set(Object.entries(RUNTIME_GRANTS).flatMap(([role, rules]) => rules.flatMap((rule) => {
  const [kind, name, privilege, columns] = rule;
  return columns ? columns.split(' ').map((column) => `${role}|${privilege}|column|${name}.${column}`)
    : [`${role}|${privilege}|${kind}|${name}`];
})));

function grantKey(grant: Db_Access_Report['objectGrants'][number]): string {
  return [grant.role, grant.privilege, grant.kind, grant.name].join('|');
}

function explainGrant(key: string): string {
  const [role, privilege, kind, name] = key.split('|');
  return `${role} ${privilege} on ${kind} ${kind === 'schema' ? name : `app.${name}`}`;
}

async function inspectGrants(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  const { rows } = await client.query<{ kind: string; name: string; owner: string }>(`
    WITH ns AS (SELECT oid, nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'app')
    SELECT 'schema' AS kind, 'app' AS name, pg_catalog.pg_get_userbyid(nspowner)::text AS owner FROM ns
    UNION ALL
    SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'relation' END, c.relname, pg_catalog.pg_get_userbyid(c.relowner)
      FROM pg_catalog.pg_class c JOIN ns ON ns.oid = c.relnamespace
    UNION ALL
    SELECT 'column', format('%I.%I', c.relname, a.attname), pg_catalog.pg_get_userbyid(c.relowner)
      FROM pg_catalog.pg_class c JOIN ns ON ns.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'routine', format('%I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
           pg_catalog.pg_get_userbyid(p.proowner)
      FROM pg_catalog.pg_proc p JOIN ns ON ns.oid = p.pronamespace`);
  const owners = new Map(rows.map(({ kind, name, owner }) => [`${kind}|${name}`, owner]));
  const direct = new Set<string>();
  const findings = new Set<string>();
  for (const { kind, name, owner } of rows) {
    if (owner === METRICS_OWNER && (kind !== 'routine' || !ROUTINES[name]?.[0])) {
      findings.add(`Metrics principal must not own ${kind} app.${name}`);
    }
  }
  for (const grant of report.objectGrants) {
    const key = grantKey(grant);
    if (grant.source === 'direct') {
      if (grant.grantOption || grant.grantor !== owners.get(`${grant.kind}|${grant.name}`) || !REQUIRED_GRANTS.has(key)) {
        findings.add(`Unexpected direct privilege: ${explainGrant(key)}`);
      } else {
        direct.add(key);
      }
    } else if (grant.viaRole !== grant.role || !REQUIRED_GRANTS.has(key)) {
      findings.add(`Unexpected effective privilege: ${explainGrant(key)}`);
    }
  }
  for (const key of REQUIRED_GRANTS) {
    if (!direct.has(key)) findings.add(`Required direct privilege missing: ${explainGrant(key)}`);
  }
  for (const grant of report.defaultGrants) {
    if (grant.source === 'direct') {
      findings.add(`Unexpected ${grant.scope} default: ${grant.creator} to ${grant.role} ${grant.privilege} on future ${grant.kind}s`);
    }
  }
  return [...findings];
}

async function inspectActors(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  const checked = [...RUNTIME_ROLES, METRICS_OWNER, ...DATA_API_ROLES];
  const { rows } = await client.query<{ name: string; login: boolean; safe: boolean; inherits: boolean }>(`
    SELECT rolname AS name, rolcanlogin AS login,
           NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication) AS safe, rolinherit AS inherits
      FROM pg_catalog.pg_roles WHERE rolname = ANY($1::text[])`, [checked]);
  const findings = checked.flatMap((role) =>
    rows.some((row) => row.name === role && row.safe && row.login === RUNTIME_ROLES.includes(role) &&
      (!row.inherits || DATA_API_ROLES.includes(role)))
      ? [] : [`Missing or unsafe database principal: ${role}`]);
  for (const membership of report.memberships) {
    findings.push(`Unexpected role membership: ${membership.member} can use ${membership.role}`);
  }
  const elevated = report.roles.filter(({ superuser, bypassRls, createRole }) => superuser || bypassRls || createRole);
  for (const { role, viaRole } of elevated) findings.push(`Elevated database authority: ${role} via ${viaRole}`);
  const { rowCount } = await client.query(`
    SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.member
      WHERE r.rolname = $1`, [METRICS_OWNER]);
  if (rowCount) findings.push('Metrics owner must not be a member of other roles');
  return findings;
}

interface Policy_Row {
  relation: string; name: string; command: string; roles: string[]; permissive: boolean;
  usingExpression: string | null; checkExpression: string | null;
}

function canonicalPredicate(expression: string | null): string {
  return (expression ?? '').replace(/[\s()]/g, '').replace(/::text/g, '').toLowerCase();
}

async function inspectPolicies(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  const { rows } = await client.query<Policy_Row>(`
    SELECT c.relname AS relation, p.polname AS name, p.polcmd AS command, p.polpermissive AS permissive,
           ARRAY(SELECT CASE WHEN role = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(role)::text END
                 FROM unnest(p.polroles) AS role ORDER BY 1) AS roles,
           pg_catalog.pg_get_expr(p.polqual, c.oid) AS "usingExpression",
           pg_catalog.pg_get_expr(p.polwithcheck, c.oid) AS "checkExpression"
      FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
      JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = 'app'`);
  const findings: string[] = [];
  for (const table of TENANT_TABLES) {
    if (!report.tenantRls.some(({ name }) => name === table)) findings.push(`Required tenant table missing: app.${table}`);
  }
  for (const company of COMPANY_RECORDS) {
    if (!report.tenantRls.some(({ name, enabled, forced }) => name === company && !enabled && !forced)) {
      findings.push(`Company record classification changed: app.${company}`);
    }
  }
  for (const table of report.tenantRls) {
    const policies = rows.filter(({ relation }) => relation === table.name);
    if (COMPANY_RECORDS.has(table.name)) {
      if (policies.length) findings.push(`Unexpected company record policy: app.${table.name}`);
      continue;
    }
    const metrics = ['users', 'devices', 'tenant_usage'].includes(table.name);
    const expectedCount = table.name === 'tenant_usage' ? 3 : metrics ? 2 : 1;
    if (!table.enabled || !table.forced || !table.tenantPolicy || policies.length !== expectedCount) {
      findings.push(`Invalid tenant RLS: app.${table.name}`);
    }
    if (!metrics) continue;
    const month = new Set([
      "period=date_trunc'month',current_timestampattimezone'utc'::date",
      "period=date_trunc'month',timezone'utc',current_timestamp::date",
    ]);
    const validMetricPolicy = (name: string, permissive: boolean) => policies.some((policy) =>
      policy.name === name && policy.command === 'r' && policy.permissive === permissive &&
      policy.roles.length === 1 && policy.roles[0] === METRICS_OWNER && policy.checkExpression === null &&
      (table.name === 'tenant_usage' ? month.has(canonicalPredicate(policy.usingExpression))
        : policy.usingExpression === 'true'));
    if (!validMetricPolicy('admin_metrics_read', true) ||
        (table.name === 'tenant_usage' && !validMetricPolicy('admin_metrics_month_guard', false))) {
      findings.push(`Invalid metrics RLS: app.${table.name}`);
    }
  }
  return findings;
}

async function inspectRoutines(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{
    signature: string; definer: boolean; owner: string; settings: string[] | null; body: string; language: string;
    volatility: string; result: string; leakproof: boolean;
  }>(`
    SELECT format('%I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)) AS signature,
           p.prosecdef AS definer, pg_catalog.pg_get_userbyid(p.proowner)::text AS owner,
           p.proconfig AS settings, p.prosrc AS body, l.lanname AS language, p.provolatile AS volatility,
           pg_catalog.pg_get_function_result(p.oid) AS result, p.proleakproof AS leakproof
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE ns.nspname = 'app'`);
  const findings: string[] = [];
  const routineNames = new Set(Object.keys(ROUTINES));
  for (const routine of rows) {
    const expected = ROUTINES[routine.signature];
    if (!expected) {
      if (routine.definer) findings.push(`Unexpected SECURITY DEFINER routine: app.${routine.signature}`);
      continue;
    }
    routineNames.delete(routine.signature);
    const [definer, language, volatility, result, expectedBody] = expected;
    const actualBody = createHash('sha256').update(routine.body).digest('hex');
    if (routine.definer !== definer || !routine.settings || routine.settings.length !== 1 ||
        routine.settings[0] !== 'search_path=pg_catalog, pg_temp' || actualBody !== expectedBody ||
        routine.language !== language || routine.volatility !== volatility || routine.result !== result || routine.leakproof ||
        (definer && routine.owner !== METRICS_OWNER)) {
      findings.push(`Routine definition or owner changed: app.${routine.signature}`);
    }
  }
  for (const missing of routineNames) findings.push(`Required routine missing: app.${missing}`);
  return findings;
}

async function inspectAuditTriggers(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{
    relation: string; name: string; routine: string; schema: string; type: number; enabled: string;
    deferrable: boolean; deferred: boolean;
  }>(`
    SELECT c.relname AS relation, t.tgname AS name, p.proname AS routine, f.nspname AS schema,
           t.tgtype AS type, t.tgenabled AS enabled, t.tgdeferrable AS deferrable, t.tginitdeferred AS deferred
      FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
      JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid JOIN pg_catalog.pg_namespace f ON f.oid = p.pronamespace
      WHERE ns.nspname = 'app' AND c.relname IN ('platform_audit_head', 'platform_audit_logs') AND NOT t.tgisinternal`);
  const findings = AUDIT_TRIGGERS.flatMap(([relation, name, routine, type, deferred]) =>
    rows.some((row) => row.relation === relation && row.name === name && row.routine === routine &&
      row.schema === 'app' && row.type === type && row.enabled === 'O' && row.deferrable === deferred && row.deferred === deferred)
      ? [] : [`Audit integrity trigger missing or changed: app.${relation}.${name}`]);
  if (rows.length !== AUDIT_TRIGGERS.length) findings.push('Unexpected audit integrity trigger inventory');
  return findings;
}

/** The caller uses one repeatable-read transaction for this policy and the inspector's catalog evidence. */
export async function verifyRuntimeAcl(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  return [
    ...await inspectGrants(client, report),
    ...await inspectActors(client, report),
    ...await inspectPolicies(client, report),
    ...await inspectRoutines(client),
    ...await inspectAuditTriggers(client),
  ].sort();
}
