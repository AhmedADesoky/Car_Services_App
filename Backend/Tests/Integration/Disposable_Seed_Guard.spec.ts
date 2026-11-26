import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { disposableSeedContext, seedDisposableDatabase } from '../../Database/Seeds/Seed_Three_Tenants';
import {
  connectDisposable, createDisposableScenario, disposableFixture, verifyDisposableSeedConnection,
} from '../../Database/Testing/Disposable_Db';

async function seedState(client: Client): Promise<string[]> {
  const tables = ['plans', 'permissions', 'tenants', 'roles', 'role_permissions', 'users', 'user_roles'];
  // PostgreSQL row metadata detects updates as well as inserts without selecting any user fields.
  const revisions = tables.map((table) =>
    `(SELECT coalesce(md5(string_agg(xmin::text || ':' || ctid::text, ',' ORDER BY ctid)), '') FROM app.${table})`);
  const { rows: [state] } = await client.query<{ revisions: string[] }>(`SELECT ARRAY[${revisions.join(', ')}] AS revisions`);
  return state.revisions;
}

async function withEnvironment(name: string, value: string, action: () => Promise<void>): Promise<void> {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    await action();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

function onlyReadQueries(calls: ReadonlyArray<ReadonlyArray<unknown>>): boolean {
  return calls.every(([query]) => {
    const statement = typeof query === 'string' ? query :
      typeof query === 'object' && query !== null && 'text' in query ? query.text : '';
    return typeof statement === 'string' && !statement.includes(';') &&
      /^\s*SELECT d\.datname AS database,[\s\S]*WHERE d\.datname = pg_catalog\.current_database\(\)\s*$/.test(statement);
  });
}

async function expectRejectedWithoutWrites(
  action: () => Promise<unknown>, error: RegExp, client?: Client,
): Promise<void> {
  const query = jest.spyOn(client ?? Client.prototype, 'query');
  try {
    await expect(action()).rejects.toThrow(error);
    expect(query.mock.calls).toHaveLength(1);
    expect(onlyReadQueries(query.mock.calls)).toBe(true);
  } finally {
    query.mockRestore();
  }
}

async function expectRejectedBeforeConnecting(error: RegExp, action = (): Promise<void> => seedDisposableDatabase()): Promise<void> {
  const connect = jest.spyOn(Client.prototype, 'connect').mockImplementation(() => {
    throw new Error('An invalid fixture must be rejected before opening a database connection');
  });
  try {
    await expect(action()).rejects.toThrow(error);
    expect(connect.mock.calls.length).toBe(0);
  } finally {
    connect.mockRestore();
  }
}

describe('disposable database seed guard', () => {
  let admin: Client;
  let before: string[];

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
  });

  afterAll(async () => {
    await admin?.end();
  });

  beforeEach(async () => {
    before = await seedState(admin);
  });

  afterEach(async () => {
    expect(await seedState(admin)).toEqual(before);
  });

  it('rejects a wrong application DATABASE_URL before opening any connection', async () => {
    const url = new URL(disposableFixture().databaseUrl);
    url.hostname = 'localhost';
    await withEnvironment('DATABASE_URL', url.href, () =>
      expectRejectedBeforeConnecting(/invalid disposable app connection/i));
  });

  it('rejects a connected client using a different database identity', async () => {
    const scenario = await createDisposableScenario('seed_guard_identity');
    const other = await scenario('bootstrap');
    try {
      await expectRejectedWithoutWrites(() => verifyDisposableSeedConnection(other), /unexpected database identity/i, other);
    } finally {
      await other.end();
    }
  });

  it('rejects the expected database when the fixture marker is missing', async () => {
    const { database, runId } = disposableFixture();
    const identifier = admin.escapeIdentifier(database);
    const marker = admin.escapeLiteral(`vehicle-service-phase1a:${runId}`);

    await admin.query(`COMMENT ON DATABASE ${identifier} IS NULL`);
    try {
      await expectRejectedWithoutWrites(seedDisposableDatabase, /unexpected fixture marker/i);
    } finally {
      await admin.query(`COMMENT ON DATABASE ${identifier} IS ${marker}`);
    }
  });

  it('rejects an unexpected owner on a marked disposable database', async () => {
    const scenario = await createDisposableScenario('seed_guard_owner');
    const other = await scenario('bootstrap');
    try {
      const { database, runId } = disposableFixture();
      const name = `${database}_seed_guard_owner`;
      await other.query(`ALTER DATABASE ${other.escapeIdentifier(name)} OWNER TO phase1a_bootstrap`);
      await expectRejectedWithoutWrites(() => verifyDisposableSeedConnection(other, { database: name, runId }),
        /unexpected authorization context/i, other);
    } finally {
      await other.end();
    }
  });

  it('rejects a wrong TLS certificate in the shared fixture connector and seed before SQL', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'phase1a-seed-ca-'));
    try {
      const cert = join(directory, 'unrelated.crt');
      const openssl = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
        '-subj', '/CN=localhost', '-keyout', join(directory, 'unrelated.key'), '-out', cert],
      { stdio: 'ignore', timeout: 10000 });
      expect(openssl.status).toBe(0);
      const query = jest.spyOn(Client.prototype, 'query');
      try {
        await withEnvironment('PHASE1A_TLS_CA', readFileSync(cert, 'utf8'), async () => {
          for (const role of ['bootstrap', 'migration', 'app'] as const) {
            await expect(connectDisposable(role)).rejects.toThrow(`Could not verify disposable ${role} connection`);
          }
          await expect(seedDisposableDatabase()).rejects.toThrow(/could not open its fixture connection/i);
          expect(query.mock.calls.length).toBe(0);
        });
      } finally {
        query.mockRestore();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects an effective role that differs from the authenticated seed role', async () => {
    // PostgreSQL accepts this startup option while the authenticated session user stays the bootstrap login.
    await withEnvironment('PGOPTIONS', '-c role=phase1a_migrator', () =>
      expectRejectedWithoutWrites(seedDisposableDatabase, /unexpected database role/i));
  });

  it('rejects dotenv override and config path attempts before opening any connection', async () => {
    await withEnvironment('DOTENV_CONFIG_OVERRIDE', 'true', () => expectRejectedBeforeConnecting(/dotenv/i));
    await withEnvironment('DOTENV_CONFIG_PATH', 'unused-seed-fixture-config', () =>
      expectRejectedBeforeConnecting(/dotenv/i));
  });

  it('rejects connection configuration changes after live fixture verification', async () => {
    const expected = disposableSeedContext();
    await verifyDisposableSeedConnection(admin, expected);
    const bootstrap = new URL(expected.bootstrapUrl);
    bootstrap.password = 'unused-local-connection-canary';
    await withEnvironment('PHASE1A_BOOTSTRAP_URL', bootstrap.href, () =>
      expectRejectedBeforeConnecting(/connection settings changed/i, () => seedDisposableDatabase(expected)));
  });

  it('blocks the previous dotenv override from retargeting the seed CLI to a writable database', async () => {
    const scenario = await createDisposableScenario('seed_guard_previous');
    const migrator = await scenario('migration');
    try {
      await runMigrations(migrator, { connectionMode: 'direct' });
    } finally {
      await migrator.end();
    }

    const other = await scenario('bootstrap');
    const directory = mkdtempSync(join(tmpdir(), 'phase1a-seed-override-'));
    try {
      const originalState = await seedState(other);
      const { rows: [before] } = await other.query<{ canWrite: boolean; plans: number }>(`
        SELECT has_table_privilege('app.plans', 'INSERT') AND has_table_privilege('app.plans', 'UPDATE') AS "canWrite",
               (SELECT count(*)::int FROM app.plans) AS plans`);
      expect(before).toEqual({ canWrite: true, plans: 0 });
      const fixture = disposableFixture();
      const previousTarget = new URL(fixture.bootstrapUrl);
      previousTarget.pathname = `/${fixture.database}_seed_guard_previous`;
      const dotenvPath = join(directory, 'synthetic.env');
      writeFileSync(dotenvPath, `MIGRATION_DATABASE_URL=${previousTarget.href}\n`, { mode: 0o600 });
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const name of Object.keys(env)) {
        if (name.startsWith('DOTENV_') || name === 'NODE_OPTIONS') delete env[name];
      }
      Object.assign(env, {
        DOTENV_CONFIG_PATH: dotenvPath, DOTENV_CONFIG_OVERRIDE: 'true', DOTENV_CONFIG_QUIET: 'true',
        SYNTHETIC_SEED_TARGET: previousTarget.href,
      });
      // Reproduce the old connection selection without executing any old seed writes.
      const previous = spawnSync(process.execPath, ['-r', require.resolve('dotenv/config'), '-e',
        'process.exitCode = process.env.MIGRATION_DATABASE_URL === process.env.SYNTHETIC_SEED_TARGET ? 0 : 1'],
      { cwd: directory, env, stdio: 'ignore', timeout: 10000 });
      expect(previous.status).toBe(0);

      const backend = resolve(__dirname, '../..');
      const current = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register'),
        join(backend, 'Database/Seeds/Seed_Three_Tenants.ts')], { cwd: backend, env, encoding: 'utf8', timeout: 10000 });
      expect(current.status).toBe(1);
      expect(current.stderr.includes('Disposable seed refuses dotenv overrides or file paths')).toBe(true);
      const { rows: [after] } = await other.query<{ plans: number }>('SELECT count(*)::int AS plans FROM app.plans');
      expect(after?.plans).toBe(0);
      expect(await seedState(other)).toEqual(originalState);
    } finally {
      await other.end();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
