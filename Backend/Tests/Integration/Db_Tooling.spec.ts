import { once } from 'events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client, type QueryResult } from 'pg';
import { migrationEndpoint } from '../../Database/Scripts/Db_Env';
import { MIGRATION_LOCK_KEY, ORIGINAL_MIGRATION_FILES, runMigrations as runSessionMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';

const baseline = join(__dirname, '../../Database/Migrations');
const legacyFiles = ORIGINAL_MIGRATION_FILES;
const nextFile = '202611240001_Test_Migration.sql';
const laterFile = '202611240002_Test_Later.sql';
const boundarySql = 'CREATE TABLE app.boundary_fixture (id int); INSERT INTO app.boundary_fixture VALUES (1);';
let originalMigrations: string;

function runMigrations(client: Client, options: Omit<Parameters<typeof runSessionMigrations>[1], 'connectionMode'> = {}) {
  return runSessionMigrations(client, { connectionMode: 'direct', migrationsDir: originalMigrations, ...options });
}

function copyMigrations(): string {
  const directory = mkdtempSync(join(tmpdir(), 'phase1a-migrations-'));
  for (const file of legacyFiles) {
    copyFileSync(join(baseline, file), join(directory, file));
  }
  return directory;
}

function history(client: Client) {
  return client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM app.schema_migrations ORDER BY name');
}

async function expectNoLedgerAccess(app: Client): Promise<void> {
  await expect(app.query('SELECT name FROM app.schema_migrations')).rejects.toMatchObject({ code: '42501' });
  await expect(app.query("UPDATE app.schema_migrations SET checksum = ''")).rejects.toMatchObject({ code: '42501' });
}

type Query = (sql: string, values?: unknown[]) => Promise<QueryResult>;
type Scenario = Awaited<ReturnType<typeof createDisposableScenario>>;

function interceptQuery(client: Client, intercept: (query: Query, sql: string, values?: unknown[]) => Promise<QueryResult>) {
  const query: Query = client.query.bind(client);
  return jest.spyOn(client, 'query').mockImplementation(
    ((sql: string, values?: unknown[]) => intercept(query, sql, values)) as Client['query'],
  );
}

function recordsPendingMigration(sql: string, values?: unknown[]): boolean {
  return /^\s*INSERT INTO app\.schema_migrations\b/i.test(sql) && values?.[0] === nextFile;
}

async function withPendingMigration(
  scenario: string,
  run: (migration: Client, connect: Scenario, directory: string) => Promise<void>,
): Promise<void> {
  const connect = await createDisposableScenario(scenario);
  const migration = await connect('migration');
  const directory = copyMigrations();
  try {
    await runMigrations(migration, { migrationsDir: directory });
    writeFileSync(join(directory, nextFile), boundarySql);
    await run(migration, connect, directory);
  } finally {
    await migration.end();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function expectPendingNotApplied(client: Client): Promise<void> {
  expect((await history(client)).rows.map((row) => row.name)).toEqual(legacyFiles);
  const { rows: [relation] } = await client.query("SELECT to_regclass('app.boundary_fixture') AS pending");
  expect(relation.pending).toBeNull();
}

describe('migration runner on disposable PostgreSQL', () => {
  beforeAll(() => {
    originalMigrations = copyMigrations();
  });

  afterAll(() => {
    rmSync(originalMigrations, { recursive: true, force: true });
  });

  it('protects the ledger at the 0003 commit even when the next file fails', async () => {
    const connect = await createDisposableScenario('failed_file');
    const migration = await connect('migration');
    const app = await connect('app');
    const directory = copyMigrations();
    try {
      writeFileSync(join(directory, nextFile), 'CREATE TABLE app.failed_fixture (id int); SELECT 1 / 0;');
      const events: string[] = [];
      await expect(runMigrations(migration, {
        migrationsDir: directory,
        onApplied: async (name) => {
          events.push(name);
          await expectNoLedgerAccess(app);
        },
      })).rejects.toThrow(`Migration ${nextFile} failed`);
      expect(events).toEqual(legacyFiles);
      expect((await history(migration)).rows.map((row) => row.name)).toEqual(legacyFiles);
      const { rows: [relations] } = await migration.query("SELECT to_regclass('app.failed_fixture') AS failed");
      expect(relations.failed).toBeNull();
      await expectNoLedgerAccess(app);
      await expect(app.query('SELECT id FROM app.tenants')).resolves.toMatchObject({ rowCount: 0 });

      writeFileSync(join(directory, nextFile), 'CREATE TABLE app.fixed_fixture (id int);');
      await runMigrations(migration, { migrationsDir: directory });
      expect((await history(migration)).rows.map((row) => row.name)).toEqual([...legacyFiles, nextFile]);
      const rerun: string[] = [];
      await runMigrations(migration, { migrationsDir: directory, onApplied: (name) => { rerun.push(name); } });
      expect(rerun).toEqual([]);
    } finally {
      await Promise.all([migration.end(), app.end()]);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('repairs creator defaults and independent column grants while upgrading the legacy ledger', async () => {
    const connect = await createDisposableScenario('legacy_upgrade');
    const migration = await connect('migration');
    const app = await connect('app');
    try {
      await migration.query('CREATE SCHEMA app');
      await migration.query('ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT SELECT ON TABLES TO app_rw');
      await migration.query(`CREATE TABLE app.schema_migrations (
        name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
      )`);
      for (const file of legacyFiles) {
        await migration.query(readFileSync(join(baseline, file), 'utf8'));
        await migration.query('INSERT INTO app.schema_migrations (name) VALUES ($1)', [file]);
      }
      await migration.query('REVOKE ALL ON app.schema_migrations FROM app_rw');
      await migration.query('GRANT SELECT (name) ON app.schema_migrations TO PUBLIC');
      await expect(app.query('SELECT name FROM app.schema_migrations')).resolves.toMatchObject({ rowCount: 3 });
      await runMigrations(migration);
      await expectNoLedgerAccess(app);
      const { rows } = await history(migration);
      expect(rows.map((row) => row.name)).toEqual(legacyFiles);
      expect(rows.every((row) => /^[0-9a-f]{64}$/.test(row.checksum))).toBe(true);
      await expect(app.query('SELECT id FROM app.tenants')).resolves.toMatchObject({ rowCount: 0 });
    } finally {
      await Promise.all([migration.end(), app.end()]);
    }
  });

  it('serializes competing runners on a database-scoped session lock and recovers after release', async () => {
    const connect = await createDisposableScenario('contention');
    const holder = await connect('migration');
    const contended = await connect('migration');
    const runner = await connect('migration');
    try {
      await holder.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
      await expect(runMigrations(contended, { lockTimeoutMs: 250 })).rejects.toThrow(/timed out .*migration lock/i);
      // The timed-out contender may be closed if the server could not confirm the lock attempt.
      const {
        rows: [result],
      } = await holder.query("SELECT to_regclass('app.schema_migrations') AS ledger");
      expect(result.ledger).toBeNull();
      await holder.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]);
      const applied: string[] = [];
      const onApplied = (name: string) => {
        applied.push(name);
      };
      await Promise.all([runMigrations(holder, { onApplied }), runMigrations(runner, { onApplied })]);
      expect(applied).toEqual(legacyFiles);
      expect((await history(runner)).rows.map((row) => row.name)).toEqual(legacyFiles);
    } finally {
      await Promise.all([holder.end(), contended.end(), runner.end()]);
    }
  });

  it('refuses known transaction pooling before issuing any query', async () => {
    const transactionPort = 'postgresql://phase1a.pooler.supabase.com:6543/test';
    expect(() => migrationEndpoint(transactionPort, 'session')).toThrow(/session pooler on port 5432/i);
    expect(() => migrationEndpoint('postgresql://127.0.0.1/test?pool_mode=transaction', 'direct')).toThrow(/pooling is unsupported/i);
    expect(() => migrationEndpoint('postgresql://127.0.0.1/test?pooling_mode=statement', 'session')).toThrow(/pooling is unsupported/i);
    expect(() => migrationEndpoint('postgresql://127.0.0.1/test?pgbouncer=true', 'direct')).toThrow(/pooling is unsupported/i);
    expect(() => migrationEndpoint('postgresql://127.0.0.1/test', undefined)).toThrow(/MIGRATION_CONNECTION_MODE/);
    expect(migrationEndpoint('postgresql://phase1a.pooler.supabase.com:5432/test', 'session')).toBe('session');
    // Inspect connection parameters only. This client is never connected.
    const client = new Client(transactionPort);
    const query = jest.spyOn(client, 'query');
    await expect(runSessionMigrations(client, { connectionMode: 'session' })).rejects.toThrow(/session pooler/i);
    expect(query).not.toHaveBeenCalled();
  });

  it('never acquires a lock on a backend substituted after initial verification', async () => {
    const connect = await createDisposableScenario('before_lock_switch');
    const original = await connect('migration');
    const replacement = await connect('migration');
    const observer = await connect('migration');
    const statements: string[] = [];
    const queries = interceptQuery(original, (query, sql, values) => {
      statements.push(sql.trim());
      return sql.includes('pg_try_advisory_lock') ? replacement.query(sql, values) : query(sql, values);
    });
    try {
      await expect(runMigrations(original)).rejects.toThrow(/migration database session changed/i);
      expect(statements).toHaveLength(2);
      expect(statements.some((sql) => sql === 'BEGIN')).toBe(false);
      const { rows } = await observer.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [MIGRATION_LOCK_KEY]);
      expect(rows).toEqual([{ acquired: true }]);
    } finally {
      queries.mockRestore();
      await Promise.all([original.end(), replacement.end(), observer.end()]);
    }
  });

  it('closes the owning backend when a lock acquisition acknowledgement stalls', async () => {
    const connect = await createDisposableScenario('lock_acquire_timeout');
    const migration = await connect('migration');
    const ended = once(migration, 'end');
    let acquired = false;
    let began = false;
    const queries = interceptQuery(migration, async (query, sql, values) => {
      if (sql === 'BEGIN') began = true;
      const result = await query(sql, values);
      if (!sql.includes('pg_try_advisory_lock')) return result;
      acquired = result.rows[0]?.acquired === true;
      return new Promise<QueryResult>(() => undefined);
    });
    try {
      await expect(runMigrations(migration, { lockTimeoutMs: 250 })).rejects.toThrow(/timed out acquiring the migration lock/i);
      await ended;
      expect(acquired).toBe(true);
      expect(began).toBe(false);
      const retry = await connect('migration');
      try {
        expect((await retry.query("SELECT to_regnamespace('app') AS schema")).rows).toEqual([{ schema: null }]);
        await runMigrations(retry);
        expect((await history(retry)).rows.map((row) => row.name)).toEqual(legacyFiles);
      } finally {
        await retry.end();
      }
    } finally {
      queries.mockRestore();
      await migration.end();
    }
  });

  it('discards a stalled affinity check before any protected SQL or commit', async () => {
    const connect = await createDisposableScenario('lock_verify_timeout');
    const migration = await connect('migration');
    const ended = once(migration, 'end');
    const statements: string[] = [];
    const queries = interceptQuery(migration, (query, sql, values) => {
      statements.push(sql.trim());
      return sql.includes('AS lock_held') ? new Promise<QueryResult>(() => undefined) : query(sql, values);
    });
    try {
      await expect(runMigrations(migration, { sessionTimeoutMs: 250 })).rejects.toThrow(/timed out verifying the migration advisory lock/i);
      await ended;
      expect(statements).toHaveLength(4);
      expect(statements[2]).toBe('BEGIN');
      expect(statements[3]).toContain('AS lock_held');
      const observer = await connect('migration');
      try {
        expect((await observer.query("SELECT to_regnamespace('app') AS schema")).rows).toEqual([{ schema: null }]);
      } finally {
        await observer.end();
      }
    } finally {
      queries.mockRestore();
      await migration.end();
    }
  });

  it('closes the session on a stalled lock release and preserves confirmed migration commits', async () => {
    const connect = await createDisposableScenario('lock_release_timeout');
    const migration = await connect('migration');
    const ended = once(migration, 'end');
    const applied: string[] = [];
    const queries = interceptQuery(migration, (query, sql, values) => sql.includes('pg_catalog.pg_advisory_unlock(')
      ? new Promise<QueryResult>(() => undefined) : query(sql, values));
    try {
      await expect(runMigrations(migration, { sessionTimeoutMs: 250, onApplied: (name) => { applied.push(name); } }))
        .rejects.toThrow(/timed out releasing the migration advisory lock/i);
      await ended;
      expect(applied).toEqual(legacyFiles);
      const retry = await connect('migration');
      try {
        const repeated: string[] = [];
        await runMigrations(retry, { onApplied: (name) => { repeated.push(name); } });
        expect(repeated).toEqual([]);
        expect((await history(retry)).rows.map((row) => row.name)).toEqual(legacyFiles);
      } finally {
        await retry.end();
      }
    } finally {
      queries.mockRestore();
      await migration.end();
    }
  });

  it('rejects a change of database session before preparing the migration ledger', async () => {
    const connect = await createDisposableScenario('session_switch');
    const original = await connect('migration');
    const replacement = await connect('migration');
    let switched = false;
    const originalStatements: string[] = [];
    const replacementStatements: string[] = [];
    const getOriginalStatus = original.getTransactionStatus.bind(original);
    const status = jest.spyOn(original, 'getTransactionStatus').mockImplementation(
      () => switched ? replacement.getTransactionStatus() : getOriginalStatus(),
    );
    const queries = interceptQuery(original, (query, sql, values) => {
      if (/^\s*BEGIN\b/i.test(sql)) switched = true;
      (switched ? replacementStatements : originalStatements).push(sql.trim());
      return switched ? replacement.query(sql, values) : query(sql, values);
    });
    try {
      await expect(runMigrations(original)).rejects.toThrow(/migration database session changed/i);
      expect(originalStatements).toEqual([
        expect.stringMatching(/^SELECT pg_catalog\.pg_backend_pid\(\) AS pid[\s\S]*FROM pg_catalog\.pg_stat_activity/),
        expect.stringMatching(/^WITH backend AS \([\s\S]*CASE WHEN pid = \$2::integer[\s\S]*pg_catalog\.pg_try_advisory_lock\(\$1::bigint\)[\s\S]*AS acquired\s+FROM backend$/),
      ]);
      expect(replacementStatements).toEqual([
        'BEGIN', expect.stringMatching(/^WITH backend AS \([\s\S]*AS lock_held FROM backend$/),
        'ROLLBACK', expect.stringMatching(/^WITH backend AS \([\s\S]*CASE WHEN pid = \$2::integer[\s\S]*AS released\s+FROM backend$/),
      ]);
      expect([...originalStatements, ...replacementStatements].every((sql) => !sql.includes(';'))).toBe(true);
      const { rows } = await replacement.query("SELECT to_regnamespace('app') AS schema, to_regclass('app.schema_migrations') AS ledger");
      expect(rows).toEqual([{ schema: null, ledger: null }]);
    } finally {
      queries.mockRestore();
      status.mockRestore();
      await Promise.all([original.end(), replacement.end()]);
    }
  });

  it('rolls back the migration and ledger entry when the advisory lock is lost before commit', async () => {
    await withPendingMigration('lock_lost', async (migration, connect, directory) => {
      let released = false;
      let triedToCommit = false;
      const queries = interceptQuery(migration, async (query, sql, values) => {
        if (released && /^\s*COMMIT\b/i.test(sql)) triedToCommit = true;
        const result = await query(sql, values);
        if (recordsPendingMigration(sql, values)) {
          await query('SELECT pg_advisory_unlock_all()');
          released = true;
        }
        return result;
      });
      try {
        await expect(runMigrations(migration, { migrationsDir: directory }))
          .rejects.toThrow(/migration advisory lock is no longer held/i);
        expect(released).toBe(true);
        expect(triedToCommit).toBe(false);
      } finally {
        queries.mockRestore();
      }
      const verifier = await connect('migration');
      try {
        await expectPendingNotApplied(verifier);
      } finally {
        await verifier.end();
      }
    });
  });

  it('leaves an interrupted pre-commit migration pending for a fresh connection', async () => {
    await withPendingMigration('precommit_disconnect', async (migration, connect, directory) => {
      let disconnected = false;
      let triedToCommit = false;
      const queries = interceptQuery(migration, async (query, sql, values) => {
        if (disconnected && /^\s*COMMIT\b/i.test(sql)) triedToCommit = true;
        const result = await query(sql, values);
        if (recordsPendingMigration(sql, values)) {
          await migration.end();
          disconnected = true;
        }
        return result;
      });
      try {
        await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/migration/i);
        expect(disconnected).toBe(true);
        expect(triedToCommit).toBe(false);
      } finally {
        queries.mockRestore();
      }

      const retry = await connect('migration');
      try {
        await expectPendingNotApplied(retry);
        await runMigrations(retry, { migrationsDir: directory });
        expect((await history(retry)).rows.map((row) => row.name)).toEqual([...legacyFiles, nextFile]);
        expect((await retry.query('SELECT id FROM app.boundary_fixture')).rows).toEqual([{ id: 1 }]);
      } finally {
        await retry.end();
      }
    });
  });

  it('resolves an ambiguous COMMIT by checking the ledger on a fresh connection', async () => {
    await withPendingMigration('ambiguous_commit', async (migration, connect, directory) => {
      const privateDetail = 'synthetic private driver diagnostic';
      const reported: string[] = [];
      let recordWritten = false;
      let committed = false;
      const queries = interceptQuery(migration, async (query, sql, values) => {
        const result = await query(sql, values);
        if (recordsPendingMigration(sql, values)) recordWritten = true;
        if (recordWritten && /^\s*COMMIT\b/i.test(sql)) {
          committed = result.command === 'COMMIT';
          await migration.end();
          throw Object.assign(new Error(privateDetail), { code: '08006' });
        }
        return result;
      });
      try {
        const attempt = runMigrations(migration, {
          migrationsDir: directory, onApplied: (name) => { reported.push(name); },
        });
        await expect(attempt).rejects.toThrow(/could not confirm the migration commit.*verify the ledger on a fresh connection/i);
        await expect(attempt).rejects.not.toThrow(privateDetail);
        expect(committed).toBe(true);
        expect(reported).toEqual([]);
      } finally {
        queries.mockRestore();
      }

      const retry = await connect('migration');
      try {
        const recovered: string[] = [];
        await runMigrations(retry, { migrationsDir: directory, onApplied: (name) => { recovered.push(name); } });
        expect(recovered).toEqual([]);
        expect((await history(retry)).rows.map((row) => row.name)).toEqual([...legacyFiles, nextFile]);
        expect((await retry.query('SELECT id FROM app.boundary_fixture')).rows).toEqual([{ id: 1 }]);
      } finally {
        await retry.end();
      }
    });
  });

  it('rejects edited or missing applied SQL before applying the next migration', async () => {
    const connect = await createDisposableScenario('drift');
    const migration = await connect('migration');
    const directory = copyMigrations();
    const original = 'CREATE TABLE app.drift_fixture (id int);';
    try {
      writeFileSync(join(directory, nextFile), original);
      await runMigrations(migration, { migrationsDir: directory });
      writeFileSync(join(directory, laterFile), 'CREATE TABLE app.later_fixture (id int);');
      writeFileSync(join(directory, nextFile), `${original}\n-- changed after apply`);
      await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/checksum mismatch/i);
      rmSync(join(directory, nextFile));
      await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/applied migration is missing/i);
      const { rows: [result] } = await migration.query("SELECT to_regclass('app.later_fixture') AS pending");
      expect(result.pending).toBeNull();
      expect((await history(migration)).rows.map((row) => row.name)).toEqual([...legacyFiles, nextFile]);
    } finally {
      await migration.end();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects a historical file changed on a fresh install', async () => {
    const connect = await createDisposableScenario('legacy_drift');
    const migration = await connect('migration');
    const directory = copyMigrations();
    try {
      writeFileSync(join(directory, legacyFiles[2]), `-- changed history\n${readFileSync(join(baseline, legacyFiles[2]), 'utf8')}`);
      await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/legacy migration checksum mismatch/i);
      const { rows: [result] } = await migration.query("SELECT to_regclass('app.schema_migrations') AS ledger");
      expect(result.ledger).toBeNull();
    } finally {
      await migration.end();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects a ledger with applied migration gaps', async () => {
    const connect = await createDisposableScenario('history_gap');
    const migration = await connect('migration');
    try {
      await migration.query('CREATE SCHEMA app');
      await migration.query('CREATE TABLE app.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      await migration.query('INSERT INTO app.schema_migrations (name) VALUES ($1)', [legacyFiles[1]]);
      await expect(runMigrations(migration)).rejects.toThrow(/not an ordered prefix/i);
      const { rows } = await migration.query('SELECT name FROM app.schema_migrations');
      expect(rows).toEqual([{ name: legacyFiles[1] }]);
    } finally {
      await migration.end();
    }
  });

  it('rejects a stored checksum that does not match the applied file', async () => {
    await withPendingMigration('bad_checksum', async (migration, _, directory) => {
      await migration.query('UPDATE app.schema_migrations SET checksum = $1 WHERE name = $2', ['0'.repeat(64), legacyFiles[0]]);
      const before = (await history(migration)).rows;

      await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/checksum mismatch/i);
      expect((await history(migration)).rows).toEqual(before);
      await expectPendingNotApplied(migration);
    });
  });

  it('rejects a ledger whose checksum constraint permits malformed values', async () => {
    await withPendingMigration('bad_checksum_constraint', async (migration, _, directory) => {
      await migration.query(`ALTER TABLE app.schema_migrations
        DROP CONSTRAINT schema_migrations_checksum_format,
        ADD CONSTRAINT schema_migrations_checksum_format CHECK (length(checksum) > 0)`);
      await migration.query('UPDATE app.schema_migrations SET checksum = $1 WHERE name = $2', ['invalid', legacyFiles[0]]);
      const before = (await history(migration)).rows;

      await expect(runMigrations(migration, { migrationsDir: directory }))
        .rejects.toThrow(/incompatible checksum format constraint/i);
      expect((await history(migration)).rows).toEqual(before);
      await expectPendingNotApplied(migration);
    });
  });

  it('rejects a ledger primary key with additional columns', async () => {
    await withPendingMigration('bad_ledger_primary_key', async (migration, _, directory) => {
      await migration.query(`ALTER TABLE app.schema_migrations
        DROP CONSTRAINT schema_migrations_pkey,
        ADD PRIMARY KEY (name, applied_at)`);
      const before = (await history(migration)).rows;

      await expect(runMigrations(migration, { migrationsDir: directory }))
        .rejects.toThrow(/migration ledger must have a valid primary key on name/i);
      expect((await history(migration)).rows).toEqual(before);
      await expectPendingNotApplied(migration);
    });
  });

  it('rejects an application actor before it can create a migration ledger', async () => {
    const connect = await createDisposableScenario('application_actor');
    const migration = await connect('migration');
    const app = await connect('app');
    try {
      await migration.query('CREATE SCHEMA app; GRANT USAGE, CREATE ON SCHEMA app TO app_rw');
      const { rows: [privilege] } = await app.query("SELECT has_schema_privilege('app', 'CREATE') AS can_create");
      expect(privilege.can_create).toBe(true);

      await expect(runMigrations(app)).rejects.toThrow(/an application role cannot run database migrations/i);
      const { rows: [relation] } = await migration.query("SELECT to_regclass('app.schema_migrations') AS ledger");
      expect(relation.ledger).toBeNull();
    } finally {
      await Promise.all([migration.end(), app.end()]);
    }
  });

  it('rejects an existing ledger owned by a role outside the current approval', async () => {
    await withPendingMigration('unapproved_owner', async (migration, connect, directory) => {
      const bootstrap = await connect('bootstrap');
      try {
        await expect(runMigrations(bootstrap, { migrationsDir: directory }))
          .rejects.toThrow(/migration ledger owner does not match the approved owner/i);
        await expectPendingNotApplied(migration);
      } finally {
        await bootstrap.end();
      }
    });
  });

  it('rejects indirect ledger ownership reachable through an application role', async () => {
    await withPendingMigration('ledger_owner_membership', async (migration, connect, directory) => {
      const bootstrap = await connect('bootstrap');
      try {
        await bootstrap.query('GRANT phase1a_migrator TO anon WITH INHERIT FALSE, SET TRUE');
        try {
          await expect(runMigrations(migration, { migrationsDir: directory }))
            .rejects.toThrow(/application role has effective access to the migration ledger/i);
          await expectPendingNotApplied(migration);
        } finally {
          await bootstrap.query('REVOKE phase1a_migrator FROM anon');
        }
      } finally {
        await bootstrap.end();
      }
    });
  });

  it('resumes after an interruption immediately after commit without applying the file twice', async () => {
    const connect = await createDisposableScenario('commit_recovery');
    const migration = await connect('migration');
    const directory = copyMigrations();
    try {
      writeFileSync(join(directory, nextFile), 'CREATE TABLE app.commit_fixture (id int); INSERT INTO app.commit_fixture VALUES (1);');
      await expect(runMigrations(migration, {
        migrationsDir: directory,
        onApplied: (name) => {
          if (name === nextFile) throw new Error('Synthetic interruption after commit');
        },
      })).rejects.toThrow('Synthetic interruption after commit');
    } finally {
      await migration.end();
    }
    const retry = await connect('migration');
    try {
      await runMigrations(retry, { migrationsDir: directory });
      expect((await history(retry)).rows.map((row) => row.name)).toEqual([...legacyFiles, nextFile]);
      expect((await retry.query('SELECT id FROM app.commit_fixture')).rows).toEqual([{ id: 1 }]);
    } finally {
      await retry.end();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    ['checksum', "UPDATE app.schema_migrations SET checksum = repeat('0', 64)"],
    ['identical', 'UPDATE app.schema_migrations SET checksum = checksum'],
    ['timestamp', "UPDATE app.schema_migrations SET applied_at = applied_at + interval '1 microsecond'"],
    ['deletion', 'DELETE FROM app.schema_migrations'],
  ])('rolls back migration SQL that causes historical ledger %s', async (scenario, change) => {
    await withPendingMigration(`history_sql_${scenario}`, async (migration, _, directory) => {
      const snapshot = 'SELECT name, checksum, applied_at::text FROM app.schema_migrations ORDER BY name';
      const before = (await migration.query(snapshot)).rows;
      writeFileSync(join(directory, nextFile), `${boundarySql}\n${change} WHERE name = '${legacyFiles[0]}';`);

      await expect(runMigrations(migration, { migrationsDir: directory }))
        .rejects.toThrow(/applied migration history changed during this run/i);
      expect((await migration.query(snapshot)).rows).toEqual(before);
      await expectPendingNotApplied(migration);
    });
  });

  it('checks ledger history after deferred migration triggers have fired', async () => {
    await withPendingMigration('ledger_deferred_trigger', async (migration, _, directory) => {
      const before = (await history(migration)).rows;
      writeFileSync(join(directory, nextFile), `
        CREATE TABLE app.boundary_fixture (id int);
        CREATE FUNCTION app.ledger_fixture_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            DELETE FROM app.schema_migrations WHERE name = '${legacyFiles[0]}';
            RETURN NEW;
          END;
        $$;
        CREATE CONSTRAINT TRIGGER ledger_fixture_trigger AFTER INSERT ON app.boundary_fixture
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.ledger_fixture_trigger();
        INSERT INTO app.boundary_fixture VALUES (1);
      `);
      await expect(runMigrations(migration, { migrationsDir: directory }))
        .rejects.toThrow(/applied migration history changed during this run/i);
      expect((await history(migration)).rows).toEqual(before);
      await expectPendingNotApplied(migration);
    });
  });

  it.each([
    ['checksum', "UPDATE app.schema_migrations SET checksum = repeat('0', 64) WHERE name = $1"],
    ['deletion', 'DELETE FROM app.schema_migrations WHERE name = $1'],
  ])('stops before the next file after a committed ledger %s between files', async (scenario, change) => {
    await withPendingMigration(`history_gap_${scenario}`, async (migration, connect, directory) => {
      const peer = await connect('migration');
      const statements = jest.spyOn(migration, 'query');
      const laterSql = 'CREATE TABLE app.later_fixture (id int);';
      const applied: string[] = [];
      try {
        await peer.query("SET lock_timeout = '2s'");
        writeFileSync(join(directory, laterFile), laterSql);
        await expect(runMigrations(migration, {
          migrationsDir: directory,
          onApplied: async (name) => {
            applied.push(name);
            if (name === nextFile) {
              const result = await peer.query(change, [nextFile]);
              expect(result.rowCount).toBe(1);
            }
          },
        })).rejects.toThrow(/applied migration history changed during this run/i);
        expect(applied).toEqual([nextFile]);
        expect(statements.mock.calls.some(([sql]) => sql === laterSql)).toBe(false);
        expect((await migration.query('SELECT id FROM app.boundary_fixture')).rows).toEqual([{ id: 1 }]);
        expect((await history(migration)).rows.some((row) => row.name === laterFile)).toBe(false);
      } finally {
        statements.mockRestore();
        await peer.end();
      }
    });
  });

  it('rejects top-level transaction control before running a migration batch', async () => {
    const connect = await createDisposableScenario('commit_guard');
    const migration = await connect('migration');
    const directory = copyMigrations();
    try {
      writeFileSync(join(directory, nextFile), `
        SELECT 'COMMIT'; DO $$ BEGIN PERFORM 1; END $$;
        /* comment /* nested */ */ COMMIT;
        GRANT SELECT ON app.schema_migrations TO app_rw;
      `);
      await expect(runMigrations(migration, { migrationsDir: directory })).rejects.toThrow(/transaction control/i);
      const { rows: [result] } = await migration.query("SELECT to_regclass('app.schema_migrations') AS ledger");
      expect(result.ledger).toBeNull();
    } finally {
      await migration.end();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
