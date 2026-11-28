import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
import { assertDatabaseAccess, inspectDatabaseAccess } from '../../Database/Scripts/Db_Acl';
import { compareProposedDatabaseBaseline } from '../../Database/Scripts/Db_Acl_Baseline';
import { ORIGINAL_MIGRATION_FILES, runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

describe('app database access inspection', () => {
  let admin: Client;

  beforeAll(async () => {
    const connect = await createDisposableScenario('acl_legacy');
    const migration = await connect('migration');
    try {
      const directory = mkdtempSync(join(tmpdir(), 'vehicle-acl-legacy-'));
      try {
        for (const name of ORIGINAL_MIGRATION_FILES) {
          copyFileSync(join(__dirname, '../../Database/Migrations', name), join(directory, name));
        }
        await runMigrations(migration, { connectionMode: 'direct', migrationsDir: directory });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    } finally {
      await migration.end();
    }
    admin = await connect('bootstrap');
  });

  afterAll(async () => {
    await admin?.end();
  });

  it('recognizes the identity RLS baseline and reports the known metering and ACL gaps', async () => {
    const report = await inspectDatabaseAccess(admin);
    const identityTables = report.tenantRls.filter((table) => table.name !== 'tenant_usage');

    expect(identityTables.map((table) => table.name)).toEqual([
      'devices', 'login_attempts', 'refresh_tokens', 'role_permissions', 'roles', 'user_roles', 'users',
    ]);
    expect(identityTables.every((table) =>
      table.enabled && table.forced && table.tenantPolicy && !table.extraPermissivePolicy)).toBe(true);
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.stringContaining('Invalid tenant RLS: app.tenant_usage'),
      'Unexpected object grant: app_rw INSERT on relation app.tenant_usage (grantor=phase1a_migrator)',
      'Unexpected object grant: app_rw UPDATE on relation app.tenant_usage (grantor=phase1a_migrator)',
      'Unexpected app default grant for phase1a_migrator: app_rw INSERT on future relations (grantor=phase1a_migrator)',
      'Unexpected app default grant for phase1a_migrator: app_rw EXECUTE on future routines (grantor=phase1a_migrator)',
    ]));
    expect(report.defaultGrants).toContainEqual(expect.objectContaining({
      creator: 'phase1a_migrator', scope: 'global', source: 'direct', role: 'PUBLIC',
      kind: 'routine', privilege: 'EXECUTE',
    }));
    expect(report.objectGrants).toContainEqual(expect.objectContaining({
      source: 'direct', role: 'PUBLIC', kind: 'routine', name: 'enable_tenant_rls(tbl regclass)', privilege: 'EXECUTE',
    }));
    expect(report.objectGrants.every((grant) => grant.name !== 'schema_migrations')).toBe(true);
    expect(report.normalizedFindings).toHaveLength(17);
    expect(compareProposedDatabaseBaseline([...report.normalizedFindings].reverse())).toEqual({ added: [], removed: [] });
    expect(report.normalizedFindings.filter((finding) =>
      finding.code === 'object-grant' && finding.name === 'enable_tenant_rls(tbl regclass)'))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'PUBLIC' }),
        expect.objectContaining({ role: 'app_rw' }),
      ]));
    expect(() => assertDatabaseAccess(report)).toThrow('database access finding(s) require attention');
  });

  it('detects an unexpected direct grant covered by PUBLIC and a missing legacy observation', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`
        GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO anon;
        REVOKE SELECT ON app.tenant_usage FROM app_rw;
      `);
      const report = await inspectDatabaseAccess(admin);
      expect(compareProposedDatabaseBaseline(report.normalizedFindings)).toEqual({
        added: [expect.objectContaining({ code: 'object-grant', role: 'anon', name: 'current_tenant_id()', privilege: 'EXECUTE' })],
        removed: [expect.objectContaining({ code: 'object-grant', role: 'app_rw', name: 'tenant_usage', privilege: 'SELECT' })],
      });
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('keeps independent direct grants from different grantors', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`
        CREATE ROLE acl_fixture_grantor NOLOGIN;
        GRANT USAGE ON SCHEMA app TO acl_fixture_grantor;
        GRANT EXECUTE ON FUNCTION app.touch_updated_at() TO acl_fixture_grantor WITH GRANT OPTION;
        SET LOCAL ROLE acl_fixture_grantor;
        GRANT EXECUTE ON FUNCTION app.touch_updated_at() TO app_rw;
        RESET ROLE;
      `);
      const report = await inspectDatabaseAccess(admin);
      const grantors = report.normalizedFindings.flatMap((finding) =>
        finding.code === 'object-grant' && finding.name === 'touch_updated_at()' && finding.role === 'app_rw'
          ? [finding.grantor]
          : []);
      expect(grantors.sort()).toEqual(['acl_fixture_grantor', 'phase1a_migrator']);
      const { added, removed } = compareProposedDatabaseBaseline(report.normalizedFindings);
      expect(added).toContainEqual(expect.objectContaining({
        code: 'object-grant', name: 'touch_updated_at()', role: 'app_rw', grantor: 'acl_fixture_grantor',
      }));
      expect(removed).toEqual([]);
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('exits unsuccessfully when a new grant differs from the disposable proposal', async () => {
    // The CLI uses its own connection, so publish this short-lived change only to the disposable fixture.
    await admin.query('GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO anon');
    try {
      const cli = join(__dirname, '../../Database/Scripts/Check_Rls_Coverage.ts');
      const result = spawnSync(process.execPath, ['-r', 'ts-node/register', cli, '--compare-proposed-baseline', 'acl_legacy'], {
        encoding: 'utf8', timeout: 15_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('ADDED: Unexpected object grant: anon EXECUTE on routine app.current_tenant_id()');
      expect(result.stderr).toContain('unapproved review proposal');
    } finally {
      await admin.query('REVOKE EXECUTE ON FUNCTION app.current_tenant_id() FROM anon');
    }
  });

  it('detects a nested membership with admin option even when access cannot be inherited or assumed', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`
        CREATE ROLE acl_fixture_parent NOLOGIN;
        CREATE ROLE acl_fixture_admin_only NOLOGIN;
        GRANT acl_fixture_parent TO app_rw WITH INHERIT FALSE, SET FALSE;
        GRANT acl_fixture_admin_only TO acl_fixture_parent WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
      `);
      const report = await inspectDatabaseAccess(admin);
      expect(compareProposedDatabaseBaseline(report.normalizedFindings)).toEqual({
        added: [
          expect.objectContaining({ code: 'role-membership', member: 'acl_fixture_parent', role: 'acl_fixture_admin_only',
            adminOption: true, inheritOption: false, setOption: false }),
          expect.objectContaining({ code: 'role-membership', member: 'app_rw', role: 'acl_fixture_parent',
            adminOption: false, inheritOption: false, setOption: false }),
        ],
        removed: [],
      });
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('reports column-level grants, effective SET ROLE access, and creator-specific defaults', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`
        CREATE ROLE acl_fixture_creator NOLOGIN;
        CREATE ROLE acl_fixture_unrelated NOLOGIN;
        CREATE ROLE acl_fixture_bridge NOLOGIN;
        GRANT acl_fixture_bridge TO app_rw;
        REVOKE SELECT ON app.tenant_usage FROM app_rw;
        GRANT SELECT (period) ON app.tenant_usage TO acl_fixture_bridge;
        GRANT USAGE ON SCHEMA app TO acl_fixture_bridge;
        ALTER DEFAULT PRIVILEGES FOR ROLE acl_fixture_creator GRANT UPDATE ON TABLES TO app_rw;
        ALTER DEFAULT PRIVILEGES FOR ROLE acl_fixture_creator IN SCHEMA app GRANT SELECT ON TABLES TO app_rw;
        ALTER DEFAULT PRIVILEGES FOR ROLE acl_fixture_unrelated GRANT DELETE ON TABLES TO app_rw;
      `);

      const report = await inspectDatabaseAccess(admin);
      expect(report.objectGrants).toEqual(expect.arrayContaining([
        expect.objectContaining({
          source: 'direct', role: 'acl_fixture_bridge', kind: 'column', name: 'tenant_usage.period', privilege: 'SELECT',
        }),
        expect.objectContaining({
          source: 'effective', role: 'app_rw', viaRole: 'acl_fixture_bridge', kind: 'column',
          name: 'tenant_usage.period', privilege: 'SELECT',
        }),
      ]));
      expect(report.defaultGrants).toEqual(expect.arrayContaining([
        expect.objectContaining({ creator: 'acl_fixture_creator', scope: 'global', privilege: 'UPDATE' }),
        expect.objectContaining({ creator: 'acl_fixture_creator', scope: 'app', privilege: 'SELECT' }),
      ]));
      expect(report.defaultGrants.some((row) => row.creator === 'acl_fixture_unrelated')).toBe(false);

      await admin.query(`
        CREATE ROLE acl_fixture_inherited NOLOGIN;
        ALTER ROLE app_rw INHERIT;
        GRANT acl_fixture_inherited TO app_rw;
        GRANT SELECT (storage_mb) ON app.tenant_usage TO acl_fixture_inherited;
      `);
      const inherited = await inspectDatabaseAccess(admin);
      expect(inherited.objectGrants).toContainEqual(expect.objectContaining({
        source: 'effective', role: 'app_rw', viaRole: 'app_rw', kind: 'column',
        name: 'tenant_usage.storage_mb', privilege: 'SELECT',
      }));
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('reports incorrect policy predicates and overlapping permissive policies by catalog evidence', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`
        ALTER POLICY tenant_isolation ON app.roles WITH CHECK (true);
        CREATE POLICY acl_fixture_permissive ON app.users FOR SELECT USING (true);
      `);

      const report = await inspectDatabaseAccess(admin);
      expect(report.findings).toEqual(expect.arrayContaining([
        expect.stringMatching(/Invalid tenant RLS: app\.roles .*tenant_policy=false/),
        expect.stringMatching(/Invalid tenant RLS: app\.users .*extra_permissive_policy=true/),
      ]));
    } finally {
      await admin.query('ROLLBACK');
    }
  });
});
