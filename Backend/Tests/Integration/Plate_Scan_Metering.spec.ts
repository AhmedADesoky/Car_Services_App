import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { loadConfig } from '../../src/Common/Config/App_Config';
import { setCurrentTenant, tenantStore } from '../../src/Common/Tenant_Context/Tenant_Store';
import { Plan_Limits } from '../../src/Modules/Plans/Plan_Limits';

const scenario = 'plate_metering';

function inTenant<T>(tenantId: string, work: () => Promise<T>, restricted = false): Promise<T> {
  return tenantStore.run({}, () => {
    setCurrentTenant({ tenantId, userId: randomUUID(), deviceId: randomUUID(), sessionFamilyId: randomUUID(),
      roles: [], permissions: [], permissionGrants: [], permVersion: 1, restricted });
    return work();
  });
}

describe('Plate scan quota on disposable PostgreSQL', () => {
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;
  let meter: Plan_Limits | undefined;
  let stationUrl: string;
  const tenants = new Map<string, string>();

  const consume = (code: string, operationId: string) => inTenant(tenants.get(code)!, () => meter!.consumePlateScan(operationId));

  beforeAll(async () => {
    connect = await createDisposableScenario(scenario);
    const migrator = await connect('migration');
    try {
      await runMigrations(migrator, { connectionMode: 'direct' });
    } finally {
      await migrator.end();
    }

    const fixture = disposableFixture();
    const usageUrl = new URL(fixture.usageUrl);
    const appUrl = new URL(fixture.databaseUrl);
    usageUrl.pathname = appUrl.pathname = `/${fixture.database}_${scenario}`;
    stationUrl = appUrl.href;
    meter = new Plan_Limits({ ...loadConfig(), METERING_DATABASE_URL: usageUrl.href });

    const admin = await connect('bootstrap');
    try {
      const { rows } = await admin.query<{ id: string; station_code: string }>(`
        WITH plans AS (
          INSERT INTO app.plans (code, name, limits)
          VALUES ('basic', 'Basic', '{"plate_scans_month":4}'),
                 ('pro', 'Pro', '{"plate_scans_month":"2"}'),
                 ('enterprise', 'Enterprise', '{"plate_scans_month":2}')
          RETURNING id, code
        )
        INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status)
        SELECT data.station_code, data.station_code, data.station_code, plans.id, data.status::app.tenant_status
        FROM plans JOIN (VALUES ('RACE1', 'basic', 'active'), ('RACE2', 'basic', 'trial'), ('LIMIT1', 'enterprise', 'active'),
             ('BLOCK1', 'basic', 'suspended'), ('CONFIG1', 'pro', 'active'), ('MONTH1', 'basic', 'active'))
             AS data(station_code, plan, status) ON plans.code = data.plan
        RETURNING id, station_code`);
      rows.forEach(({ id, station_code }) => tenants.set(station_code, id));
    } finally {
      await admin.end();
    }
  });

  afterAll(async () => { await meter?.onModuleDestroy(); });

  it('charges one receipt for concurrent retries and isolates the same operation ID in another tenant', async () => {
    const operation = randomUUID();
    const [first, replay] = await Promise.all([consume('RACE1', operation), consume('RACE1', operation)]);
    expect(first).toEqual({ period: expect.stringMatching(/^\d{4}-\d{2}-01$/), plateScans: 1 });
    expect(replay).toEqual(first);
    expect(await consume('RACE2', operation)).toEqual(first);

    const admin = await connect('bootstrap');
    const usage = await connect('usage');
    try {
      const { rows } = await admin.query<{ tenant_id: string; plate_scans: number; current_usage: number }>(`
        SELECT r.tenant_id, r.plate_scans, u.plate_scans AS current_usage
        FROM app.plate_scan_consumptions r JOIN app.tenant_usage u USING (tenant_id, period)
        WHERE r.operation_id = $1`, [operation]);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining(['RACE1', 'RACE2'].map((code) => ({
        tenant_id: tenants.get(code), plate_scans: 1, current_usage: 1,
      }))));

      await expect(usage.query('SELECT tenant_id FROM app.plate_scan_consumptions')).resolves.toMatchObject({ rowCount: 0 });
      await usage.query('BEGIN');
      await usage.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenants.get('RACE1')]);
      await expect(usage.query('SELECT tenant_id FROM app.plate_scan_consumptions WHERE operation_id = $1', [operation]))
        .resolves.toMatchObject({ rows: [{ tenant_id: tenants.get('RACE1') }] });
      await usage.query('ROLLBACK');
      await expect(usage.query('UPDATE app.plate_scan_consumptions SET plate_scans = 2 WHERE false'))
        .rejects.toHaveProperty('code', '42501');
    } finally {
      await Promise.all([admin.end(), usage.end()]);
    }
  });

  it('lets only one concurrent charge reach the configured limit and honours committed receipts after a reduction', async () => {
    expect(await consume('LIMIT1', randomUUID())).toMatchObject({ plateScans: 1 });
    const operations = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled(operations.map((operation) => consume('LIMIT1', operation)));
    const succeeded = results.findIndex((result) => result.status === 'fulfilled');
    expect(results).toContainEqual({ status: 'fulfilled', value: { period: expect.any(String), plateScans: 2 } });
    expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 402, code: 'PLAN_LIMIT_REACHED' }) });

    const admin = await connect('bootstrap');
    try {
      await admin.query(`UPDATE app.plans SET limits = '{"plate_scans_month":1}' WHERE code = 'enterprise'`);
      const { rows: [receipt] } = await admin.query<{ operation_id: string }>(`
        SELECT operation_id FROM app.plate_scan_consumptions WHERE operation_id = ANY($1::uuid[])`, [operations]);
      expect(receipt?.operation_id).toBe(operations[succeeded]);
      const result = results[succeeded] as PromiseFulfilledResult<{ period: string; plateScans: number }>;
      expect(await consume('LIMIT1', operations[succeeded])).toEqual(result.value);
      await expect(consume('LIMIT1', randomUUID())).rejects.toMatchObject({ status: 402, code: 'PLAN_LIMIT_REACHED' });
    } finally {
      await admin.end();
    }
  });

  it('returns the original receipt across months without incrementing the current period', async () => {
    const operation = randomUUID();
    const admin = await connect('bootstrap');
    try {
      const { rows: [previous] } = await admin.query<{ period: string }>(`
        INSERT INTO app.plate_scan_consumptions (tenant_id, operation_id, period, plate_scans)
        VALUES ($1, $2, (date_trunc('month', current_timestamp AT TIME ZONE 'UTC') - interval '1 month')::date, 4)
        RETURNING to_char(period, 'YYYY-MM-DD') AS period`, [tenants.get('MONTH1'), operation]);
      expect(await consume('MONTH1', operation)).toEqual({ period: previous.period, plateScans: 4 });
      await expect(admin.query('SELECT 1 FROM app.tenant_usage WHERE tenant_id = $1', [tenants.get('MONTH1')]))
        .resolves.toMatchObject({ rowCount: 0 });
    } finally {
      await admin.end();
    }
  });

  it('fails closed for invalid plan data, inactive or restricted tenants and an incorrect metering login', async () => {
    const operations = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await expect(consume('CONFIG1', operations[0])).rejects.toMatchObject({ status: 503, code: 'PLAN_LIMIT_UNAVAILABLE' });
    await expect(consume('BLOCK1', operations[1])).rejects.toMatchObject({ status: 403, code: 'TENANT_INACTIVE' });
    await expect(inTenant(tenants.get('RACE1')!, () => meter!.consumePlateScan(operations[2]), true))
      .rejects.toMatchObject({ status: 403, code: 'SCOPE_NOT_ALLOWED' });
    const wrongRole = new Plan_Limits({ ...loadConfig(), METERING_DATABASE_URL: stationUrl });
    try {
      await expect(inTenant(tenants.get('RACE1')!, () => wrongRole.consumePlateScan(operations[3])))
        .rejects.toMatchObject({ status: 503, code: 'METERING_UNAVAILABLE' });
    } finally {
      await wrongRole.onModuleDestroy();
    }

    const admin = await connect('bootstrap');
    try {
      await expect(admin.query('SELECT 1 FROM app.plate_scan_consumptions WHERE operation_id = ANY($1::uuid[])', [operations]))
        .resolves.toMatchObject({ rowCount: 0 });
      await admin.query(`UPDATE app.plans SET limits = '{}' WHERE code = 'pro'`);
      await expect(consume('CONFIG1', operations[0])).rejects.toMatchObject({ code: 'PLAN_LIMIT_UNAVAILABLE' });
      await admin.query(`UPDATE app.plans SET limits = '{"plate_scans_month":null}' WHERE code = 'pro'`);
      expect(await consume('CONFIG1', operations[0])).toMatchObject({ plateScans: 1 });
    } finally {
      await admin.end();
    }
  });
});
