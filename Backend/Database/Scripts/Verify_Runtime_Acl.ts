import { createHash } from 'node:crypto';
import type { Client } from 'pg';
import type { Db_Access_Report } from './Db_Acl';
import { RUNTIME_GRANTS } from './Runtime_Acl_Policy';

const RUNTIME_ROLES = ['app_rw', 'platform_rw', 'usage_rw'];
const DATA_API_ROLES = ['anon', 'authenticated'];
const METRICS_OWNER = 'app_metrics_reader';
const COMPANY_RECORDS = new Set(['platform_audit_logs', 'station_requests']);

const TENANT_TABLES = [
  'branches',
  'devices',
  'export_jobs',
  'import_jobs',
  'import_rows',
  'integrations',
  'journal_entries',
  'journal_lines',
  'journal_periods',
  'ledger_accounts',
  'login_attempts',
  'notifications',
  'owner_invitations',
  'plate_scan_consumptions',
  'refresh_tokens',
  'role_permissions',
  'roles',
  'service_categories',
  'service_prices',
  'services',
  'station_mfa_challenges',
  'tax_rates',
  'tenant_audit_logs',
  'tenant_settings',
  'tenant_usage',
  'user_recovery_codes',
  'user_roles',
  'users',
  'worker_branches',
  'worker_documents',
  'worker_profiles',
  'worker_schedules',
];

type Routine_Rule = [
  definer: boolean,
  language: 'sql' | 'plpgsql',
  volatility: 'i' | 's' | 'v',
  result: string,
  sha256: string,
  migrationOwned?: true,
];

const AUDIT_APPEND = 'append_tenant_access_audit(actor uuid, event_action text, target uuid)';
const WORKER_TITLE_UPDATE = 'update_worker_job_title(target uuid, expected_version integer, new_title text)';

const ROUTINES: Record<string, Routine_Rule> = {
  [WORKER_TITLE_UPDATE]: [
    true,
    'sql',
    'v',
    'integer',
    'c406a4a9752f21e25adee303fb8da4292c7c9fefaf58571c0fb21eb174ae6e87',
    true,
  ],
  'platform_tenant_counts()': [
    true,
    'sql',
    's',
    'TABLE(tenant_id uuid, active_users integer, invited_users integer, devices integer)',
    '18d7ff9c094abbde14290f33a77f1056f36df5610cb9418c70f3a7d883953953',
  ],
  'admin_current_tenant_usage()': [
    true,
    'sql',
    's',
    'TABLE(tenant_id uuid, plate_scans integer)',
    'd700607b290f245bdfab34f6b35e52c443454b0b2614cf4f517ad1042d775f51',
  ],
  'current_tenant_id()': [
    false,
    'sql',
    's',
    'uuid',
    '5f996a57fb297eb41cbb6e52005184e2b73df2551a68049a7118551fccd87f47',
  ],
  'uuidv7()': [false, 'plpgsql', 'v', 'uuid', '498409842fdc238431098be3093631c564780f63a3d33dd024523de2f0e1f3a3'],
  'enable_tenant_rls(tbl regclass)': [
    false,
    'plpgsql',
    'v',
    'void',
    'c53051feebb9276f147ae02b12798eb4747f253ab2824b81cfeaf6988afc0e93',
  ],
  'touch_updated_at()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    'ee656380d665e980c124d6cdc34b7908fbd8661c87fb42e1dba28754c38f3587',
  ],
  'validate_platform_audit_append()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '9a5aa03d470f9276bc13d82bbcefc6e6a4afd687206a7e420d4b1fdc256530e1',
  ],
  'validate_platform_audit_head()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '080448682843f93b3051ea7dd2d41f32fe870e58d843b22014755c0a5c46ccab',
  ],
  'require_platform_audit_head_advance()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '593fccdfbf71dca45bffc2192f96e289e2173eba8cb46d6bff9f693e54f6e357',
  ],
  [AUDIT_APPEND]: [
    true,
    'plpgsql',
    'v',
    'void',
    'e47505209af3e6bc2b343e1302347dfc23614d871b252dd46fce25fa701eec86',
    true,
  ],
  'tenant_audit_hash(tenant uuid, event_seq bigint, actor uuid, event_action text, entity_type text, entity_id text, event_details jsonb, event_at timestamp with time zone, previous_hash text)':
    [false, 'sql', 'i', 'text', '20782db031c9c75fe84383ba28ddfab1aec1ab0d41aef22bceb7625ed49a1bce', true],
  'validate_tenant_audit_append()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '7cb6af85ffd30e4393ff43c6aa59f2accd9c19474aac31176dc714d828a5a3b5',
    true,
  ],
  'reject_tenant_audit_mutation()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '6d7269426f9234855af7a8f01a819be26b2d43ea8257d6645edbe2c0cfcd1c54',
    true,
  ],
  'guard_journal_entry()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    'ef22c557e60740fb1cdfe40f757bcf35e3540e5df54d219ce67e6fa1c4ea7ccf',
    true,
  ],
  'guard_journal_line()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '2632ef975bff603b78e05ce157a7c3e3f4cb655b4300b93d5b7955f27c45086d',
    true,
  ],
  'guard_journal_period()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '7e6a7281822543f2fa4e7f5a67e6771e7719cd02c2aa8813544700237162da51',
    true,
  ],
  'lock_journal_period(target_month date)': [
    false,
    'plpgsql',
    'v',
    'timestamp with time zone',
    'e7edb90fd34c211d9331f0cbbf7587c3e390c79eae90abfd8e5d6482f176f6dd',
    true,
  ],
  'guard_journal_entry_period()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '754a01bc5c5086f4cb391d15791fa72eaa3942ce80bcb68dec4e6171dd2de2ac',
    true,
  ],
  'guard_data_exchange_identity()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '627e162114cd7d8f1f5112d63797f07330feb3ee29577d627efc411703750f85',
    true,
  ],
  'require_journal_balance()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '05e9ccfda532d1debc7e1154edb8e68a6378d26e2333bc333b3f5ca7836a77bd',
    true,
  ],
  'reject_journal_truncate()': [
    false,
    'plpgsql',
    'v',
    'trigger',
    '2ff52e000ff2c9ab09fc377ae266ee57708c7d2d5e48ca8b403e2f05e8154ae0',
    true,
  ],
  'provision_default_ledger_accounts()': [
    true,
    'plpgsql',
    'v',
    'trigger',
    'aaafb5ceb23428bc007ae0bbcfd0369f05a524eb810c76bb0e31eeae1ddf73dd',
    true,
  ],
};

const INTEGRITY_TRIGGERS = [
  ['platform_audit_logs', 'platform_audit_validate_append', 'validate_platform_audit_append', 7, false],
  ['platform_audit_head', 'platform_audit_validate_head', 'validate_platform_audit_head', 19, false],
  ['platform_audit_logs', 'platform_audit_require_head', 'require_platform_audit_head_advance', 5, true],
  ['tenant_audit_logs', 'tenant_audit_validate_append', 'validate_tenant_audit_append', 7, false],
  ['tenant_audit_logs', 'tenant_audit_reject_update', 'reject_tenant_audit_mutation', 27, false],
  ['tenant_audit_logs', 'tenant_audit_reject_truncate', 'reject_tenant_audit_mutation', 34, false],
  ['journal_entries', 'journal_entry_guard', 'guard_journal_entry', 19, false],
  ['journal_entries', 'journal_entry_period_guard', 'guard_journal_entry_period', 31, false],
  ['journal_lines', 'journal_line_guard', 'guard_journal_line', 31, false],
  ['journal_entries', 'journal_entry_require_balance', 'require_journal_balance', 5, true],
  ['journal_lines', 'journal_line_require_balance', 'require_journal_balance', 29, true],
  ['journal_entries', 'journal_entries_reject_truncate', 'reject_journal_truncate', 34, false],
  ['journal_lines', 'journal_lines_reject_truncate', 'reject_journal_truncate', 34, false],
  ['journal_periods', 'journal_period_guard', 'guard_journal_period', 27, false],
  ['journal_periods', 'journal_periods_reject_truncate', 'reject_journal_truncate', 34, false],
  ['import_jobs', 'import_jobs_identity_guard', 'guard_data_exchange_identity', 19, false, 'Data exchange'],
  ['import_rows', 'import_rows_identity_guard', 'guard_data_exchange_identity', 19, false, 'Data exchange'],
  ['export_jobs', 'export_jobs_identity_guard', 'guard_data_exchange_identity', 19, false, 'Data exchange'],
  ['tenants', 'trg_tenants_updated', 'touch_updated_at', 19, false],
  ['tenants', 'provision_default_ledger_accounts', 'provision_default_ledger_accounts', 5, false],
] as const;

const REQUIRED_GRANTS = new Set(
  Object.entries(RUNTIME_GRANTS).flatMap(([role, rules]) =>
    rules.flatMap((rule) => {
      const [kind, name, privilege, columns] = rule;
      return columns
        ? columns.split(' ').map((column) => `${role}|${privilege}|column|${name}.${column}`)
        : [`${role}|${privilege}|${kind}|${name}`];
    }),
  ),
);

function grantKey(grant: Db_Access_Report['objectGrants'][number]): string {
  return [grant.role, grant.privilege, grant.kind, grant.name].join('|');
}

function explainGrant(key: string): string {
  const [role, privilege, kind, name] = key.split('|');
  return `${role} ${privilege} on ${kind} ${kind === 'schema' ? name : `app.${name}`}`;
}

async function inspectGrants(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  // Catalog name values would truncate routine identities to 63 bytes in the UNION.
  const { rows } = await client.query<{
    kind: string;
    name: string;
    owner: string;
  }>(`
    WITH ns AS (
      SELECT oid, nspowner
      FROM pg_catalog.pg_namespace
      WHERE nspname = 'app'
    )
    SELECT 'schema' AS kind, 'app'::text AS name,
           pg_catalog.pg_get_userbyid(nspowner)::text AS owner
    FROM ns

    UNION ALL

    SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'relation' END,
           c.relname::text,
           pg_catalog.pg_get_userbyid(c.relowner)
    FROM pg_catalog.pg_class c
    JOIN ns ON ns.oid = c.relnamespace

    UNION ALL

    SELECT 'column',
           format('%I.%I', c.relname, a.attname),
           pg_catalog.pg_get_userbyid(c.relowner)
    FROM pg_catalog.pg_class c
    JOIN ns ON ns.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = c.oid
     AND a.attnum > 0
     AND NOT a.attisdropped

    UNION ALL

    SELECT 'routine',
           format('%I(%s)', p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)),
           pg_catalog.pg_get_userbyid(p.proowner)
    FROM pg_catalog.pg_proc p
    JOIN ns ON ns.oid = p.pronamespace
  `);

  const owners = new Map(rows.map(({ kind, name, owner }) => [`${kind}|${name}`, owner]));

  const direct = new Set<string>();
  const findings = new Set<string>();

  for (const { kind, name, owner } of rows) {
    const rule = kind === 'routine' ? ROUTINES[name] : undefined;
    if (owner === METRICS_OWNER && (!rule?.[0] || rule[5])) {
      findings.add(`Metrics principal must not own ${kind} app.${name}`);
    }
  }

  if (owners.get('relation|tenant_audit_logs') !== owners.get('relation|schema_migrations')) {
    findings.add('Tenant audit table must be owned by the migration owner');
  }
  if (owners.get('relation|ledger_accounts') !== owners.get('relation|schema_migrations')) {
    findings.add('Ledger accounts must be owned by the migration owner');
  }
  for (const table of [
    'export_jobs',
    'import_jobs',
    'import_rows',
    'integrations',
    'journal_entries',
    'journal_lines',
    'journal_periods',
    'notifications',
    'tenant_settings',
    'worker_documents',
    'worker_profiles',
    'worker_schedules',
  ]) {
    if (owners.get(`relation|${table}`) !== owners.get('relation|schema_migrations')) {
      findings.add(`app.${table} must be owned by the migration owner`);
    }
  }

  for (const grant of report.objectGrants) {
    const key = grantKey(grant);

    if (grant.source === 'direct') {
      if (
        grant.grantOption ||
        grant.grantor !== owners.get(`${grant.kind}|${grant.name}`) ||
        !REQUIRED_GRANTS.has(key)
      ) {
        findings.add(`Unexpected direct privilege: ${explainGrant(key)}`);
      } else {
        direct.add(key);
      }
    } else if (grant.viaRole !== grant.role || !REQUIRED_GRANTS.has(key)) {
      findings.add(`Unexpected effective privilege: ${explainGrant(key)}`);
    }
  }

  for (const key of REQUIRED_GRANTS) {
    if (!direct.has(key)) {
      findings.add(`Required direct privilege missing: ${explainGrant(key)}`);
    }
  }

  for (const grant of report.defaultGrants) {
    if (grant.source === 'direct') {
      findings.add(
        `Unexpected ${grant.scope} default: ${grant.creator} to ${grant.role} ${grant.privilege} on future ${grant.kind}s`,
      );
    }
  }

  return [...findings];
}

async function inspectActors(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  const checked = [...RUNTIME_ROLES, METRICS_OWNER, ...DATA_API_ROLES];

  const { rows } = await client.query<{
    name: string;
    login: boolean;
    safe: boolean;
    inherits: boolean;
  }>(
    `
    SELECT rolname AS name,
           rolcanlogin AS login,
           NOT (
             rolsuper OR rolbypassrls OR rolcreaterole OR
             rolcreatedb OR rolreplication
           ) AS safe,
           rolinherit AS inherits
    FROM pg_catalog.pg_roles
    WHERE rolname = ANY($1::text[])
  `,
    [checked],
  );

  const findings = checked.flatMap((role) =>
    rows.some(
      (row) =>
        row.name === role &&
        row.safe &&
        row.login === RUNTIME_ROLES.includes(role) &&
        (!row.inherits || DATA_API_ROLES.includes(role)),
    )
      ? []
      : [`Missing or unsafe database principal: ${role}`],
  );

  for (const membership of report.memberships) {
    findings.push(`Unexpected role membership: ${membership.member} can use ${membership.role}`);
  }

  const elevated = report.roles.filter(({ superuser, bypassRls, createRole }) => superuser || bypassRls || createRole);

  for (const { role, viaRole } of elevated) {
    findings.push(`Elevated database authority: ${role} via ${viaRole}`);
  }

  const { rowCount } = await client.query(
    `
    SELECT 1
    FROM pg_catalog.pg_auth_members m
    JOIN pg_catalog.pg_roles r ON r.oid = m.member
    WHERE r.rolname = $1
  `,
    [METRICS_OWNER],
  );

  if (rowCount) {
    findings.push('Metrics owner must not be a member of other roles');
  }

  return findings;
}

interface Policy_Row {
  relation: string;
  name: string;
  command: string;
  roles: string[];
  permissive: boolean;
  usingExpression: string | null;
  checkExpression: string | null;
}

function canonicalPredicate(expression: string | null): string {
  return (expression ?? '')
    .replace(/[\s()]/g, '')
    .replace(/::text/g, '')
    .toLowerCase();
}

async function inspectPolicies(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  const { rows } = await client.query<Policy_Row>(`
    SELECT c.relname AS relation,
           p.polname AS name,
           p.polcmd AS command,
           p.polpermissive AS permissive,
           ARRAY(
             SELECT CASE
               WHEN role = 0 THEN 'PUBLIC'
               ELSE pg_catalog.pg_get_userbyid(role)::text
             END
             FROM unnest(p.polroles) AS role
             ORDER BY 1
           ) AS roles,
           pg_catalog.pg_get_expr(p.polqual, c.oid) AS "usingExpression",
           pg_catalog.pg_get_expr(p.polwithcheck, c.oid) AS "checkExpression"
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'app'
  `);

  const findings: string[] = [];

  for (const table of TENANT_TABLES) {
    if (!report.tenantRls.some(({ name }) => name === table)) {
      findings.push(`Required tenant table missing: app.${table}`);
    }
  }

  for (const company of COMPANY_RECORDS) {
    if (!report.tenantRls.some(({ name, enabled, forced }) => name === company && !enabled && !forced)) {
      findings.push(`Company record classification changed: app.${company}`);
    }
  }

  for (const table of report.tenantRls) {
    const policies = rows.filter(({ relation }) => relation === table.name);

    if (COMPANY_RECORDS.has(table.name)) {
      if (policies.length) {
        findings.push(`Unexpected company record policy: app.${table.name}`);
      }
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

    const validMetricPolicy = (name: string, permissive: boolean) =>
      policies.some(
        (policy) =>
          policy.name === name &&
          policy.command === 'r' &&
          policy.permissive === permissive &&
          policy.roles.length === 1 &&
          policy.roles[0] === METRICS_OWNER &&
          policy.checkExpression === null &&
          (table.name === 'tenant_usage'
            ? month.has(canonicalPredicate(policy.usingExpression))
            : policy.usingExpression === 'true'),
      );

    if (
      !validMetricPolicy('admin_metrics_read', true) ||
      (table.name === 'tenant_usage' && !validMetricPolicy('admin_metrics_month_guard', false))
    ) {
      findings.push(`Invalid metrics RLS: app.${table.name}`);
    }
  }

  return findings;
}

async function inspectRoutines(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{
    signature: string;
    definer: boolean;
    owner: string;
    migrationOwned: boolean;
    settings: string[] | null;
    body: string;
    language: string;
    volatility: string;
    result: string;
    leakproof: boolean;
  }>(`
    SELECT format(
             '%I(%s)',
             p.proname,
             pg_catalog.pg_get_function_identity_arguments(p.oid)
           ) AS signature,
           p.prosecdef AS definer,
           pg_catalog.pg_get_userbyid(p.proowner)::text AS owner,
           p.proowner = (
             SELECT relowner FROM pg_catalog.pg_class
             WHERE oid = pg_catalog.to_regclass('app.schema_migrations')
           ) AS "migrationOwned",
           p.proconfig AS settings,
           p.prosrc AS body,
           l.lanname AS language,
           p.provolatile AS volatility,
           pg_catalog.pg_get_function_result(p.oid) AS result,
           p.proleakproof AS leakproof
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace ns ON ns.oid = p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE ns.nspname = 'app'
  `);

  const findings: string[] = [];
  const routineNames = new Set(Object.keys(ROUTINES));

  for (const routine of rows) {
    const expected = ROUTINES[routine.signature];

    if (!expected) {
      if (routine.definer) {
        findings.push(`Unexpected SECURITY DEFINER routine: app.${routine.signature}`);
      }
      continue;
    }

    routineNames.delete(routine.signature);

    const [definer, language, volatility, result, expectedBody, migrationOwned] = expected;
    const actualBody = createHash('sha256').update(routine.body).digest('hex');
    const settings = ['search_path=pg_catalog, pg_temp'];
    if ([AUDIT_APPEND, 'provision_default_ledger_accounts()', WORKER_TITLE_UPDATE].includes(routine.signature)) {
      settings.push('row_security=on');
    }

    if (
      routine.definer !== definer ||
      !routine.settings ||
      routine.settings.length !== settings.length ||
      !settings.every((setting) => routine.settings?.includes(setting)) ||
      actualBody !== expectedBody ||
      routine.language !== language ||
      routine.volatility !== volatility ||
      routine.result !== result ||
      routine.leakproof ||
      (migrationOwned && !routine.migrationOwned) ||
      (definer && !migrationOwned && routine.owner !== METRICS_OWNER)
    ) {
      findings.push(`Routine definition or owner changed: app.${routine.signature}`);
    }
  }

  for (const missing of routineNames) {
    findings.push(`Required routine missing: app.${missing}`);
  }

  return findings;
}

async function inspectIntegrityTriggers(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{
    relation: string;
    name: string;
    routine: string;
    schema: string;
    type: number;
    enabled: string;
    deferrable: boolean;
    deferred: boolean;
    unqualified: boolean;
  }>(
    `
    SELECT c.relname AS relation,
           t.tgname AS name,
           p.proname AS routine,
           f.nspname AS schema,
           t.tgtype AS type,
           t.tgenabled AS enabled,
           t.tgdeferrable AS deferrable,
           t.tginitdeferred AS deferred,
           (t.tgqual IS NULL AND t.tgnargs = 0 AND cardinality(t.tgattr::smallint[]) = 0
             AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL) AS unqualified
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
    JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
    JOIN pg_catalog.pg_namespace f ON f.oid = p.pronamespace
    WHERE ns.nspname = 'app'
      AND c.relname = ANY($1::text[])
      AND NOT t.tgisinternal
  `,
    [[...new Set(INTEGRITY_TRIGGERS.map(([relation]) => relation))]],
  );

  const findings = INTEGRITY_TRIGGERS.flatMap(([relation, name, routine, type, deferred, area]) =>
    rows.some(
      (row) =>
        row.relation === relation &&
        row.name === name &&
        row.routine === routine &&
        row.schema === 'app' &&
        row.type === type &&
        row.enabled === 'O' &&
        row.unqualified &&
        row.deferrable === deferred &&
        row.deferred === deferred,
    )
      ? []
      : [
          `${area ?? (relation === 'tenants' ? 'Provisioning' : relation.startsWith('journal_') ? 'Journal' : 'Audit')} integrity trigger missing or changed: app.${relation}.${name}`,
        ],
  );

  if (rows.length !== INTEGRITY_TRIGGERS.length) {
    findings.push('Unexpected protected integrity trigger inventory');
  }

  return findings;
}

async function inspectWorkerDirectory(client: Pick<Client, 'query'>): Promise<string[]> {
  const {
    rows: [view],
  } = await client.query<{ safeOwner: boolean; options: string[]; definition: string; dependencies: number }>(`
    SELECT NOT (owner.rolsuper OR owner.rolbypassrls)
             AND owner.oid = ledger.relowner AS "safeOwner",
           v.reloptions AS options,
           pg_catalog.pg_get_viewdef(v.oid) AS definition,
           (SELECT count(DISTINCT d.refclassid)::int
            FROM pg_catalog.pg_rewrite r
            JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = r.oid
            WHERE r.ev_class = v.oid AND r.rulename = '_RETURN'
              AND ((d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = pg_catalog.to_regclass('app.worker_profiles'))
                OR (d.refclassid = 'pg_catalog.pg_proc'::regclass AND d.refobjid = pg_catalog.to_regprocedure('app.current_tenant_id()')))
           ) AS dependencies
    FROM pg_catalog.pg_class v
    JOIN pg_catalog.pg_roles owner ON owner.oid = v.relowner
    JOIN pg_catalog.pg_class ledger ON ledger.oid = pg_catalog.to_regclass('app.schema_migrations')
    WHERE v.oid = pg_catalog.to_regclass('app.worker_directory') AND v.relkind = 'v'
  `);
  const expected = `SELECT id, tenant_id, user_id, employee_code, full_name_ar, full_name_en,
       job_title, employment_type, status, primary_branch_id, version
       FROM worker_profiles p WHERE (tenant_id = current_tenant_id());`;
  // The deparser includes schema qualification when the referenced object is not on its search path.
  const canonical = (sql: string) =>
    sql
      .replace(/\bapp\.(?=worker_profiles\b|current_tenant_id\b)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  if (
    !view?.safeOwner ||
    view.dependencies !== 2 ||
    view.options?.length !== 1 ||
    view.options[0] !== 'security_barrier=true' ||
    canonical(view.definition) !== canonical(expected)
  ) {
    return ['Worker directory view definition, options or owner changed: app.worker_directory'];
  }
  return [];
}

async function inspectWorkerScheduleConstraints(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{ kind: 'x' | 'f'; target: string | null; ready: boolean; definition: string }>(`
    SELECT c.contype AS kind,
           CASE c.confrelid
             WHEN pg_catalog.to_regclass('app.tenants') THEN 'tenants'
             WHEN pg_catalog.to_regclass('app.worker_profiles') THEN 'worker_profiles'
             WHEN pg_catalog.to_regclass('app.users') THEN 'users'
           END AS target,
           c.convalidated AND NOT c.condeferrable AND (c.contype <> 'x' OR COALESCE(
             i.indisvalid AND i.indisready AND ARRAY(
               SELECT ns.nspname || '.' || oc.opcname
               FROM unnest(i.indclass::oid[]) WITH ORDINALITY AS key(opclass, rank)
               JOIN pg_catalog.pg_opclass oc ON oc.oid = key.opclass
               JOIN pg_catalog.pg_namespace ns ON ns.oid = oc.opcnamespace
               ORDER BY key.rank
             ) = ARRAY['extensions.gist_uuid_ops', 'extensions.gist_uuid_ops', 'extensions.gist_int2_ops',
                       'pg_catalog.range_ops', 'pg_catalog.range_ops'], false)) AS ready,
           pg_catalog.pg_get_constraintdef(c.oid) AS definition
    FROM pg_catalog.pg_constraint c
    LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
    WHERE c.conrelid = pg_catalog.to_regclass('app.worker_schedules') AND c.contype IN ('x', 'f')
  `);
  const normalize = (definition: string) => definition.toLowerCase().replace(/\s+|\b(?:app|extensions)\./g, '');
  // PostgreSQL omits the default operator classes when deparsing the constraint.
  // The catalog query above checks those classes by their actual schema and name.
  const expectedOverlap = normalize(`EXCLUDE USING gist (
    tenant_id WITH =, worker_id WITH =, weekday WITH =,
    daterange(valid_from, valid_to, '[)'::text) WITH &&,
    numrange(EXTRACT(epoch FROM start_time), EXTRACT(epoch FROM end_time), '[)'::text) WITH &&
  )`);
  const exclusions = rows.filter(({ kind }) => kind === 'x');
  const findings: string[] = [];
  if (exclusions.length !== 1 || !exclusions[0].ready || normalize(exclusions[0].definition) !== expectedOverlap) {
    findings.push('Worker schedule overlap constraint missing or changed: app.worker_schedules');
  }

  const bindings = [
    ['tenant_id', 'tenants', 'id'],
    ['tenant_id,worker_id', 'worker_profiles', 'tenant_id,id'],
    ['tenant_id,created_by', 'users', 'tenant_id,id'],
  ];
  for (const [columns, target, references] of bindings) {
    const expected = normalize(`FOREIGN KEY (${columns}) REFERENCES ${target}(${references})`);
    if (
      !rows.some(
        (row) => row.kind === 'f' && row.target === target && row.ready && normalize(row.definition) === expected,
      )
    ) {
      findings.push(`Worker schedule foreign key missing or changed: app.worker_schedules -> app.${target}`);
    }
  }
  return findings;
}

const PRIVATE_TABLE_KEYS = [
  ['import_jobs', 'tenant_id,id'],
  ['import_rows', 'tenant_id,job_id,row_no'],
  ['export_jobs', 'tenant_id,id'],
  ['journal_periods', 'tenant_id,month_start'],
] as const;

const PRIVATE_TABLE_REFERENCES = [
  ['import_jobs', 'tenant_id', 'tenants', 'id'],
  ['import_jobs', 'tenant_id,confirmed_by', 'users', 'tenant_id,id'],
  ['import_rows', 'tenant_id,job_id', 'import_jobs', 'tenant_id,id'],
  ['export_jobs', 'tenant_id', 'tenants', 'id'],
  ['export_jobs', 'tenant_id,requested_by', 'users', 'tenant_id,id'],
  ['journal_periods', 'tenant_id', 'tenants', 'id'],
] as const;

async function inspectPrivateTableKeys(client: Pick<Client, 'query'>): Promise<string[]> {
  const { rows } = await client.query<{
    relation: string;
    kind: string;
    columns: string;
    target: string | null;
    references: string | null;
    valid: boolean;
  }>(
    `
    SELECT source.relname AS relation, c.contype AS kind, target.relname AS target,
           (SELECT string_agg(a.attname, ',' ORDER BY key.position)
            FROM unnest(c.conkey) WITH ORDINALITY AS key(attnum, position)
            JOIN pg_catalog.pg_attribute a ON a.attrelid = source.oid AND a.attnum = key.attnum) AS columns,
           (SELECT string_agg(a.attname, ',' ORDER BY key.position)
            FROM unnest(c.confkey) WITH ORDINALITY AS key(attnum, position)
            JOIN pg_catalog.pg_attribute a ON a.attrelid = target.oid AND a.attnum = key.attnum) AS "references",
           c.convalidated AND NOT c.condeferrable AND i.indisvalid AND i.indisready AND i.indisunique AND
             CASE WHEN c.contype = 'p' THEN i.indisprimary
               ELSE target.relnamespace = ns.oid AND c.confmatchtype = 's'
                 AND c.confdeltype = 'a' AND c.confupdtype = 'a'
                 AND (SELECT count(*) = 4 AND bool_and(t.tgenabled IN ('O', 'A'))
                      FROM pg_catalog.pg_trigger t WHERE t.tgconstraint = c.oid AND t.tgisinternal)
             END AS valid
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class source ON source.oid = c.conrelid
    JOIN pg_catalog.pg_namespace ns ON ns.oid = source.relnamespace
    JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
    LEFT JOIN pg_catalog.pg_class target ON target.oid = c.confrelid
    WHERE ns.nspname = 'app' AND source.relname = ANY($1::text[]) AND c.contype IN ('p', 'f')
    `,
    [PRIVATE_TABLE_KEYS.map(([relation]) => relation)],
  );

  const findings = PRIVATE_TABLE_KEYS.flatMap(([relation, columns]) =>
    rows.some((row) => row.relation === relation && row.kind === 'p' && row.columns === columns && row.valid)
      ? []
      : [`Private table primary key missing or changed: app.${relation} (${columns})`],
  );
  for (const [relation, columns, target, references] of PRIVATE_TABLE_REFERENCES) {
    if (
      !rows.some(
        (row) =>
          row.relation === relation &&
          row.kind === 'f' &&
          row.columns === columns &&
          row.target === target &&
          row.references === references &&
          row.valid,
      )
    ) {
      findings.push(`Private table foreign key missing or changed: app.${relation} (${columns}) -> app.${target}`);
    }
  }
  return findings;
}

/** The caller uses one repeatable-read transaction for this policy and the inspector's catalog evidence. */
export async function verifyRuntimeAcl(client: Pick<Client, 'query'>, report: Db_Access_Report): Promise<string[]> {
  return [
    ...(await inspectGrants(client, report)),
    ...(await inspectActors(client, report)),
    ...(await inspectPolicies(client, report)),
    ...(await inspectRoutines(client)),
    ...(await inspectIntegrityTriggers(client)),
    ...(await inspectWorkerDirectory(client)),
    ...(await inspectWorkerScheduleConstraints(client)),
    ...(await inspectPrivateTableKeys(client)),
  ].sort();
}
