import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Client } from 'pg';
import { inspectDatabaseAccess } from '../../Database/Scripts/Db_Acl';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { verifyRuntimeAcl } from '../../Database/Scripts/Verify_Runtime_Acl';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

type Isolation = 'READ COMMITTED' | 'REPEATABLE READ';
type Scenario = Awaited<ReturnType<typeof createDisposableScenario>>;

interface Station {
  tenant: string;
  cash: string;
  revenue: string;
}

const periodLocked = { code: '23514', constraint: 'journal_period_locked' };

async function begin(db: Client, tenant: string, isolation: Isolation = 'READ COMMITTED'): Promise<void> {
  await db.query(`BEGIN ISOLATION LEVEL ${isolation}`);
  await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', '8s', true)", [tenant]);
}

async function inTenant<T>(db: Client, station: Station, work: () => Promise<T>): Promise<T> {
  await begin(db, station.tenant);
  try {
    const result = await work();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function lockMonth(db: Client, month: string): Promise<string> {
  const {
    rows: [row],
  } = await db.query<{ lockedAt: string }>('SELECT app.lock_journal_period($1::date)::text AS "lockedAt"', [month]);
  return row.lockedAt;
}

async function post(db: Client, station: Station, entryDate: string): Promise<string> {
  const {
    rows: [entry],
  } = await db.query<{ id: string }>(
    `INSERT INTO app.journal_entries (tenant_id, entry_no, source_type, source_id, entry_date)
       VALUES ($1, $2, 'manual', $2::text::uuid, $3) RETURNING id`,
    [station.tenant, randomUUID(), entryDate],
  );
  await db.query(
    `INSERT INTO app.journal_lines (tenant_id, entry_id, account_id, debit, credit)
       VALUES ($1, $2, $3, 10.25, 0), ($1, $2, $4, 0, 10.25)`,
    [station.tenant, entry.id, station.cash, station.revenue],
  );
  return entry.id;
}

describe('private journal month locks on disposable PostgreSQL', () => {
  const clients: Client[] = [];
  let connect: Scenario;
  let bootstrap: Client;
  let first: Client;
  let second: Client;
  let firstPid: number;
  let secondPid: number;
  let station: Station;
  let peer: Station;

  async function open(role: Parameters<Scenario>[0]): Promise<Client> {
    const client = await connect(role);
    clients.push(client);
    return client;
  }

  async function seedStation(name: string): Promise<Station> {
    const {
      rows: [created],
    } = await bootstrap.query<{ id: string }>(
      `INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id)
         SELECT $1::text::extensions.citext, $1, $1, id FROM app.plans WHERE code = 'basic' RETURNING id`,
      [name],
    );
    const {
      rows: [cash, revenue],
    } = await bootstrap.query<{ id: string }>(
      "SELECT id FROM app.ledger_accounts WHERE tenant_id = $1 AND code IN ('1000', '4000') ORDER BY code",
      [created.id],
    );
    return { tenant: created.id, cash: cash.id, revenue: revenue.id };
  }

  async function waitForMonthContention(): Promise<void> {
    const deadline = Date.now() + 4_000;
    do {
      const {
        rows: [state],
      } = await bootstrap.query<{ blocked: boolean }>(
        'SELECT $1::int = ANY(pg_catalog.pg_blocking_pids($2::int)) AS blocked',
        [firstPid, secondPid],
      );
      if (state.blocked) return;
      await delay(15);
    } while (Date.now() < deadline);
    throw new Error('The journal month operation did not wait for its transaction peer');
  }

  async function commitFirst<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
    const settled = Promise.allSettled([work]);
    try {
      await waitForMonthContention();
      await first.query('COMMIT');
      const [result] = await settled;
      return result;
    } finally {
      await first.query('ROLLBACK');
      await settled;
    }
  }

  beforeAll(async () => {
    connect = await createDisposableScenario('journal_period_locks');
    bootstrap = await open('bootstrap');
    first = await open('migration');
    second = await open('migration');
    await runMigrations(first, { connectionMode: 'direct' });
    firstPid = (await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    secondPid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await bootstrap.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    station = await seedStation('month-lock-a');
    peer = await seedStation('month-lock-b');
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end()));
  });

  it('retains existing journals but rejects writes into or out of the closed month, including line edits', async () => {
    const closedEntry = await inTenant(first, station, () => post(first, station, '2030-03-01'));
    const openEntry = await inTenant(first, station, () => post(first, station, '2030-04-01'));

    const closed = await inTenant(first, station, () => lockMonth(first, '2030-03-01'));
    await expect(inTenant(first, station, () => lockMonth(first, '2030-03-01'))).resolves.toBe(closed);
    await expect(inTenant(first, station, () => post(first, station, '2030-03-31'))).rejects.toMatchObject(
      periodLocked,
    );

    for (const [query, id] of [
      ["UPDATE app.journal_entries SET entry_date = '2030-04-01' WHERE id = $1", closedEntry],
      ["UPDATE app.journal_entries SET entry_date = '2030-03-31' WHERE id = $1", openEntry],
      ['UPDATE app.journal_entries SET version = version + 1 WHERE id = $1', closedEntry],
      ['DELETE FROM app.journal_entries WHERE id = $1', closedEntry],
      ["UPDATE app.journal_lines SET memo = 'fixture revision' WHERE entry_id = $1", closedEntry],
      ['DELETE FROM app.journal_lines WHERE entry_id = $1', closedEntry],
    ]) {
      await expect(inTenant(first, station, () => first.query(query, [id]))).rejects.toMatchObject(periodLocked);
    }
    await expect(
      inTenant(first, station, () =>
        first.query('INSERT INTO app.journal_lines (tenant_id, entry_id, account_id, debit) VALUES ($1, $2, $3, 1)', [
          station.tenant,
          closedEntry,
          station.cash,
        ]),
      ),
    ).rejects.toMatchObject(periodLocked);
    await expect(
      inTenant(first, station, () => first.query('SELECT 1 FROM app.journal_lines WHERE entry_id = $1', [closedEntry])),
    ).resolves.toHaveProperty('rowCount', 2);
    await expect(inTenant(first, station, () => post(first, station, '2030-02-28'))).resolves.toEqual(
      expect.any(String),
    );
    await expect(inTenant(first, peer, () => post(first, peer, '2030-03-01'))).resolves.toEqual(expect.any(String));
  });

  it('requires a local first of month, retains the original lock, and rolls closure back with the transaction', async () => {
    await expect(lockMonth(first, '2030-05-01')).rejects.toMatchObject({ code: '23514' });
    await expect(inTenant(first, station, () => lockMonth(first, '2030-05-02'))).rejects.toMatchObject({
      code: '23514',
    });
    await begin(first, station.tenant);
    try {
      await lockMonth(first, '2030-05-01');
    } finally {
      await first.query('ROLLBACK');
    }
    await inTenant(first, station, () => post(first, station, '2030-05-01'));
    await inTenant(first, station, () => lockMonth(first, '2030-05-01'));

    for (const query of [
      "UPDATE app.journal_periods SET locked_at = NULL WHERE month_start = '2030-05-01'",
      "DELETE FROM app.journal_periods WHERE month_start = '2030-05-01'",
    ]) {
      await expect(inTenant(first, station, () => first.query(query))).rejects.toMatchObject(periodLocked);
    }
    await expect(first.query('TRUNCATE app.journal_periods')).rejects.toMatchObject({ code: '23514' });
    await expect(first.query('SELECT 1 FROM app.journal_periods')).resolves.toHaveProperty('rowCount', 0);
    await expect(
      inTenant(first, peer, () => first.query("SELECT 1 FROM app.journal_periods WHERE month_start = '2030-05-01'")),
    ).resolves.toHaveProperty('rowCount', 0);
  });

  it.each([
    ['READ COMMITTED', '2031-01-01', periodLocked],
    ['REPEATABLE READ', '2031-02-01', { code: '40001' }],
  ] as const)('rejects a waiting %s posting when closure wins', async (isolation, month, expected) => {
    await begin(first, station.tenant);
    await begin(second, station.tenant, isolation);
    try {
      await second.query('SELECT 1 FROM app.journal_periods WHERE month_start = $1', [month]);
      await lockMonth(first, month);
      await expect(commitFirst(post(second, station, month))).resolves.toMatchObject({
        status: 'rejected',
        reason: expected,
      });
    } finally {
      await first.query('ROLLBACK');
      await second.query('ROLLBACK');
    }
    await expect(inTenant(first, station, () => post(first, station, month))).rejects.toMatchObject(periodLocked);
  });

  it.each([
    ['READ COMMITTED', '2031-03-01'],
    ['REPEATABLE READ', '2031-04-01'],
  ] as const)('serializes %s closure after an in-flight posting', async (isolation, month) => {
    await begin(first, station.tenant);
    await begin(second, station.tenant, isolation);
    let entry: string;
    try {
      await second.query('SELECT 1 FROM app.journal_periods WHERE month_start = $1', [month]);
      entry = await post(first, station, month);
      const closure = await commitFirst(lockMonth(second, month));
      if (isolation === 'READ COMMITTED') {
        expect(closure).toMatchObject({ status: 'fulfilled', value: expect.any(String) });
        await second.query('COMMIT');
      } else {
        expect(closure).toMatchObject({ status: 'rejected', reason: { code: '40001' } });
        await second.query('ROLLBACK');
        await inTenant(second, station, () => lockMonth(second, month));
      }
    } finally {
      await first.query('ROLLBACK');
      await second.query('ROLLBACK');
    }
    await expect(inTenant(first, station, () => post(first, station, month))).rejects.toMatchObject(periodLocked);
    await expect(
      inTenant(first, station, () => first.query('SELECT 1 FROM app.journal_entries WHERE id = $1', [entry])),
    ).resolves.toHaveProperty('rowCount', 1);
  });

  it.each(['app', 'platform', 'usage'] as const)('denies the real %s login table and function access', async (role) => {
    const db = await open(role);
    await expect(db.query('SELECT 1 FROM app.journal_periods')).rejects.toMatchObject({ code: '42501' });
    await expect(lockMonth(db, '2031-05-01')).rejects.toMatchObject({ code: '42501' });
    const { rows } = await db.query(`SELECT
      has_function_privilege('app.guard_journal_entry_period()', 'EXECUTE') AS entry_guard,
      has_function_privilege('app.guard_journal_period()', 'EXECUTE') AS period_guard`);
    expect(rows).toEqual([{ entry_guard: false, period_guard: false }]);
  });

  it('detects a disabled period guard and a missing fixed search path', async () => {
    await first.query('BEGIN');
    try {
      await first.query('ALTER TABLE app.journal_entries DISABLE TRIGGER journal_entry_period_guard');
      await first.query('ALTER FUNCTION app.lock_journal_period(date) RESET search_path');
      const report = await inspectDatabaseAccess(first);
      expect(await verifyRuntimeAcl(first, report)).toEqual(
        expect.arrayContaining([
          'Journal integrity trigger missing or changed: app.journal_entries.journal_entry_period_guard',
          'Routine definition or owner changed: app.lock_journal_period(target_month date)',
        ]),
      );
    } finally {
      await first.query('ROLLBACK');
    }
  });
});
