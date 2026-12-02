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

async function verifyRestoredPermissions(station: string, anotherStation: string): Promise<void> {
  const migration = await connectDisposableScenario('migration', targetSuffix);
  try {
    await migration.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const findings = await verifyRuntimeAcl(migration, await inspectDatabaseAccess(migration));
    expect(findings).toEqual([]);
    await migration.query('COMMIT');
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
  } finally {
    await app.end();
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
        await verifyRestoredPermissions(before.stations[0].id, before.stations[1].id);
        console.log(
          `Verified logical restore in ${restoreMs} ms from ${size} bytes. Preserved ${before.history.length} migration records, three stations, nine users, and the runtime access rules.`,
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
