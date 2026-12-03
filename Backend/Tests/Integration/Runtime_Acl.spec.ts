import { Client, Pool } from 'pg';
import { inspectDatabaseAccess } from '../../Database/Scripts/Db_Acl';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { verifyRuntimeAcl } from '../../Database/Scripts/Verify_Runtime_Acl';
import { createDisposableScenario, disposableFixture, fixtureTlsOptions } from '../../Database/Testing/Disposable_Db';
import { verifyRuntimeLogin } from '../../src/Common/Database/Db_Ssl';

describe('the current runtime ACL and Data API boundary', () => {
  let migration: Client;
  let admin: Client;
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;

  beforeAll(async () => {
    connect = await createDisposableScenario('runtime_acl');
    migration = await connect('migration');
    admin = await connect('bootstrap');
    await runMigrations(migration, { connectionMode: 'direct' });
  });

  afterAll(async () => { await Promise.all([migration?.end(), admin?.end()]); });

  async function findings(client: Client) {
    const report = await inspectDatabaseAccess(client);
    return verifyRuntimeAcl(client, report);
  }

  async function withDrift(sql: string, expected: string) {
    await admin.query('BEGIN');
    try {
      await admin.query(sql);
      expect(await findings(admin)).toContain(expected);
    } finally {
      await admin.query('ROLLBACK');
    }
  }

  it('matches the named runtime roles and expected grants on a fresh database', async () => {
    expect(await findings(migration)).toEqual([]);
    const station = await connect('app');
    const platform = await connect('platform');
    const usage = await connect('usage');
    try {
      await expect(station.query('SELECT tenant_id FROM app.tenant_usage')).rejects.toHaveProperty('code', '42501');
      await expect(platform.query('SELECT tenant_id FROM app.tenant_usage')).rejects.toHaveProperty('code', '42501');
      await expect(usage.query('SELECT hash FROM app.platform_audit_logs')).rejects.toHaveProperty('code', '42501');
      await expect(usage.query('SELECT tenant_id FROM app.tenant_usage')).resolves.toMatchObject({ rowCount: 0 });
    } finally {
      await Promise.all([station.end(), platform.end(), usage.end()]);
    }
  });

  it.each(['anon', 'authenticated'])('denies the PostgREST %s principal access to private app objects', async (role) => {
    await admin.query('BEGIN');
    try {
      await admin.query(`SET LOCAL ROLE ${admin.escapeIdentifier(role)}`);
      await expect(admin.query('SELECT id FROM app.tenants')).rejects.toHaveProperty('code', '42501');
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('permits only the Station append function without exposing the tenant audit table', async () => {
    const { rows } = await migration.query(`
      SELECT actor,
             has_any_column_privilege(actor, 'app.tenant_audit_logs', 'SELECT,INSERT,UPDATE') AS columns,
             has_table_privilege(actor, 'app.tenant_audit_logs', 'DELETE,TRUNCATE,REFERENCES,TRIGGER') AS table,
             has_function_privilege(actor, 'app.append_tenant_access_audit(uuid,text,uuid)', 'EXECUTE') AS append
      FROM unnest(ARRAY['app_rw', 'platform_rw', 'usage_rw', 'app_metrics_reader', 'anon', 'authenticated']) AS roles(actor)
    `);

    expect(rows).toEqual(
      ['app_rw', 'platform_rw', 'usage_rw', 'app_metrics_reader', 'anon', 'authenticated'].map((actor) => ({
        actor,
        columns: false,
        table: false,
        append: actor === 'app_rw',
      })),
    );
  });

  it('detects widened tenant audit table access and a missing append grant', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query('GRANT SELECT, INSERT ON app.tenant_audit_logs TO app_rw');
      const problems = await findings(admin);
      expect(problems).toEqual(
        expect.arrayContaining([
          'Unexpected direct privilege: app_rw SELECT on relation app.tenant_audit_logs',
          'Unexpected direct privilege: app_rw INSERT on relation app.tenant_audit_logs',
          'Unexpected effective privilege: app_rw SELECT on relation app.tenant_audit_logs',
          'Unexpected effective privilege: app_rw INSERT on relation app.tenant_audit_logs',
        ]),
      );
    } finally {
      await admin.query('ROLLBACK');
    }
    await withDrift(
      'REVOKE EXECUTE ON FUNCTION app.append_tenant_access_audit(uuid, text, uuid) FROM app_rw',
      'Required direct privilege missing: app_rw EXECUTE on routine app.append_tenant_access_audit(actor uuid, event_action text, target uuid)',
    );
  });

  it('detects weakening tenant audit RLS, the append routine, and mutation guards', async () => {
    await withDrift(
      'ALTER TABLE app.tenant_audit_logs NO FORCE ROW LEVEL SECURITY',
      'Invalid tenant RLS: app.tenant_audit_logs',
    );
    await withDrift(
      'ALTER FUNCTION app.append_tenant_access_audit(uuid,text,uuid) RESET row_security',
      'Routine definition or owner changed: app.append_tenant_access_audit(actor uuid, event_action text, target uuid)',
    );
    await withDrift(
      'ALTER TABLE app.tenant_audit_logs DISABLE TRIGGER tenant_audit_reject_truncate',
      'Audit integrity trigger missing or changed: app.tenant_audit_logs.tenant_audit_reject_truncate',
    );
    await withDrift(
      `CREATE OR REPLACE TRIGGER tenant_audit_reject_update BEFORE UPDATE OR DELETE ON app.tenant_audit_logs
       FOR EACH ROW WHEN (false) EXECUTE FUNCTION app.reject_tenant_audit_mutation()`,
      'Audit integrity trigger missing or changed: app.tenant_audit_logs.tenant_audit_reject_update',
    );
  });

  it('refuses a real connection authenticated with the wrong runtime login before any application query', async () => {
    const fixture = disposableFixture();
    const tls = fixtureTlsOptions(fixture.ca);
    const wrongPool = new Pool({
      connectionString: fixture.usageUrl, ssl: tls, onConnect: verifyRuntimeLogin('app_rw'), connectionTimeoutMillis: 1500,
    });
    const stationPool = new Pool({
      connectionString: fixture.databaseUrl, ssl: tls, onConnect: verifyRuntimeLogin('app_rw'), connectionTimeoutMillis: 1500,
    });
    try {
      await expect(wrongPool.query('SELECT 1')).rejects.toThrow('Unexpected database runtime identity');
      await expect(stationPool.query('SELECT current_user AS role')).resolves.toMatchObject({ rows: [{ role: 'app_rw' }] });
    } finally {
      await Promise.all([wrongPool.end(), stationPool.end()]);
    }
  });

  it('keeps future app tables, sequences and routines private by default', async () => {
    await migration.query('BEGIN');
    try {
      await migration.query(`
        CREATE TABLE app.runtime_default_fixture (id integer);
        CREATE SEQUENCE app.runtime_default_sequence;
        CREATE FUNCTION app.runtime_default_routine() RETURNS integer LANGUAGE sql AS 'SELECT 1'
      `);
      const { rows: [privileges] } = await migration.query(`
        SELECT bool_or(has_table_privilege(actor, 'app.runtime_default_fixture', 'SELECT,INSERT,UPDATE,DELETE')) AS tables,
               bool_or(has_sequence_privilege(actor, 'app.runtime_default_sequence', 'SELECT,UPDATE,USAGE')) AS sequences,
               bool_or(has_function_privilege(actor, 'app.runtime_default_routine()', 'EXECUTE')) AS routines
          FROM unnest(ARRAY['app_rw', 'platform_rw', 'usage_rw', 'anon', 'authenticated']) AS role(actor)`);
      expect(privileges).toEqual({ tables: false, sequences: false, routines: false });
    } finally {
      await migration.query('ROLLBACK');
    }
  });

  it('detects an added runtime grant and a missing required grant independently', async () => {
    await withDrift('GRANT SELECT (tenant_id) ON app.tenant_usage TO app_rw',
      'Unexpected direct privilege: app_rw SELECT on column app.tenant_usage.tenant_id');
    await withDrift('REVOKE SELECT (station_code) ON app.tenants FROM app_rw',
      'Required direct privilege missing: app_rw SELECT on column app.tenants.station_code');
  });

  it('detects a widened default privilege, weakened RLS, and a new role membership', async () => {
    await withDrift('ALTER DEFAULT PRIVILEGES FOR ROLE phase1a_migrator GRANT EXECUTE ON FUNCTIONS TO PUBLIC',
      'Unexpected global default: phase1a_migrator to PUBLIC EXECUTE on future routines');
    await withDrift('ALTER TABLE app.tenant_usage NO FORCE ROW LEVEL SECURITY', 'Invalid tenant RLS: app.tenant_usage');
    await withDrift('GRANT usage_rw TO app_rw', 'Unexpected role membership: app_rw can use usage_rw');
  });

  it('detects routine changes and a disabled audit trigger even with the same grants', async () => {
    await withDrift(`CREATE OR REPLACE FUNCTION app.current_tenant_id() RETURNS uuid
      LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS 'SELECT NULL::uuid'`,
    'Routine definition or owner changed: app.current_tenant_id()');
    await withDrift('ALTER TABLE app.platform_audit_head DISABLE TRIGGER platform_audit_validate_head',
      'Audit integrity trigger missing or changed: app.platform_audit_head.platform_audit_validate_head');
  });

  it('requires a validated, active tenant foreign key on private import rows', async () => {
    const replacement = `ALTER TABLE app.import_rows DROP CONSTRAINT import_rows_tenant_id_job_id_fkey,
      ADD FOREIGN KEY (tenant_id, job_id) REFERENCES app.import_jobs(tenant_id, id) NOT VALID`;
    const expected =
      'Private table foreign key missing or changed: app.import_rows (tenant_id,job_id) -> app.import_jobs';
    await withDrift(replacement, expected);

    // PostgreSQL keeps the constraint in the catalog when its internal enforcement triggers are disabled.
    await withDrift('ALTER TABLE app.import_rows DISABLE TRIGGER ALL', expected);
  });

  it('detects an altered export requester reference and missing journal month identity', async () => {
    await withDrift(
      `ALTER TABLE app.export_jobs DROP CONSTRAINT export_jobs_tenant_id_requested_by_fkey,
       ADD FOREIGN KEY (requested_by) REFERENCES app.users(id)`,
      'Private table foreign key missing or changed: app.export_jobs (tenant_id,requested_by) -> app.users',
    );
    await withDrift(
      'ALTER TABLE app.journal_periods DROP CONSTRAINT journal_periods_pkey',
      'Private table primary key missing or changed: app.journal_periods (tenant_id,month_start)',
    );
  });
});
