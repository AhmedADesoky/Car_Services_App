import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

const makeStation = () => ({ tenant: randomUUID(), user: randomUUID(), branch: randomUUID(), worker: randomUUID() });
const station = makeStation();
const foreign = makeStation();
const secondWorker = randomUUID();

type Station = ReturnType<typeof makeStation>;

function insertProfile(
  client: Client,
  owner: Station,
  options: { id?: string; code?: string; user?: string | null; branch?: string; photo?: string; creator?: string } = {},
) {
  return client.query(
    `INSERT INTO app.worker_profiles (
      id, tenant_id, employee_code, user_id, primary_branch_id, photo_uri, created_by,
      full_name_ar, full_name_en, employment_type, status
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,'عامل تجريبي','Fixture worker','full_time','invited')`,
    [
      options.id ?? randomUUID(),
      owner.tenant,
      options.code ?? randomUUID(),
      options.user ?? null,
      options.branch ?? null,
      options.photo ?? null,
      options.creator ?? null,
    ],
  );
}

async function seedStation(client: Client, owner: Station, stationCode: string) {
  await client.query(
    `INSERT INTO app.tenants (id, station_code, legal_name, display_name, plan_id)
       SELECT $1, $2::text::extensions.citext, $2, $2, id FROM app.plans WHERE code = 'basic'`,
    [owner.tenant, stationCode],
  );
  await client.query(
    `INSERT INTO app.users (id, tenant_id, username, display_name, password_hash)
       VALUES ($1,$2,'fixture-worker','Fixture worker','unused')`,
    [owner.user, owner.tenant],
  );
  await client.query("INSERT INTO app.branches (id, tenant_id, name) VALUES ($1,$2,'Fixture branch')", [
    owner.branch,
    owner.tenant,
  ]);
  await insertProfile(client, owner, {
    id: owner.worker,
    code: 'FIXTURE-001',
    user: owner.user,
    branch: owner.branch,
    creator: owner.user,
  });
}

function insertShift(
  client: Client,
  owner = station,
  options: { worker?: string; weekday?: number; start?: string; end?: string; from?: string; to?: string | null } = {},
) {
  const {
    worker = owner.worker,
    weekday = 2,
    start = '09:00',
    end = '13:00',
    from = '2030-04-01',
    to = null,
  } = options;
  return client.query(
    `INSERT INTO app.worker_schedules (tenant_id, worker_id, weekday, start_time, end_time, valid_from, valid_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [owner.tenant, worker, weekday, start, end, from, to],
  );
}

async function inTenant<T>(client: Client, tenant: string, action: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenant]);
    return await action();
  } finally {
    await client.query('ROLLBACK');
  }
}

describe('Worker profiles and schedules on disposable PostgreSQL', () => {
  let admin: Client;
  let otherWriter: Client;
  let migration: Client;
  let runtimeLogins: Client[] = [];

  beforeAll(async () => {
    const connect = await createDisposableScenario('worker_schedule_schema');
    migration = await connect('migration');
    await runMigrations(migration, { connectionMode: 'direct' });
    admin = await connect('bootstrap');
    otherWriter = await connect('bootstrap');
    for (const role of ['app', 'platform', 'usage'] as const) runtimeLogins.push(await connect(role));
    await admin.query("INSERT INTO app.plans (code, name) VALUES ('basic','Basic')");
    await seedStation(admin, station, 'WORKERA');
    await seedStation(admin, foreign, 'WORKERB');
    await insertProfile(admin, station, { id: secondWorker });
    await insertShift(admin, station, { weekday: 0 });
    await insertShift(admin, foreign, { weekday: 0 });
  });

  afterAll(async () => {
    await Promise.all([
      admin?.end(),
      otherWriter?.end(),
      migration?.end(),
      ...runtimeLogins.map((client) => client.end()),
    ]);
  });

  it('supports independent profiles and enforces a unique optional account and employee code per tenant', async () => {
    await expect(insertProfile(admin, station, { code: 'FIXTURE-002' })).resolves.toHaveProperty('rowCount', 1);
    const {
      rows: [profiles],
    } = await admin.query<{ linked: number; unlinked: number }>(
      `
      SELECT count(user_id)::int AS linked, count(*) FILTER (WHERE user_id IS NULL)::int AS unlinked
        FROM app.worker_profiles WHERE tenant_id = $1`,
      [station.tenant],
    );
    expect(profiles).toEqual({ linked: 1, unlinked: 2 });
    await expect(insertProfile(admin, station, { user: station.user })).rejects.toHaveProperty('code', '23505');
    await expect(insertProfile(admin, station, { code: 'FIXTURE-001' })).rejects.toHaveProperty('code', '23505');
    const sameCode = await admin.query('SELECT id FROM app.worker_profiles WHERE employee_code = $1', ['FIXTURE-001']);
    expect(sameCode.rowCount).toBe(2);
  });

  it('rejects foreign account, primary branch, actor, photo prefix and worker references', async () => {
    for (const options of [{ user: foreign.user }, { branch: foreign.branch }, { creator: foreign.user }]) {
      await expect(insertProfile(admin, station, options)).rejects.toHaveProperty('code', '23503');
    }
    await expect(
      insertProfile(admin, station, { photo: `tenants/${foreign.tenant}/worker-photo.jpg` }),
    ).rejects.toHaveProperty('code', '23514');
    await expect(
      insertProfile(admin, station, { photo: `tenants/${station.tenant}/worker-photo.jpg` }),
    ).resolves.toHaveProperty('rowCount', 1);
    await expect(insertShift(admin, station, { worker: foreign.worker })).rejects.toHaveProperty('code', '23503');
    await expect(insertShift(admin, station, { worker: station.user })).rejects.toHaveProperty('code', '23503');
  });

  it('permits touching periods and independent workers or weekdays, and rejects intersecting windows', async () => {
    await insertShift(admin, station, { to: '2030-05-01' });
    await insertShift(admin, station, { start: '13:00', end: '17:00', to: '2030-05-01' });
    await insertShift(admin, station, { from: '2030-05-01' });
    await insertShift(admin, station, { weekday: 3 });
    await insertShift(admin, station, { worker: secondWorker });
    await insertShift(admin, foreign);

    await expect(
      insertShift(admin, station, { start: '12:00', end: '14:00', to: '2030-04-30' }),
    ).rejects.toHaveProperty('code', '23P01');
    await expect(insertShift(admin, station, { from: '2030-08-01' })).rejects.toHaveProperty('code', '23P01');
  });

  it('rejects zero-duration, overnight, reversed dates and invalid weekdays', async () => {
    for (const options of [
      { start: '12:00', end: '12:00' },
      { start: '22:00', end: '06:00' },
      { from: '2030-04-12', to: '2030-04-12' },
      { from: '2030-04-12', to: '2030-04-11' },
      { weekday: -1 },
      { weekday: 7 },
    ]) {
      await expect(insertShift(admin, station, options)).rejects.toHaveProperty('code', '23514');
    }
  });

  it('admits at most one of two concurrently inserted intersecting shifts', async () => {
    const results = await Promise.allSettled([
      insertShift(admin, station, { weekday: 5, start: '10:00', end: '14:00' }),
      insertShift(otherWriter, station, { weekday: 5, start: '12:00', end: '16:00' }),
    ]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(['23P01', '40P01']).toContain(rejected?.reason.code);
    const stored = await admin.query('SELECT id FROM app.worker_schedules WHERE worker_id = $1 AND weekday = 5', [
      station.worker,
    ]);
    expect(stored.rowCount).toBe(1);
  });

  it('stores sensitive fields as bytea and leaves all runtime logins without worker data access', async () => {
    const { rows: columns } = await admin.query(`
      SELECT column_name, data_type FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'worker_profiles'
         AND column_name IN ('national_id', 'mobile_e164', 'whatsapp_e164', 'emergency_contact') ORDER BY column_name`);
    expect(columns).toEqual(
      ['emergency_contact', 'mobile_e164', 'national_id', 'whatsapp_e164'].map((column_name) => ({
        column_name,
        data_type: 'bytea',
      })),
    );

    for (const client of runtimeLogins) {
      await expect(
        inTenant(client, station.tenant, () => client.query('SELECT national_id FROM app.worker_profiles')),
      ).rejects.toHaveProperty('code', '42501');
      await expect(inTenant(client, station.tenant, () => insertProfile(client, station))).rejects.toHaveProperty(
        'code',
        '42501',
      );
      await expect(
        inTenant(client, station.tenant, () => client.query('SELECT id FROM app.worker_schedules')),
      ).rejects.toHaveProperty('code', '42501');
      await expect(inTenant(client, station.tenant, () => insertShift(client))).rejects.toHaveProperty('code', '42501');
    }
  });

  it('forces tenant policies for the table owner even before runtime grants exist', async () => {
    const flags =
      await admin.query(`SELECT c.relname AS relation, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'app' AND c.relname IN ('worker_profiles','worker_schedules') ORDER BY c.relname`);
    expect(flags.rows).toEqual(
      ['worker_profiles', 'worker_schedules'].map((relation) => ({ relation, enabled: true, forced: true })),
    );

    await expect(migration.query('SELECT id FROM app.worker_profiles')).resolves.toHaveProperty('rowCount', 0);
    await expect(migration.query('SELECT id FROM app.worker_schedules')).resolves.toHaveProperty('rowCount', 0);
    for (const table of ['worker_profiles', 'worker_schedules'] as const) {
      const { rows } = await inTenant(migration, station.tenant, () =>
        migration.query<{ tenant_id: string }>(`SELECT DISTINCT tenant_id FROM app.${table}`),
      );
      expect(rows).toEqual([{ tenant_id: station.tenant }]);
    }
    await expect(inTenant(migration, station.tenant, () => insertProfile(migration, foreign))).rejects.toHaveProperty(
      'code',
      '42501',
    );
    await expect(inTenant(migration, station.tenant, () => insertShift(migration, foreign))).rejects.toHaveProperty(
      'code',
      '42501',
    );
  });
});
