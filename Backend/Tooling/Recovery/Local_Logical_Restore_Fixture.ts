import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { Client } from 'pg';
import { inspectDatabaseAccess } from '../../Database/Scripts/Db_Acl';
import { verifyRuntimeAcl } from '../../Database/Scripts/Verify_Runtime_Acl';
import {
  connectDisposable,
  connectDisposableScenario,
  disposableFixture,
  prepareFixtureDatabase,
  verifyDisposableSeedConnection,
} from '../../Database/Testing/Disposable_Db';

const run = promisify(execFile);
const targetSuffix = 'logical_restore';
const journalMonth = '2030-03-01';
const journalRef = 'logical-restore-journal';

async function nativeTool(bin: string, tool: 'pg_dump' | 'pg_restore', args: string[], env: NodeJS.ProcessEnv) {
  try {
    const result = await run(join(bin, tool), args, { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
    return result.stdout;
  } catch {
    throw new Error(`${tool} failed against the disposable fixture`);
  }
}

async function verifyBootstrapTls(client: Client, database: string, runId: string) {
  await verifyDisposableSeedConnection(client, { database, runId });
  const {
    rows: [status],
  } = await client.query<{ ssl: boolean }>(
    'SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()',
  );
  if (!status?.ssl) throw new Error('The disposable database connection must use verified TLS');
}

async function databaseEvidence(client: Client) {
  const { rows: history } = await client.query<{ name: string; checksum: string; applied_at: string }>(
    'SELECT name, checksum, applied_at::text FROM app.schema_migrations ORDER BY name COLLATE "C"',
  );
  const { rows: stations } = await client.query<{ id: string; name: string; users: number }>(`
    SELECT t.id, t.station_code::text AS name, count(u.id)::int AS users
      FROM app.tenants t LEFT JOIN app.users u ON u.tenant_id = t.id
     GROUP BY t.id, t.station_code ORDER BY name`);
  const {
    rows: [totals],
  } = await client.query<{ plans: number; memberships: number }>(`
    SELECT (SELECT count(*)::int FROM app.plans) AS plans,
           (SELECT count(*)::int FROM app.user_roles) AS memberships`);
  return { history, stations, totals };
}

async function inJournalTenant<T>(
  client: Client,
  tenant: string,
  action: () => Promise<T>,
  finish: 'COMMIT' | 'ROLLBACK' = 'ROLLBACK',
): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await action();
    await client.query(finish);
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function postJournal(client: Client, tenant: string, reference: string, amount: string): Promise<void> {
  const {
    rows: [entry],
  } = await client.query<{ id: string }>(
    `INSERT INTO app.journal_entries (tenant_id, entry_no, source_type, source_id, entry_date)
     VALUES ($1, $2, 'manual', app.uuidv7(), $3) RETURNING id`,
    [tenant, reference, journalMonth],
  );
  const lines = await client.query(
    `INSERT INTO app.journal_lines (tenant_id, entry_id, account_id, debit, credit)
     SELECT tenant_id, $2, id, CASE WHEN code = '1000' THEN $3::numeric ELSE 0 END,
                             CASE WHEN code = '4000' THEN $3::numeric ELSE 0 END
       FROM app.ledger_accounts WHERE tenant_id = $1 AND code IN ('1000', '4000')`,
    [tenant, entry.id, amount],
  );
  expect(lines.rowCount).toBe(2);
}

async function seedJournal(station: string, anotherStation: string): Promise<void> {
  const db = await connectDisposable('migration');
  try {
    await inJournalTenant(db, station, () => postJournal(db, station, journalRef, '124.35'), 'COMMIT');
    await inJournalTenant(db, anotherStation, () => postJournal(db, anotherStation, journalRef, '98.07'), 'COMMIT');
    await inJournalTenant(
      db,
      station,
      () => db.query('SELECT app.lock_journal_period($1::date)', [journalMonth]),
      'COMMIT',
    );
  } finally {
    await db.end();
  }
}

async function journalEvidence(client: Client) {
  const { rows } = await client.query<{
    tenant: string;
    entry: string;
    source: string;
    month: string;
    lockedAt: string | null;
    lines: number;
    debit: string;
    credit: string;
    accountCodes: string[];
  }>(
    `SELECT j.tenant_id AS tenant, j.id AS entry, j.source_id AS source, p.month_start::text AS month,
            p.locked_at::text AS "lockedAt", count(l.id)::int AS lines,
            sum(l.debit)::text AS debit, sum(l.credit)::text AS credit, array_agg(a.code ORDER BY a.code) AS "accountCodes"
       FROM app.journal_entries j
       JOIN app.tenants t ON t.id = j.tenant_id
       JOIN app.journal_periods p ON p.tenant_id = j.tenant_id AND p.month_start = j.entry_date
       JOIN app.journal_lines l ON l.tenant_id = j.tenant_id AND l.entry_id = j.id
       JOIN app.ledger_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
      GROUP BY t.station_code, j.tenant_id, j.id, p.month_start, p.locked_at ORDER BY t.station_code`,
  );
  return rows;
}

async function verifyRestoredJournal(client: Client, station: string, anotherStation: string, closedEntry: string) {
  const locked = { code: '23514', constraint: 'journal_period_locked' };
  await expect(
    inJournalTenant(client, station, () => postJournal(client, station, 'restore-probe', '1.00')),
  ).rejects.toMatchObject(locked);
  await expect(
    inJournalTenant(client, station, () =>
      client.query("UPDATE app.journal_lines SET memo = 'restore probe' WHERE entry_id = $1", [closedEntry]),
    ),
  ).rejects.toMatchObject(locked);

  await inJournalTenant(client, anotherStation, async () => {
    const foreign = await client.query('SELECT 1 FROM app.journal_entries WHERE id = $1', [closedEntry]);
    expect(foreign.rowCount).toBe(0);
    await postJournal(client, anotherStation, 'restore-probe', '1.00');
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
  });
}

async function verifyJournalRuntimeDenial(client: Client): Promise<void> {
  for (const sql of [
    'SELECT id FROM app.journal_entries WHERE false',
    'SELECT id FROM app.journal_lines WHERE false',
    'SELECT month_start FROM app.journal_periods WHERE false',
  ]) {
    await expect(client.query(sql)).rejects.toHaveProperty('code', '42501');
  }
  await expect(client.query('SELECT app.lock_journal_period($1::date)', [journalMonth])).rejects.toHaveProperty(
    'code',
    '42501',
  );
}

async function verifyRestoredPermissions(station: string, anotherStation: string, closedEntry: string): Promise<void> {
  const migration = await connectDisposableScenario('migration', targetSuffix);
  try {
    await migration.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const findings = await verifyRuntimeAcl(migration, await inspectDatabaseAccess(migration));
    expect(findings).toEqual([]);
    await migration.query('COMMIT');
    await verifyRestoredJournal(migration, station, anotherStation, closedEntry);
  } finally {
    await migration.end();
  }

  const app = await connectDisposableScenario('app', targetSuffix);
  try {
    const {
      rows: [unscoped],
    } = await app.query<{ users: number }>('SELECT count(*)::int AS users FROM app.users');
    expect(unscoped.users).toBe(0);
    await app.query('BEGIN');
    try {
      await app.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [station]);
      const {
        rows: [scoped],
      } = await app.query<{ own: number; other: number }>(
        `SELECT count(*) FILTER (WHERE tenant_id = $1)::int AS own,
                count(*) FILTER (WHERE tenant_id = $2)::int AS other FROM app.users`,
        [station, anotherStation],
      );
      expect(scoped).toEqual({ own: 3, other: 0 });
    } finally {
      await app.query('ROLLBACK');
    }
    await expect(app.query('SELECT id FROM app.platform_users WHERE false')).rejects.toHaveProperty('code', '42501');
    await expect(app.query('SELECT name FROM app.schema_migrations WHERE false')).rejects.toHaveProperty(
      'code',
      '42501',
    );
    await verifyJournalRuntimeDenial(app);
  } finally {
    await app.end();
  }

  for (const role of ['platform', 'usage'] as const) {
    const client = await connectDisposableScenario(role, targetSuffix);
    try {
      await verifyJournalRuntimeDenial(client);
    } finally {
      await client.end();
    }
  }
}

test('restores a native logical backup into an empty verified disposable database', async () => {
  const bin = process.env.PHASE1A_PG_BIN;
  if (process.env.NODE_ENV !== 'test' || !bin || !isAbsolute(bin)) {
    throw new Error('Run the logical rehearsal with the native disposable PostgreSQL 16 fixture');
  }
  const fixture = disposableFixture();
  const caPath = process.env.DB_SSL_CA_PATH;
  if (
    !caPath ||
    !isAbsolute(caPath) ||
    basename(caPath) !== 'server.crt' ||
    !basename(dirname(caPath)).startsWith('vehicle-phase1a-') ||
    (await readFile(caPath, 'utf8')) !== fixture.ca
  ) {
    throw new Error('The logical rehearsal requires the pinned disposable PostgreSQL certificate');
  }
  const origin = new URL(fixture.bootstrapUrl);
  const password = decodeURIComponent(origin.password);
  if (!/^[a-f0-9]{48}$/.test(password))
    throw new Error('The logical rehearsal requires generated fixture authentication');
  for (const tool of ['pg_dump', 'pg_restore'] as const) {
    if (!/\(PostgreSQL\) 16\./.test(await nativeTool(bin, tool, ['--version'], { LC_ALL: 'C' }))) {
      throw new Error('The logical rehearsal requires PostgreSQL 16 client tools');
    }
  }

  const source = await connectDisposable('bootstrap');
  try {
    await verifyBootstrapTls(source, fixture.database, fixture.runId);
    const before = await databaseEvidence(source);
    expect(before.history.length).toBeGreaterThan(0);
    expect(before.history.every(({ checksum }) => /^[a-f0-9]{64}$/.test(checksum))).toBe(true);
    expect(before.stations.map(({ name, users }) => [name, users])).toEqual([
      ['ALNOUR', 3],
      ['DELTA1', 3],
      ['SPEEDFIX', 3],
    ]);
    expect(before.totals).toEqual({ plans: 3, memberships: 9 });
    const [{ id: station }, { id: anotherStation }] = before.stations;
    await seedJournal(station, anotherStation);
    const journalBefore = await journalEvidence(source);
    expect(journalBefore).toMatchObject([
      {
        tenant: station,
        month: journalMonth,
        lockedAt: expect.any(String),
        lines: 2,
        debit: '124.35',
        credit: '124.35',
        accountCodes: ['1000', '4000'],
      },
      {
        tenant: anotherStation,
        month: journalMonth,
        lockedAt: null,
        lines: 2,
        debit: '98.07',
        credit: '98.07',
        accountCodes: ['1000', '4000'],
      },
    ]);

    const targetName = `${fixture.database}_${targetSuffix}`;
    await prepareFixtureDatabase(source, targetName, fixture.runId);
    const target = await connectDisposableScenario('bootstrap', targetSuffix);
    try {
      await verifyBootstrapTls(target, targetName, fixture.runId);
      const {
        rows: [targetState],
      } = await target.query<{ empty: boolean }>(
        "SELECT to_regnamespace('app') IS NULL AND to_regnamespace('extensions') IS NULL AS empty",
      );
      expect(targetState.empty).toBe(true);

      // Place both files under the disposable harness directory so its cleanup also covers interruption.
      const directory = await mkdtemp(join(dirname(caPath), 'logical-rehearsal-'));
      try {
        const passfile = join(directory, 'pgpass');
        const archive = join(directory, 'database.dump');
        await writeFile(
          passfile,
          [fixture.database, targetName]
            .map((db) => `127.0.0.1:${origin.port}:${db}:phase1a_bootstrap:${password}\n`)
            .join(''),
          { mode: 0o600, flag: 'wx' },
        );
        await writeFile(archive, '', { mode: 0o600, flag: 'wx' });
        const env = {
          LC_ALL: 'C',
          PGHOST: '127.0.0.1',
          PGPORT: origin.port,
          PGUSER: 'phase1a_bootstrap',
          PGCONNECT_TIMEOUT: '3',
          PGGSSENCMODE: 'disable',
          PGSSLMODE: 'verify-full',
          PGSSLROOTCERT: caPath,
          PGPASSFILE: passfile,
        };
        await nativeTool(
          bin,
          'pg_dump',
          [
            '--no-password',
            '--format=custom',
            '--no-subscriptions',
            '--lock-wait-timeout=5000',
            '--dbname',
            fixture.database,
            '--file',
            archive,
          ],
          env,
        );
        const { size } = await stat(archive);
        expect(size).toBeGreaterThan(0);
        const startedAt = performance.now();
        await nativeTool(
          bin,
          'pg_restore',
          ['--no-password', '--exit-on-error', '--single-transaction', '--dbname', targetName, archive],
          env,
        );
        const restoreMs = Math.round(performance.now() - startedAt);
        await verifyBootstrapTls(target, targetName, fixture.runId);
        expect(await databaseEvidence(target)).toEqual(before);
        expect(await journalEvidence(target)).toEqual(journalBefore);
        await verifyRestoredPermissions(station, anotherStation, journalBefore[0].entry);
        expect(await journalEvidence(target)).toEqual(journalBefore);
        console.log(
          `Verified logical restore in ${restoreMs} ms from ${size} bytes. Preserved ${before.history.length} migration records, three stations, nine users, two balanced journals, one closed month, and the runtime access rules.`,
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      await target.end();
    }
  } finally {
    await source.end();
  }
}, 90_000);
