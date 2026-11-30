import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { loadConfig } from '../../src/Common/Config/App_Config';
import { Db_Client } from '../../src/Common/Database/Db_Client';
import { setCurrentTenant, tenantStore } from '../../src/Common/Tenant_Context/Tenant_Store';
import { Plan_Limits } from '../../src/Modules/Plans/Plan_Limits';

const scenario = 'plan_entitlements';
const applicationName = 'plan-entitlement-tests';
const planLimit = { status: 402, code: 'PLAN_LIMIT_REACHED' };

function inTenant<T>(tenantId: string, work: () => Promise<T>, restricted = false): Promise<T> {
  return tenantStore.run({}, () => {
    setCurrentTenant({
      tenantId,
      userId: randomUUID(),
      deviceId: randomUUID(),
      sessionFamilyId: randomUUID(),
      roles: [],
      permissions: [],
      permissionGrants: [],
      permVersion: 1,
      restricted,
    });
    return work();
  });
}

describe('Plan entitlements in disposable PostgreSQL', () => {
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;
  let db: Db_Client;
  let plans: Plan_Limits;
  const tenants = new Map<string, string>();

  beforeAll(async () => {
    connect = await createDisposableScenario(scenario);
    const migration = await connect('migration');
    try {
      await runMigrations(migration, { connectionMode: 'direct' });
      // Test-only writers model the future domain INSERTs in this isolated scenario.
      await migration.query(`GRANT INSERT (tenant_id, name) ON app.branches TO app_rw;
        GRANT INSERT (tenant_id, username, display_name, password_hash, status) ON app.users TO app_rw;`);
    } finally {
      await migration.end();
    }

    const fixture = disposableFixture();
    const appUrl = new URL(fixture.databaseUrl);
    appUrl.pathname = `/${fixture.database}_${scenario}`;
    appUrl.searchParams.set('application_name', applicationName);
    const config = { ...loadConfig(), DATABASE_URL: appUrl.href, METERING_DATABASE_URL: undefined };
    db = new Db_Client(config);
    plans = new Plan_Limits(config);

    const bootstrap = await connect('bootstrap');
    try {
      const { rows } = await bootstrap.query<{ id: string; station_code: string }>(`
        WITH plans AS (
          INSERT INTO app.plans (code, name, limits)
          VALUES ('basic', 'Basic', '{"workers":2,"branches":1,"custom_roles":false,"import":false}'),
                 ('pro', 'Pro', '{"workers":null,"branches":null,"custom_roles":true,"import":true}'),
                 ('enterprise', 'Enterprise', '{"workers":"2","branches":2147483648,"import":"true"}')
          RETURNING id, code
        )
        INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status)
        SELECT data.code, data.code, data.code, plans.id, data.status::app.tenant_status
          FROM plans JOIN (VALUES ('CAPPED', 'basic', 'active'), ('RACEUSER', 'basic', 'active'),
             ('RACEBR', 'basic', 'active'), ('OTHER', 'pro', 'trial'), ('BADPLAN', 'enterprise', 'active'),
             ('PAUSED', 'pro', 'suspended')) AS data(code, plan, status) ON plans.code = data.plan
        RETURNING id, station_code`);
      rows.forEach(({ id, station_code }) => tenants.set(station_code, id));
      await bootstrap.query(
        "INSERT INTO app.branches (tenant_id, name, is_active) VALUES ($1, 'Inactive branch', false), ($2, 'Other station', true)",
        [tenants.get('CAPPED'), tenants.get('OTHER')],
      );
    } finally {
      await bootstrap.end();
    }
  });

  afterAll(async () => {
    await Promise.all([db?.onModuleDestroy(), plans?.onModuleDestroy()]);
  });

  const tenant = (code: string) => tenants.get(code)!;
  const scoped = <T>(code: string, operation: (client: PoolClient) => Promise<T>, restricted = false) =>
    inTenant(tenant(code), () => db.inCurrentTenant(operation), restricted);
  const check = (code: string, feature: Parameters<Plan_Limits['assert']>[2]) =>
    scoped(code, (client) => plans.assert(client, tenant(code), feature));

  function insertWorker(client: PoolClient, tenantId: string, status = 'active') {
    return client.query(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status)
      VALUES ($1, $2, 'Synthetic test worker', 'fixture-only-placeholder', $3)`,
      [tenantId, randomUUID(), status],
    );
  }

  it('fails closed for disabled, missing and malformed features and accepts explicit entitlements', async () => {
    for (const feature of ['custom_roles', 'import'] as const) {
      await expect(check('CAPPED', feature)).rejects.toMatchObject(planLimit);
      await expect(check('OTHER', feature)).resolves.toBeUndefined();
    }
    for (const feature of ['workers', 'branches', 'custom_roles', 'import'] as const) {
      await expect(check('BADPLAN', feature)).rejects.toMatchObject({ status: 503, code: 'PLAN_LIMIT_UNAVAILABLE' });
    }
    await expect(check('OTHER', 'workers')).resolves.toBeUndefined();
    await expect(check('OTHER', 'branches')).resolves.toBeUndefined();
    await expect(check('PAUSED', 'import')).rejects.toMatchObject({ status: 403, code: 'TENANT_INACTIVE' });
  });

  it('rejects mismatched identity, missing tenant scope and stronger isolation before counting', async () => {
    await expect(scoped('CAPPED', (client) => plans.assert(client, tenant('OTHER'), 'import'))).rejects.toMatchObject({
      status: 403,
      code: 'SCOPE_NOT_ALLOWED',
    });
    await expect(
      scoped('OTHER', (client) => plans.assert(client, tenant('OTHER'), 'import'), true),
    ).rejects.toMatchObject({ status: 403, code: 'SCOPE_NOT_ALLOWED' });
    await expect(
      inTenant(tenant('CAPPED'), () =>
        db.withTenant(tenant('OTHER'), (client) => plans.assert(client, tenant('CAPPED'), 'workers')),
      ),
    ).rejects.toThrow('matching READ COMMITTED tenant transaction');

    const client = await connect('app');
    try {
      await expect(inTenant(tenant('CAPPED'), () => plans.assert(client, tenant('CAPPED'), 'workers'))).rejects.toThrow(
        'active tenant transaction',
      );
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant('CAPPED')]);
      await expect(inTenant(tenant('CAPPED'), () => plans.assert(client, tenant('CAPPED'), 'workers'))).rejects.toThrow(
        'matching READ COMMITTED tenant transaction',
      );
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });

  it('counts active and invited worker seats and only active branches, scoped to the correct tenant', async () => {
    const id = tenant('CAPPED');
    await scoped('OTHER', (client) => insertWorker(client, tenant('OTHER')));
    await scoped('CAPPED', async (client) => {
      for (const status of ['suspended', 'deactivated', 'anonymized', 'invited'])
        await insertWorker(client, id, status);
      await plans.assert(client, id, 'workers');
      await insertWorker(client, id);
      await client.query("SET LOCAL lock_timeout = '750ms'");
      await plans.assert(client, id, 'branches');
      const {
        rows: [timeout],
      } = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
      expect(timeout.lock_timeout).toBe('750ms');
      await client.query("INSERT INTO app.branches (tenant_id, name) VALUES ($1, 'Allowed branch')", [id]);
    });
    await expect(check('CAPPED', 'workers')).rejects.toMatchObject(planLimit);
    await expect(check('CAPPED', 'branches')).rejects.toMatchObject(planLimit);
  });

  async function waitForWaitingCheck() {
    const observer = await connect('bootstrap');
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const {
          rows: [waiting],
        } = await observer.query<{ blocked: boolean }>(
          `
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND datname = current_database()
            AND wait_event_type = 'Lock' AND wait_event = 'advisory') AS blocked`,
          [applicationName],
        );
        if (waiting.blocked) return;
        await delay(10);
      }
      throw new Error('Concurrent quota check did not reach the advisory lock');
    } finally {
      await observer.end();
    }
  }

  it('honors a shorter transaction timeout instead of waiting indefinitely for a quota check', async () => {
    await scoped('OTHER', async (holding) => {
      await plans.assert(holding, tenant('OTHER'), 'workers');
      await expect(
        scoped('OTHER', async (waiting) => {
          await waiting.query("SET LOCAL lock_timeout = '50ms'");
          await plans.assert(waiting, tenant('OTHER'), 'workers');
        }),
      ).rejects.toMatchObject({ status: 503, code: 'PLAN_LIMIT_UNAVAILABLE' });
    });
  });

  it.each([
    ['RACEUSER', 'workers'],
    ['RACEBR', 'branches'],
  ] as const)(
    'enforces the final %s seat against concurrent %s creates and rolls back failed writes',
    async (code, feature) => {
      const id = tenant(code);
      if (feature === 'workers') await scoped(code, (client) => insertWorker(client, id));
      const write = (client: PoolClient) =>
        feature === 'workers'
          ? insertWorker(client, id)
          : client.query("INSERT INTO app.branches (tenant_id, name) VALUES ($1, 'Concurrent branch')", [id]);

      // A failed create must leave the same seat available to the next transaction.
      await expect(
        scoped(code, async (client) => {
          await plans.assert(client, id, feature);
          await write(client);
          throw new Error('Synthetic create failure');
        }),
      ).rejects.toThrow('Synthetic create failure');

      let checked!: () => void;
      let release!: () => void;
      const checkedPromise = new Promise<void>((resolve) => {
        checked = resolve;
      });
      const allowCommit = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = scoped(code, async (client) => {
        await plans.assert(client, id, feature);
        checked();
        await allowCommit;
        await write(client);
      });
      let second: Promise<unknown> | undefined;
      try {
        await Promise.race([checkedPromise, first]);
        second = scoped(code, async (client) => {
          await plans.assert(client, id, feature);
          await write(client);
        });
        void second.catch(() => undefined);
        await waitForWaitingCheck();
        // A different tenant uses a different advisory lock while the first is still held.
        await expect(check('OTHER', feature)).resolves.toBeUndefined();
        release();
        await expect(first).resolves.toBeUndefined();
        await expect(second).rejects.toMatchObject(planLimit);
      } finally {
        release();
        await Promise.allSettled([first, second]);
      }
    },
  );
});
