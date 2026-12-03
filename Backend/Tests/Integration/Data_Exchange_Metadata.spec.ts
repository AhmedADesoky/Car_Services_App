import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { inspectDatabaseAccess } from '../../Database/Scripts/Db_Acl';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { verifyRuntimeAcl } from '../../Database/Scripts/Verify_Runtime_Acl';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

const tables = ['import_jobs', 'import_rows', 'export_jobs'] as const;
const station = { tenant: randomUUID(), user: randomUUID() };
const foreign = { tenant: randomUUID(), user: randomUUID() };
const primaryJob = randomUUID();
const foreignJob = randomUUID();
const primaryExport = randomUUID();

async function seedStation(client: Client, owner: typeof station, code: string, importJob: string, exportJob: string) {
  await client.query(
    `INSERT INTO app.tenants (id, station_code, legal_name, display_name, plan_id)
       SELECT $1, $2::text::extensions.citext, $2::text, $2::text, id FROM app.plans WHERE code = 'basic'`,
    [owner.tenant, code],
  );
  await client.query(
    `INSERT INTO app.users (id, tenant_id, username, display_name, password_hash)
       VALUES ($1, $2, 'exchange-fixture', 'Exchange fixture', 'unused')`,
    [owner.user, owner.tenant],
  );
  await client.query("INSERT INTO app.import_jobs (tenant_id, id, kind) VALUES ($1, $2, 'customers')", [
    owner.tenant,
    importJob,
  ]);
  await client.query("INSERT INTO app.import_rows (tenant_id, job_id, row_no, action) VALUES ($1, $2, 1, 'create')", [
    owner.tenant,
    importJob,
  ]);
  await client.query("INSERT INTO app.export_jobs (tenant_id, id, kind, requested_by) VALUES ($1, $2, 'reports', $3)", [
    owner.tenant,
    exportJob,
    owner.user,
  ]);
}

describe('private data exchange metadata on disposable PostgreSQL', () => {
  let admin: Client;
  let migration: Client;
  const runtimeLogins: Client[] = [];

  beforeAll(async () => {
    const connect = await createDisposableScenario('data_exchange');
    migration = await connect('migration');
    await runMigrations(migration, { connectionMode: 'direct' });
    admin = await connect('bootstrap');
    for (const role of ['app', 'platform', 'usage'] as const) runtimeLogins.push(await connect(role));
    await admin.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    await seedStation(admin, station, 'EXCHANGE1', primaryJob, primaryExport);
    await seedStation(admin, foreign, 'EXCHANGE2', foreignJob, randomUUID());
  });

  afterAll(async () => {
    await Promise.all([admin?.end(), migration?.end(), ...runtimeLogins.map((client) => client.end())]);
  });

  it('enforces tenant RLS even on the non-privileged migration owner', async () => {
    for (const table of tables) {
      expect((await migration.query(`SELECT tenant_id FROM app.${table}`)).rows).toHaveLength(0);
    }
    await migration.query('BEGIN');
    try {
      await migration.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [station.tenant]);
      for (const table of tables) {
        expect((await migration.query(`SELECT DISTINCT tenant_id FROM app.${table}`)).rows).toEqual([
          { tenant_id: station.tenant },
        ]);
      }
      await expect(
        migration.query("INSERT INTO app.import_jobs (tenant_id, kind) VALUES ($1, 'workers')", [foreign.tenant]),
      ).rejects.toHaveProperty('code', '42501');
    } finally {
      await migration.query('ROLLBACK');
    }
  });

  it('grants no table, column or trigger routine privilege to application or Data API roles', async () => {
    for (const client of runtimeLogins) {
      for (const table of tables) {
        await expect(client.query(`SELECT 1 FROM app.${table} LIMIT 1`)).rejects.toHaveProperty('code', '42501');
      }
    }
    const roles = ['app_rw', 'platform_rw', 'usage_rw', 'app_metrics_reader', 'anon', 'authenticated'];
    const { rows } = await admin.query<{ has_privileges: boolean }>(
      `SELECT has_table_privilege(actor, 'app.' || relation, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
               OR has_any_column_privilege(actor, 'app.' || relation, 'SELECT,INSERT,UPDATE,REFERENCES')
               OR has_function_privilege(actor, 'app.guard_data_exchange_identity()', 'EXECUTE') AS has_privileges
         FROM unnest($1::text[]) actors(actor) CROSS JOIN unnest($2::text[]) relations(relation)`,
      [roles, tables],
    );
    expect(rows).toHaveLength(roles.length * tables.length);
    expect(rows.every(({ has_privileges }) => !has_privileges)).toBe(true);
  });

  it('stores only the approved safe job and row metadata columns', async () => {
    const { rows } = await admin.query<{ table_name: string; columns: string[] }>(
      `SELECT table_name, array_agg(column_name::text ORDER BY ordinal_position) AS columns
         FROM information_schema.columns WHERE table_schema = 'app' AND table_name = ANY($1::text[])
        GROUP BY table_name ORDER BY table_name`,
      [tables],
    );
    expect(rows).toEqual([
      { table_name: 'export_jobs', columns: ['tenant_id', 'id', 'kind', 'created_at', 'expires_at', 'requested_by'] },
      {
        table_name: 'import_jobs',
        columns: [
          'tenant_id',
          'id',
          'kind',
          'status',
          'created_at',
          'new_rows',
          'updated_rows',
          'error_rows',
          'confirmed_by',
        ],
      },
      { table_name: 'import_rows', columns: ['tenant_id', 'job_id', 'row_no', 'action'] },
    ]);
  });

  it('allows published import kinds and validates preview counts, status and confirmation actor', async () => {
    const add = (kind: string) =>
      admin.query<{ status: string }>(
        'INSERT INTO app.import_jobs (tenant_id, kind) VALUES ($1, $2) RETURNING status',
        [station.tenant, kind],
      );
    for (const kind of ['customers', 'vehicles', 'services', 'workers', 'opening_history']) {
      expect((await add(kind)).rows).toEqual([{ status: 'uploaded' }]);
    }
    await expect(add('orders')).rejects.toHaveProperty('code', '23514');
    const update = (fields: string, other: string[] = []) =>
      admin.query(`UPDATE app.import_jobs SET ${fields} WHERE tenant_id = $1 AND id = $2`, [
        station.tenant,
        primaryJob,
        ...other,
      ]);
    await expect(update("status = 'unknown'")).rejects.toHaveProperty('code', '23514');
    await expect(update("status = 'confirmed'")).rejects.toHaveProperty('code', '23514');
    await expect(update("status = 'undone', confirmed_by = $3", [foreign.user])).rejects.toHaveProperty(
      'code',
      '23503',
    );
    await expect(update('new_rows = 5')).rejects.toHaveProperty('code', '23514');
    await expect(update('new_rows = 9999, updated_rows = 2, error_rows = 0')).rejects.toHaveProperty('code', '23514');
    await expect(update('new_rows = 0, updated_rows = 0, error_rows = 10001')).rejects.toHaveProperty('code', '23514');
    await expect(
      update("status = 'validated', new_rows = 7000, updated_rows = 3000, error_rows = 0"),
    ).resolves.toHaveProperty('rowCount', 1);
    await expect(update("status = 'confirmed', confirmed_by = $3", [station.user])).resolves.toHaveProperty(
      'rowCount',
      1,
    );
  });

  it('validates row action and ordinal and keeps rows within the same tenant as their job', async () => {
    const insert = (job: string, row: number, action: string) =>
      admin.query('INSERT INTO app.import_rows (tenant_id, job_id, row_no, action) VALUES ($1, $2, $3, $4)', [
        station.tenant,
        job,
        row,
        action,
      ]);
    await expect(insert(primaryJob, 2, 'update')).resolves.toHaveProperty('rowCount', 1);
    await expect(insert(primaryJob, 10000, 'skip')).resolves.toHaveProperty('rowCount', 1);
    await expect(insert(primaryJob, 1, 'skip')).rejects.toHaveProperty('code', '23505');
    await expect(insert(primaryJob, 0, 'skip')).rejects.toHaveProperty('code', '23514');
    await expect(insert(primaryJob, 10001, 'skip')).rejects.toHaveProperty('code', '23514');
    await expect(insert(primaryJob, 3, 'delete')).rejects.toHaveProperty('code', '23514');
    await expect(insert(foreignJob, 3, 'create')).rejects.toHaveProperty('code', '23503');
  });

  it('allows published ordinary export kinds, same-tenant requesters and finite expiry metadata', async () => {
    const add = (kind: string, requester = station.user, expiry?: string) =>
      admin.query<{ expires_at: Date | null }>(
        'INSERT INTO app.export_jobs (tenant_id, kind, requested_by, expires_at) VALUES ($1, $2, $3, $4) RETURNING expires_at',
        [station.tenant, kind, requester, expiry ?? null],
      );
    for (const kind of ['orders', 'customers', 'vehicles', 'payments', 'attendance', 'reports']) {
      expect((await add(kind)).rows).toEqual([{ expires_at: null }]);
    }
    await expect(add('services')).rejects.toHaveProperty('code', '23514');
    await expect(add('orders', foreign.user)).rejects.toHaveProperty('code', '23503');
    await expect(add('orders', station.user, 'infinity')).rejects.toHaveProperty('code', '23514');
    await expect(add('orders', station.user, '2000-01-01T00:00:00Z')).rejects.toHaveProperty('code', '23514');
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await expect(add('orders', station.user, future)).resolves.toHaveProperty('rowCount', 1);
  });

  it('prevents reassignment of a job, row or export requester even by a privileged writer', async () => {
    const failure = { code: '23514', message: 'Data exchange identity is immutable' };
    for (const change of [
      'UPDATE app.import_jobs SET tenant_id = $1 WHERE id = $2',
      'UPDATE app.import_jobs SET id = $1 WHERE id = $2',
    ]) {
      await expect(admin.query(change, [foreign.tenant, primaryJob])).rejects.toMatchObject(failure);
    }
    await expect(
      admin.query("UPDATE app.import_jobs SET kind = 'services' WHERE id = $1", [primaryJob]),
    ).rejects.toMatchObject(failure);
    await expect(
      admin.query('UPDATE app.import_rows SET job_id = $1 WHERE job_id = $2 AND row_no = 1', [foreignJob, primaryJob]),
    ).rejects.toMatchObject(failure);
    await expect(
      admin.query('UPDATE app.import_rows SET row_no = 3 WHERE job_id = $1 AND row_no = 1', [primaryJob]),
    ).rejects.toMatchObject(failure);
    await expect(
      admin.query('UPDATE app.export_jobs SET requested_by = $1 WHERE id = $2', [foreign.user, primaryExport]),
    ).rejects.toMatchObject(failure);
  });

  it('fails strict inspection if the import row guard is disabled', async () => {
    await migration.query('BEGIN');
    try {
      await migration.query('ALTER TABLE app.import_rows DISABLE TRIGGER import_rows_identity_guard');
      const report = await inspectDatabaseAccess(migration);
      await expect(verifyRuntimeAcl(migration, report)).resolves.toContain(
        'Data exchange integrity trigger missing or changed: app.import_rows.import_rows_identity_guard',
      );
    } finally {
      await migration.query('ROLLBACK');
    }
  });
});
