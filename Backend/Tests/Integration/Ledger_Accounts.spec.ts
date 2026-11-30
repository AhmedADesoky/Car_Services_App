import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

const migrationsDir = join(__dirname, '../../Database/Migrations');
const ledgerMigration = '202611301200_Accounting_Ledger_Accounts.sql';
const defaultAccounts = [
  { code: '1000', name: 'Cash', type: 'asset' },
  { code: '1010', name: 'Card clearing', type: 'asset' },
  { code: '2100', name: 'Tax payable', type: 'liability' },
  { code: '4000', name: 'Service revenue', type: 'revenue' },
  { code: '4900', name: 'Discounts', type: 'revenue' },
];

describe('ledger account foundation on disposable PostgreSQL', () => {
  const clients: Client[] = [];
  const applied: string[] = [];
  let directory: string;
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;
  let bootstrap: Client;
  let migration: Client;
  let station: string;
  let foreignStation: string;
  let deletedStation: string;
  let foreignUser: string;

  async function open(role: Parameters<typeof connect>[0]): Promise<Client> {
    const client = await connect(role);
    clients.push(client);
    return client;
  }

  function migrate() {
    return runMigrations(migration, {
      connectionMode: 'direct',
      migrationsDir: directory,
      onApplied: (name) => {
        applied.push(name);
      },
    });
  }

  function readAccounts(db: Client, tenant: string) {
    return db.query('SELECT code, name, type FROM app.ledger_accounts WHERE tenant_id = $1 ORDER BY code', [tenant]);
  }

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'phase1a-ledger-accounts-'));
    for (const file of readdirSync(migrationsDir).filter((name) => name.endsWith('.sql') && name < ledgerMigration)) {
      copyFileSync(join(migrationsDir, file), join(directory, file));
    }
    connect = await createDisposableScenario('ledger_accounts');
    bootstrap = await open('bootstrap');
    migration = await open('migration');
    await migrate();

    await bootstrap.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    const { rows: tenants } = await bootstrap.query<{ id: string; station_code: string }>(`
      INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status)
      SELECT fixture.code::extensions.citext, fixture.code, fixture.code, p.id, fixture.status::app.tenant_status
      FROM app.plans AS p
      CROSS JOIN (VALUES ('lga-active', 'active'), ('lga-suspend', 'suspended'), ('lga-deleted', 'deleted'))
        AS fixture(code, status)
      WHERE p.code = 'basic'
      RETURNING id, station_code`);
    const tenantsByCode = new Map(tenants.map(({ station_code, id }) => [station_code, id]));
    station = tenantsByCode.get('lga-active')!;
    foreignStation = tenantsByCode.get('lga-suspend')!;
    deletedStation = tenantsByCode.get('lga-deleted')!;
    expect([station, foreignStation, deletedStation]).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]);
    const {
      rows: [user],
    } = await bootstrap.query<{ id: string }>(
      `
      INSERT INTO app.users (tenant_id, username, display_name, password_hash)
      VALUES ($1, 'owner', 'Fixture owner', 'unused') RETURNING id`,
      [foreignStation],
    );
    foreignUser = user.id;

    copyFileSync(join(migrationsDir, ledgerMigration), join(directory, ledgerMigration));
    applied.length = 0;
    await migrate();
  });

  afterAll(async () => {
    try {
      await Promise.all(clients.map((client) => client.end()));
    } finally {
      if (directory) rmSync(directory, { recursive: true, force: true });
    }
  });

  it('backfills exact accounts for existing live tenants once through the migration runner', async () => {
    expect(applied).toEqual([ledgerMigration]);
    expect((await readAccounts(bootstrap, station)).rows).toEqual(defaultAccounts);
    expect((await readAccounts(bootstrap, foreignStation)).rows).toEqual(defaultAccounts);
    expect((await readAccounts(bootstrap, deletedStation)).rows).toEqual([]);
    const {
      rows: [record],
    } = await bootstrap.query(`
      SELECT count(*)::int AS total, bool_and(substr(id::text, 15, 1) = '7' AND created_by IS NULL
        AND version = 1 AND created_at = updated_at) AS defaults
      FROM app.ledger_accounts`);
    expect(record).toEqual({ total: 10, defaults: true });

    applied.length = 0;
    await migrate();
    expect(applied).toEqual([]);
    expect((await readAccounts(bootstrap, station)).rows).toEqual(defaultAccounts);
  });

  it('enforces unique codes within each tenant, valid types and same-tenant creators', async () => {
    const insert = (tenant: string, code: string, type: string, createdBy: string | null) =>
      bootstrap.query(
        `
        INSERT INTO app.ledger_accounts (tenant_id, code, name, type, created_by)
        VALUES ($1, $2, 'Fixture expense', $3, $4)`,
        [tenant, code, type, createdBy],
      );
    await expect(insert(station, '1000', 'asset', null)).rejects.toMatchObject({ code: '23505' });
    await expect(insert(station, '6000', 'invalid', null)).rejects.toMatchObject({ code: '23514' });
    await expect(insert(station, '6000', 'expense', foreignUser)).rejects.toMatchObject({ code: '23503' });
    expect((await readAccounts(bootstrap, station)).rows).toEqual(defaultAccounts);
  });

  it('forces tenant isolation for the migration owner with and without tenant context', async () => {
    const {
      rows: [state],
    } = await migration.query(`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS forced, pg_get_userbyid(relowner) = current_user AS is_owner
      FROM pg_catalog.pg_class WHERE oid = 'app.ledger_accounts'::regclass`);
    expect(state).toEqual({ rls: true, forced: true, is_owner: true });
    expect((await migration.query('SELECT id FROM app.ledger_accounts')).rows).toEqual([]);

    await migration.query('BEGIN');
    try {
      await migration.query("SELECT set_config('app.tenant_id', $1, true)", [station]);
      expect((await readAccounts(migration, station)).rows).toEqual(defaultAccounts);
      expect((await readAccounts(migration, foreignStation)).rows).toEqual([]);
      await expect(
        migration.query(
          `
        INSERT INTO app.ledger_accounts (tenant_id, code, name, type)
        VALUES ($1, '6000', 'Fixture expense', 'expense')`,
          [foreignStation],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await migration.query('ROLLBACK');
    }
    expect((await readAccounts(bootstrap, foreignStation)).rows).toEqual(defaultAccounts);
  });

  it.each(['app', 'platform', 'usage'] as const)('denies all access on the real %s login', async (role) => {
    const runtime = await open(role);
    await expect(runtime.query('SELECT id FROM app.ledger_accounts')).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        `
      INSERT INTO app.ledger_accounts (tenant_id, code, name, type)
      VALUES ($1, '6000', 'Fixture expense', 'expense')`,
        [station],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('UPDATE app.ledger_accounts SET name = NULL')).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('DELETE FROM app.ledger_accounts')).rejects.toMatchObject({ code: '42501' });
    expect((await readAccounts(bootstrap, station)).rows).toEqual(defaultAccounts);
  });

  it('has no effective runtime table or column grants and no public ACL entries', async () => {
    const { rows } = await bootstrap.query(`
      SELECT rolname::text AS runtime,
        has_table_privilege(oid, 'app.ledger_accounts', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS table,
        has_any_column_privilege(oid, 'app.ledger_accounts', 'SELECT,INSERT,UPDATE,REFERENCES') AS column
      FROM pg_catalog.pg_roles
      WHERE rolname IN ('app_rw', 'platform_rw', 'usage_rw', 'anon', 'authenticated', 'app_metrics_reader')
      ORDER BY runtime`);
    expect(rows).toEqual(
      ['anon', 'app_metrics_reader', 'app_rw', 'authenticated', 'platform_rw', 'usage_rw'].map((runtime) => ({
        runtime,
        table: false,
        column: false,
      })),
    );

    const {
      rows: [state],
    } = await bootstrap.query(`
      SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class AS relation
        CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(relation.relacl, acldefault('r', relation.relowner))) AS acl
        WHERE relation.oid = 'app.ledger_accounts'::regclass AND acl.grantee = 0
      ) AS public_grants`);
    expect(state.public_grants).toBe(false);
  });
});
