import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

interface TestStation {
  tenant: string;
  user: string;
  branch: string;
  cash: string;
  revenue: string;
}

async function transaction<T>(db: Client, action: () => Promise<T>): Promise<T> {
  await db.query('BEGIN');
  try {
    const result = await action();
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

function setTenant(db: Client, tenant: string) {
  return db.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
}

async function addEntry(
  db: Client,
  station: TestStation,
  source: string = randomUUID(),
  entryNo: string = randomUUID(),
) {
  const {
    rows: [row],
  } = await db.query<{ id: string }>(
    `
    INSERT INTO app.journal_entries (tenant_id, entry_no, source_type, source_id, entry_date, created_by)
    VALUES ($1, $2, 'payment', $3, '2026-11-30', $4) RETURNING id`,
    [station.tenant, entryNo, source, station.user],
  );
  return row.id;
}

async function addLine(
  db: Client,
  station: TestStation,
  entry: string,
  fields: { debit?: string; credit?: string; branch?: string; account?: string; createdBy?: string } = {},
) {
  const {
    debit = '0.00',
    credit = '0.00',
    branch = station.branch,
    createdBy = station.user,
    account = credit === '0.00' ? station.cash : station.revenue,
  } = fields;
  const {
    rows: [row],
  } = await db.query<{ id: string }>(
    `
    INSERT INTO app.journal_lines (tenant_id, entry_id, account_id, debit, credit, branch_id, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [station.tenant, entry, account, debit, credit, branch, createdBy],
  );
  return row.id;
}

async function addPair(db: Client, station: TestStation, entry: string, amount = '125.40') {
  const debit = await addLine(db, station, entry, { debit: amount });
  const credit = await addLine(db, station, entry, { credit: amount });
  return [debit, credit];
}

describe('deferred journal integrity on disposable PostgreSQL', () => {
  const clients: Client[] = [];
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;
  let bootstrap: Client;
  let migration: Client;
  let station: TestStation;
  let other: TestStation;

  async function open(role: Parameters<typeof connect>[0]): Promise<Client> {
    const client = await connect(role);
    clients.push(client);
    return client;
  }

  async function seedStation(code: string): Promise<TestStation> {
    const user = randomUUID();
    const branch = randomUUID();
    const cash = randomUUID();
    const revenue = randomUUID();
    const {
      rows: [row],
    } = await bootstrap.query<{ id: string }>(
      `
      INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id)
      SELECT $1::text::extensions.citext, $1, $1, id FROM app.plans WHERE code = 'basic' RETURNING id`,
      [code],
    );
    const tenant = row.id;
    await bootstrap.query(
      `
      INSERT INTO app.users (id, tenant_id, username, display_name, password_hash)
      VALUES ($1, $2, 'owner', 'Fixture owner', 'unused')`,
      [user, tenant],
    );
    await bootstrap.query("INSERT INTO app.branches (id, tenant_id, name) VALUES ($1, $2, 'Fixture branch')", [
      branch,
      tenant,
    ]);
    await bootstrap.query(
      `
      INSERT INTO app.ledger_accounts (id, tenant_id, code, name, type)
      VALUES ($1, $3, '1000', 'Cash', 'asset'), ($2, $3, '4000', 'Service revenue', 'revenue')`,
      [cash, revenue, tenant],
    );
    return { tenant, user, branch, cash, revenue };
  }

  function post(owner: TestStation, source?: string, entryNo?: string): Promise<string> {
    return transaction(bootstrap, async () => {
      const entry = await addEntry(bootstrap, owner, source, entryNo);
      await addPair(bootstrap, owner, entry);
      return entry;
    });
  }

  beforeAll(async () => {
    connect = await createDisposableScenario('journal_integrity');
    bootstrap = await open('bootstrap');
    migration = await open('migration');
    await runMigrations(migration, { connectionMode: 'direct' });
    await bootstrap.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    station = await seedStation('journal-a');
    other = await seedStation('journal-b');
  });

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.end()));
  });

  it('posts exact amounts and rejects duplicate source and entry identity within the same tenant', async () => {
    const source = randomUUID();
    const number = randomUUID();
    const entry = await post(station, source, number);
    expect(
      (
        await bootstrap.query(
          `
      SELECT sum(debit)::text AS debit, sum(credit)::text AS credit, count(*)::int AS lines
      FROM app.journal_lines WHERE tenant_id = $1 AND entry_id = $2`,
          [station.tenant, entry],
        )
      ).rows,
    ).toEqual([{ debit: '125.40', credit: '125.40', lines: 2 }]);
    await expect(post(station, source)).rejects.toMatchObject({ code: '23505' });
    await expect(post(station, undefined, number)).rejects.toMatchObject({ code: '23505' });
    await expect(post(other, source, number)).resolves.toEqual(expect.any(String));
  });

  it.each([
    ['empty', []],
    ['debit-only', [{ debit: '1.00' }]],
    ['unbalanced', [{ debit: '10.00' }, { credit: '9.99' }]],
  ] as const)('rejects %s entries at commit and rolls back their rows', async (_name, lines) => {
    let entry: string | undefined;
    await expect(
      transaction(bootstrap, async () => {
        entry = await addEntry(bootstrap, station);
        for (const line of lines) await addLine(bootstrap, station, entry, line);
      }),
    ).rejects.toMatchObject({ code: '23514', message: /balanced debit and credit/ });
    expect(entry).toEqual(expect.any(String));
    expect((await bootstrap.query('SELECT id FROM app.journal_entries WHERE id = $1', [entry])).rowCount).toBe(0);
    expect((await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(0);
  });

  it('rejects dual-sided, zero, negative and nonfinite amounts without changing an entry', async () => {
    const entry = await post(station);
    for (const fields of [
      { debit: '1.00', credit: '1.00' },
      {},
      { debit: '-1.00' },
      { debit: 'NaN' },
      { credit: 'NaN' },
    ]) {
      await expect(addLine(bootstrap, station, entry, fields)).rejects.toMatchObject({ code: '23514' });
    }
    await expect(addLine(bootstrap, station, entry, { credit: 'Infinity' })).rejects.toMatchObject({ code: '22003' });
    expect((await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(2);
  });

  it('rejects cross-tenant references to an entry, account, branch, creator or confirmer', async () => {
    const entry = await post(station);
    const foreignEntry = await post(other);
    await expect(addLine(bootstrap, station, foreignEntry, { debit: '1.00' })).rejects.toMatchObject({ code: '23503' });
    for (const fields of [{ account: other.cash }, { branch: other.branch }, { createdBy: other.user }]) {
      await expect(addLine(bootstrap, station, entry, { debit: '1.00', ...fields })).rejects.toMatchObject({
        code: '23503',
      });
    }
    await expect(
      bootstrap.query(`UPDATE app.journal_entries SET status = 'confirmed', confirmed_by = $2 WHERE id = $1`, [
        entry,
        other.user,
      ]),
    ).rejects.toMatchObject({ code: '23503' });
    expect((await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(2);
  });

  it('checks the actual entry even when tenant context changes before deferred validation', async () => {
    let invalid: string | undefined;
    await expect(
      transaction(migration, async () => {
        await setTenant(migration, station.tenant);
        invalid = await addEntry(migration, station);
        await setTenant(migration, other.tenant);
      }),
    ).rejects.toMatchObject({ code: '23514', message: /balanced debit and credit/ });
    expect((await bootstrap.query('SELECT id FROM app.journal_entries WHERE id = $1', [invalid])).rowCount).toBe(0);

    await transaction(migration, async () => {
      await setTenant(migration, station.tenant);
      const valid = await addEntry(migration, station);
      await addPair(migration, station, valid);
      await setTenant(migration, other.tenant);
      await migration.query('SET CONSTRAINTS ALL IMMEDIATE');
      const {
        rows: [current],
      } = await migration.query('SELECT app.current_tenant_id()::text AS tenant');
      expect(current.tenant).toBe(other.tenant);
      expect((await migration.query('SELECT id FROM app.journal_entries WHERE id = $1', [valid])).rowCount).toBe(0);
      expect((await migration.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [valid])).rowCount).toBe(0);
    });
    expect((await migration.query('SELECT id FROM app.journal_entries')).rowCount).toBe(0);
  });

  it('rejects incomplete changes to draft lines and permits balanced edits', async () => {
    const entry = await post(station);
    await expect(bootstrap.query('DELETE FROM app.journal_lines WHERE entry_id = $1', [entry])).rejects.toMatchObject({
      code: '23514',
      message: /balanced debit and credit/,
    });
    await expect(
      bootstrap.query('UPDATE app.journal_lines SET debit = 100 WHERE entry_id = $1 AND debit > 0', [entry]),
    ).rejects.toMatchObject({ code: '23514', message: /balanced debit and credit/ });
    await transaction(bootstrap, async () => {
      await bootstrap.query('DELETE FROM app.journal_lines WHERE entry_id = $1', [entry]);
      await addPair(bootstrap, station, entry, '99.05');
    });
    expect(
      (
        await bootstrap.query(
          `SELECT sum(debit)::text AS debit, sum(credit)::text AS credit
      FROM app.journal_lines WHERE entry_id = $1`,
          [entry],
        )
      ).rows,
    ).toEqual([{ debit: '99.05', credit: '99.05' }]);
  });

  it('prevents reopening or altering finalized lines, and permits privileged whole-entry cleanup', async () => {
    const entry = await post(station);
    await bootstrap.query("UPDATE app.journal_entries SET status = 'confirmed', confirmed_by = $2 WHERE id = $1", [
      entry,
      station.user,
    ]);
    await expect(
      bootstrap.query("UPDATE app.journal_entries SET status = 'draft', confirmed_by = NULL WHERE id = $1", [entry]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      bootstrap.query("UPDATE app.journal_lines SET memo = 'rewritten' WHERE entry_id = $1", [entry]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(bootstrap.query('DELETE FROM app.journal_lines WHERE entry_id = $1', [entry])).rejects.toMatchObject({
      code: '23514',
    });
    await expect(addLine(bootstrap, station, entry, { debit: '1.00' })).rejects.toMatchObject({ code: '23514' });
    await bootstrap.query("UPDATE app.journal_entries SET status = 'reversed' WHERE id = $1", [entry]);
    await expect(
      bootstrap.query("UPDATE app.journal_entries SET status = 'confirmed' WHERE id = $1", [entry]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(bootstrap.query('TRUNCATE app.journal_lines')).rejects.toMatchObject({ code: '23514' });
    await expect(bootstrap.query('TRUNCATE app.journal_entries, app.journal_lines')).rejects.toMatchObject({
      code: '23514',
    });

    const removed = await transaction(migration, async () => {
      await setTenant(migration, station.tenant);
      return migration.query('DELETE FROM app.journal_entries WHERE id = $1', [entry]);
    });
    expect(removed.rowCount).toBe(1);
    expect((await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(0);
  });

  it('retains locked-period rows and stable source identity even while still a draft', async () => {
    const entry = await post(station);
    await expect(
      bootstrap.query('UPDATE app.journal_entries SET source_id = $2 WHERE id = $1', [entry, randomUUID()]),
    ).rejects.toMatchObject({ code: '23514' });
    await bootstrap.query('UPDATE app.journal_entries SET period_locked = true WHERE id = $1', [entry]);
    await expect(
      bootstrap.query('UPDATE app.journal_entries SET period_locked = false WHERE id = $1', [entry]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(bootstrap.query('DELETE FROM app.journal_lines WHERE entry_id = $1', [entry])).rejects.toMatchObject({
      code: '23514',
    });
    expect((await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(2);
  });

  it('prevents concurrent removal of separate balanced pairs across repeatable-read snapshots', async () => {
    const first = migration;
    const second = await open('migration');
    const { entry, firstPair, secondPair } = await transaction(bootstrap, async () => {
      const entry = await addEntry(bootstrap, station);
      const firstPair = await addPair(bootstrap, station, entry, '90.05');
      const secondPair = await addPair(bootstrap, station, entry, '10.20');
      return { entry, firstPair, secondPair };
    });

    await second.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    try {
      await setTenant(second, station.tenant);
      expect((await second.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry])).rowCount).toBe(4);
      await transaction(first, async () => {
        await setTenant(first, station.tenant);
        expect(
          (await first.query('DELETE FROM app.journal_lines WHERE id = ANY($1::uuid[])', [firstPair])).rowCount,
        ).toBe(2);
      });
      await expect(
        second.query('DELETE FROM app.journal_lines WHERE id = ANY($1::uuid[])', [secondPair]),
      ).rejects.toMatchObject({ code: '40001' });
    } finally {
      await second.query('ROLLBACK');
    }
    const remaining = await bootstrap.query('SELECT id FROM app.journal_lines WHERE entry_id = $1', [entry]);
    expect(remaining.rowCount).toBe(2);
    expect(remaining.rows).toEqual(expect.arrayContaining(secondPair.map((id) => ({ id }))));
  });

  it.each(['app', 'platform', 'usage'] as const)(
    'keeps the real %s login out of both tables and private routines',
    async (role) => {
      const db = await open(role);
      const {
        rows: [privileges],
      } = await db.query(`
      SELECT
        has_table_privilege('app.journal_entries', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS entries,
        has_any_column_privilege('app.journal_entries', 'SELECT,INSERT,UPDATE,REFERENCES') AS entries_columns,
        has_table_privilege('app.journal_lines', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS lines,
        has_any_column_privilege('app.journal_lines', 'SELECT,INSERT,UPDATE,REFERENCES') AS lines_columns,
        has_function_privilege('app.guard_journal_entry()', 'EXECUTE') AS guard_entry,
        has_function_privilege('app.guard_journal_line()', 'EXECUTE') AS guard_line,
        has_function_privilege('app.require_journal_balance()', 'EXECUTE') AS check_balance,
        has_function_privilege('app.reject_journal_truncate()', 'EXECUTE') AS reject_truncate`);
      expect(privileges).toEqual({
        entries: false,
        entries_columns: false,
        lines: false,
        lines_columns: false,
        guard_entry: false,
        guard_line: false,
        check_balance: false,
        reject_truncate: false,
      });
      await expect(db.query('SELECT id FROM app.journal_entries')).rejects.toMatchObject({ code: '42501' });
      await expect(db.query('SELECT id FROM app.journal_lines')).rejects.toMatchObject({ code: '42501' });
    },
  );
});
