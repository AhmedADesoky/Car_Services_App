import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
import { ORIGINAL_MIGRATION_FILES, runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';
import { PERMISSIONS } from '../../src/Common/Rbac/Default_Roles';

const migrationsDir = join(__dirname, '../../Database/Migrations');
const upstreamFiles = [
  '0004_Security_Hardening.sql',
  '202611241000_Platform_Admin.sql',
  '202611241200_Platform_Counts_Fix.sql',
  '202611250900_Station_Identity.sql',
];
const catalogueFile = '202611261000_Core_Permission_Catalogue.sql';
const tenantAuditFile = '202611291000_Tenant_Audit_Chain.sql';
const forwardFiles = [
  catalogueFile,
  '202611261100_Security_Runtime_Acl.sql',
  '202611261200_Access_Branch_Scopes.sql',
  '202611261300_Security_Audit_Chain.sql',
  '202611281000_Plans_Usage_Consumption.sql',
  '202611281100_Auth_Station_Mfa_Challenges.sql',
  tenantAuditFile,
  '202611301000_Catalog_Pricing.sql',
  '202611301100_Branches_Geofences.sql',
  '202611301200_Accounting_Ledger_Accounts.sql',
  '202611301300_Accounting_Journal_Integrity.sql',
  '202611301400_Workers_Profile_Schedules.sql',
  '202612021000_Accounting_Provision_Default_Accounts.sql',
  '202612021100_Branches_Editable_Details.sql',
  '202612021200_Workers_Directory.sql',
  '202612021300_Workers_Account_Controls.sql',
  '202612021400_Workers_Document_Metadata.sql',
  '202612021500_Workers_Job_Title.sql',
  '202612021600_Settings_Digit_Preference.sql',
  '202612021700_Notifications_Inbox.sql',
  '202612021800_Settings_Worker_Discounts.sql',
  '202612022000_Accounting_Period_Locks.sql',
  '202612022100_Data_Exchange_Metadata.sql',
];
const allFiles = [...ORIGINAL_MIGRATION_FILES, ...upstreamFiles, ...forwardFiles];

async function withMigrationClient(suffix: string, action: (client: Client) => Promise<void>): Promise<void> {
  const connect = await createDisposableScenario(suffix);
  const client = await connect('migration');
  try {
    await action(client);
  } finally {
    await client.end();
  }
}

async function filenameOnlyHistory(client: Client, files: readonly string[]): Promise<void> {
  await client.query('CREATE SCHEMA app');
  await client.query(`CREATE TABLE app.schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  for (const file of files) {
    await client.query('BEGIN');
    try {
      await client.query(readFileSync(join(migrationsDir, file), 'utf8'));
      await client.query('INSERT INTO app.schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  await client.query('REVOKE ALL ON app.schema_migrations FROM app_rw, platform_rw');
}

async function history(client: Client) {
  return (await client.query<{ name: string; checksum: string; appliedAt: string }>(`
    SELECT name, checksum, applied_at::text AS "appliedAt" FROM app.schema_migrations ORDER BY name COLLATE "C"`)).rows;
}

async function filenameRows(client: Client) {
  return (await client.query<{ name: string; appliedAt: string }>(`
    SELECT name, applied_at::text AS "appliedAt" FROM app.schema_migrations ORDER BY name COLLATE "C"`)).rows;
}

describe('reviewed upstream migration baseline on disposable PostgreSQL', () => {
  it('installs the historical and forward security files before any synthetic seed', async () => {
    await withMigrationClient('upstream_fresh', async (migration) => {
      const applied: string[] = [];
      await runMigrations(migration, { connectionMode: 'direct', onApplied: (name) => { applied.push(name); } });
      expect(applied).toEqual(allFiles);

      const originalChecksums = JSON.parse(readFileSync(join(migrationsDir, 'Legacy_Checksums.json'), 'utf8')) as Record<string, string>;
      const upstream = JSON.parse(readFileSync(join(migrationsDir, 'Upstream_Checksums.json'), 'utf8')) as {
        sourceCommit: string; files: Record<string, string>;
      };
      expect(upstream.sourceCommit).toBe('c08c44f8583d100c57bb83bbb4400769a4d6a0d7');
      const expected: Record<string, string> = { ...originalChecksums, ...upstream.files };
      for (const file of forwardFiles) {
        const sql = readFileSync(join(migrationsDir, file), 'utf8').replace(/\r\n/g, '\n');
        expected[file] = createHash('sha256').update(sql).digest('hex');
      }
      const installed = await history(migration);
      expect(installed.map(({ name, checksum }) => ({ name, checksum }))).toEqual(
        allFiles.map((name) => ({ name, checksum: expected[name] })),
      );
      const { rows: [access] } = await migration.query(`
        SELECT has_table_privilege('app_rw', 'app.tenant_usage', 'SELECT,INSERT,UPDATE,DELETE') AS app_usage_access,
               has_column_privilege('app_rw', 'app.tenants', 'station_code', 'SELECT') AS app_station_lookup,
               has_column_privilege('app_rw', 'app.tenants', 'kms_key_ref', 'SELECT') AS app_key_access,
               has_table_privilege('platform_rw', 'app.platform_users', 'SELECT') AS platform_user_access,
               has_table_privilege('platform_rw', 'app.schema_migrations', 'SELECT') AS platform_ledger_access,
               has_any_column_privilege('usage_rw', 'app.schema_migrations', 'SELECT,INSERT,UPDATE') AS usage_ledger_access,
               has_any_column_privilege('app_metrics_reader', 'app.schema_migrations', 'SELECT,INSERT,UPDATE') AS metrics_ledger_access,
               to_regclass('app.user_recovery_codes') IS NOT NULL AS identity_installed`);
      expect(access).toEqual({
        app_usage_access: false, app_station_lookup: true, app_key_access: false,
        platform_user_access: true, platform_ledger_access: false, usage_ledger_access: false,
        metrics_ledger_access: false, identity_installed: true,
      });
      const { rows: permissions } = await migration.query<{ code: string; description: string }>(
        'SELECT code, description FROM app.permissions',
      );
      expect(permissions).toHaveLength(PERMISSIONS.length);
      expect(permissions).toEqual(expect.arrayContaining(PERMISSIONS.map(([code, description]) => ({ code, description }))));
      const { rows: [tenants] } = await migration.query<{ count: number }>('SELECT count(*)::int AS count FROM app.tenants');
      expect(tenants.count).toBe(0);

      applied.length = 0;
      await runMigrations(migration, { connectionMode: 'direct', onApplied: (name) => { applied.push(name); } });
      expect(applied).toEqual([]);
      expect(await history(migration)).toEqual(installed);
    });
  });

  it('upgrades the original filename-only ledger before applying upstream and forward changes', async () => {
    await withMigrationClient('upstream_original', async (migration) => {
      await filenameOnlyHistory(migration, ORIGINAL_MIGRATION_FILES);
      const original = await filenameRows(migration);
      const applied: string[] = [];
      await runMigrations(migration, { connectionMode: 'direct', onApplied: (name) => { applied.push(name); } });
      expect(applied).toEqual([...upstreamFiles, ...forwardFiles]);

      const installed = await history(migration);
      expect(installed.map((row) => row.name)).toEqual(allFiles);
      expect(installed.every((row) => /^[a-f0-9]{64}$/.test(row.checksum))).toBe(true);
      expect(installed.slice(0, original.length).map(({ name, appliedAt }) => ({ name, appliedAt }))).toEqual(original);
    });
  });

  it.each([1, upstreamFiles.length])('refuses a filename-only ledger containing %i upstream files', async (count) => {
    await withMigrationClient(`upstream_unattested_${count}`, async (migration) => {
      await filenameOnlyHistory(migration, allFiles.slice(0, ORIGINAL_MIGRATION_FILES.length + count));
      const before = await filenameRows(migration);
      const applied: string[] = [];
      await expect(runMigrations(migration, { connectionMode: 'direct', onApplied: (name) => { applied.push(name); } }))
        .rejects.toThrow(/Applied upstream migration 0004_Security_Hardening\.sql has no checksum\. Independent ledger attestation is required/);
      expect(applied).toEqual([]);
      expect(await filenameRows(migration)).toEqual(before);
      const { rows: [ledger] } = await migration.query(`
        SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
          WHERE attrelid = 'app.schema_migrations'::regclass AND attname = 'checksum' AND NOT attisdropped) AS checksum_added`);
      expect(ledger.checksum_added).toBe(false);
    });
  });

  it('rejects modified bytes in the pinned 0004 file before initializing a ledger', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'phase1a-upstream-'));
    try {
      for (const file of allFiles) copyFileSync(join(migrationsDir, file), join(directory, file));
      const file = join(directory, upstreamFiles[0]);
      writeFileSync(file, `${readFileSync(file, 'utf8')}\n-- Different source bytes\n`);
      await withMigrationClient('upstream_source_drift', async (migration) => {
        await expect(runMigrations(migration, { connectionMode: 'direct', migrationsDir: directory }))
          .rejects.toThrow(/Upstream migration checksum mismatch for 0004_Security_Hardening\.sql/);
        const { rows: [state] } = await migration.query("SELECT to_regnamespace('app') AS schema");
        expect(state.schema).toBeNull();
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects changes to the already applied tenant audit file without changing the ledger', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'phase1a-tenant-audit-drift-'));
    try {
      for (const file of allFiles) copyFileSync(join(migrationsDir, file), join(directory, file));
      await withMigrationClient('tenant_audit_source_drift', async (migration) => {
        await runMigrations(migration, { connectionMode: 'direct' });
        const original = await history(migration);
        const modified = join(directory, tenantAuditFile);
        writeFileSync(modified, `${readFileSync(modified, 'utf8')}\n-- Source drift after application\n`);
        await expect(runMigrations(migration, { connectionMode: 'direct', migrationsDir: directory })).rejects.toThrow(
          `Applied migration checksum mismatch for ${tenantAuditFile}`,
        );
        expect(await history(migration)).toEqual(original);
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
