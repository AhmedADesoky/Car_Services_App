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
const exchangeCreatedAt = '2030-03-01T00:00:00.123456Z';
const exchangeExpiresAt = '2030-03-08T00:00:00.123456Z';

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

async function inFixtureTenant<T>(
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

async function seedExchangeMetadata(client: Client, tenant: string, confirmed: boolean): Promise<void> {
  const {
    rows: [actor],
  } = await client.query<{ id: string }>("SELECT id FROM app.users WHERE tenant_id = $1 AND username = 'owner'", [
    tenant,
  ]);
  const {
    rows: [job],
  } = await client.query<{ id: string }>(
    `INSERT INTO app.import_jobs
       (tenant_id, kind, status, created_at, new_rows, updated_rows, error_rows, confirmed_by)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7) RETURNING id`,
    [
      tenant,
      confirmed ? 'customers' : 'services',
      confirmed ? 'confirmed' : 'validated',
      exchangeCreatedAt,
      confirmed ? 1 : 0,
      confirmed ? 0 : 1,
      confirmed ? actor.id : null,
    ],
  );
  await client.query(
    `INSERT INTO app.import_rows (tenant_id, job_id, row_no, action)
     SELECT $1, $2, ordinal, action FROM unnest($3::text[]) WITH ORDINALITY AS records(action, ordinal)`,
    [tenant, job.id, confirmed ? ['create', 'update'] : ['skip']],
  );
  await client.query(
    `INSERT INTO app.export_jobs (tenant_id, kind, created_at, expires_at, requested_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [tenant, confirmed ? 'reports' : 'attendance', exchangeCreatedAt, confirmed ? exchangeExpiresAt : null, actor.id],
  );
}

async function seedRestoreEvidence(station: string, anotherStation: string): Promise<void> {
  const db = await connectDisposable('migration');
  try {
    await inFixtureTenant(
      db,
      station,
      async () => {
        await postJournal(db, station, journalRef, '124.35');
        await seedExchangeMetadata(db, station, true);
      },
      'COMMIT',
    );
    await inFixtureTenant(
      db,
      anotherStation,
      async () => {
        await postJournal(db, anotherStation, journalRef, '98.07');
        await seedExchangeMetadata(db, anotherStation, false);
      },
      'COMMIT',
    );
    await inFixtureTenant(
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

async function exchangeEvidence(client: Client) {
  const { rows: importJobs } = await client.query<{ tenant_id: string; id: string }>(`
    SELECT tenant_id, id, kind, status, extract(epoch FROM created_at)::text AS created_at,
           new_rows, updated_rows, error_rows, confirmed_by
    FROM app.import_jobs ORDER BY tenant_id, id`);
  const { rows: importRows } = await client.query<{ tenant_id: string; job_id: string }>(`
    SELECT tenant_id, job_id, row_no, action
    FROM app.import_rows ORDER BY tenant_id, job_id, row_no`);
  const { rows: exportJobs } = await client.query<{ tenant_id: string; id: string; expires_at: string | null }>(`
    SELECT tenant_id, id, kind, extract(epoch FROM created_at)::text AS created_at,
           to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at, requested_by
    FROM app.export_jobs ORDER BY tenant_id, id`);
  return { importJobs, importRows, exportJobs };
}

async function verifyRestoredExchange(
  client: Client,
  station: string,
  anotherStation: string,
  before: Awaited<ReturnType<typeof exchangeEvidence>>,
) {
  expect(await exchangeEvidence(client)).toEqual({ importJobs: [], importRows: [], exportJobs: [] });
  for (const tenant of [station, anotherStation]) {
    await inFixtureTenant(client, tenant, async () => {
      expect(await exchangeEvidence(client)).toEqual({
        importJobs: before.importJobs.filter(({ tenant_id }) => tenant === tenant_id),
        importRows: before.importRows.filter(({ tenant_id }) => tenant === tenant_id),
        exportJobs: before.exportJobs.filter(({ tenant_id }) => tenant === tenant_id),
      });
    });
  }

  const foreignJob = before.importJobs.find(({ tenant_id }) => tenant_id === anotherStation)!;
  await expect(
    inFixtureTenant(client, station, () =>
      client.query(`INSERT INTO app.import_rows (tenant_id, job_id, row_no, action) VALUES ($1, $2, 10, 'skip')`, [
        station,
        foreignJob.id,
      ]),
    ),
  ).rejects.toMatchObject({ code: '23503', constraint: 'import_rows_tenant_id_job_id_fkey' });

  await inFixtureTenant(client, station, async () => {
    const updated = await client.query(`UPDATE app.export_jobs SET expires_at = expires_at + interval '24 hours'`);
    expect(updated.rowCount).toBe(1);
    const { exportJobs } = await exchangeEvidence(client);
    expect(exportJobs[0].expires_at).toBe('2030-03-09T00:00:00.123456Z');
  });
}

async function verifyRestoredJournal(client: Client, station: string, anotherStation: string, closedEntry: string) {
  const locked = { code: '23514', constraint: 'journal_period_locked' };
  await expect(
    inFixtureTenant(client, station, () => postJournal(client, station, 'restore-probe', '1.00')),
  ).rejects.toMatchObject(locked);
  await expect(
    inFixtureTenant(client, station, () =>
      client.query("UPDATE app.journal_lines SET memo = 'restore probe' WHERE entry_id = $1", [closedEntry]),
    ),
  ).rejects.toMatchObject(locked);

  await inFixtureTenant(client, anotherStation, async () => {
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

async function verifyExchangeRuntimeDenial(client: Client, station: string): Promise<void> {
  for (const table of ['import_jobs', 'import_rows', 'export_jobs']) {
    await expect(
      inFixtureTenant(client, station, () => client.query(`SELECT 1 FROM app.${table} LIMIT 1`)),
    ).rejects.toHaveProperty('code', '42501');
  }
  await expect(
    inFixtureTenant(client, station, () =>
      client.query("INSERT INTO app.import_jobs (tenant_id, kind) VALUES ($1, 'services')", [station]),
    ),
  ).rejects.toHaveProperty('code', '42501');
}

async function verifyRestoredPermissions(
  station: string,
  anotherStation: string,
  closedEntry: string,
  exchangeBefore: Awaited<ReturnType<typeof exchangeEvidence>>,
): Promise<void> {
  const migration = await connectDisposableScenario('migration', targetSuffix);
  try {
    await migration.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const findings = await verifyRuntimeAcl(migration, await inspectDatabaseAccess(migration));
    expect(findings).toEqual([]);
    await migration.query('COMMIT');
    await verifyRestoredJournal(migration, station, anotherStation, closedEntry);
    await verifyRestoredExchange(migration, station, anotherStation, exchangeBefore);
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
    await verifyExchangeRuntimeDenial(app, station);
  } finally {
    await app.end();
  }

  for (const role of ['platform', 'usage'] as const) {
    const client = await connectDisposableScenario(role, targetSuffix);
    try {
      await verifyJournalRuntimeDenial(client);
      await verifyExchangeRuntimeDenial(client, station);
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
    await seedRestoreEvidence(station, anotherStation);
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
    const exchangeBefore = await exchangeEvidence(source);
    expect(exchangeBefore.importJobs).toHaveLength(2);
    expect(exchangeBefore.importJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenant_id: station,
          kind: 'customers',
          status: 'confirmed',
          new_rows: 1,
          updated_rows: 1,
          error_rows: 0,
          confirmed_by: expect.any(String),
        }),
        expect.objectContaining({
          tenant_id: anotherStation,
          kind: 'services',
          status: 'validated',
          new_rows: 0,
          updated_rows: 0,
          error_rows: 1,
          confirmed_by: null,
        }),
      ]),
    );
    expect(exchangeBefore.importRows).toHaveLength(3);
    expect(exchangeBefore.importRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenant_id: station, row_no: 1, action: 'create' }),
        expect.objectContaining({ tenant_id: station, row_no: 2, action: 'update' }),
        expect.objectContaining({ tenant_id: anotherStation, row_no: 1, action: 'skip' }),
      ]),
    );
    expect(exchangeBefore.exportJobs).toHaveLength(2);
    expect(exchangeBefore.exportJobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenant_id: station, kind: 'reports', expires_at: exchangeExpiresAt }),
        expect.objectContaining({ tenant_id: anotherStation, kind: 'attendance', expires_at: null }),
      ]),
    );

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
        expect(await exchangeEvidence(target)).toEqual(exchangeBefore);
        await verifyRestoredPermissions(station, anotherStation, journalBefore[0].entry, exchangeBefore);
        expect(await journalEvidence(target)).toEqual(journalBefore);
        expect(await exchangeEvidence(target)).toEqual(exchangeBefore);
        console.log(
          `Verified logical restore in ${restoreMs} ms from ${size} bytes. Preserved ${before.history.length} migration records, three stations, nine users, two balanced journals, one closed month, two import jobs, three import rows, two export jobs, and the runtime access rules.`,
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
