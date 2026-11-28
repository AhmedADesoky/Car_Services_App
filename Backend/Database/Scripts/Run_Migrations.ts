import { createHash } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { Client } from 'pg';
import {
  assertMigrationConnectionMode, migrationConfig, migrationEndpoint, Migration_Connection_Error, type Migration_Connection_Mode,
} from './Db_Env';
import { assertTransactionalSql } from './Migration_Sql';

const MIGRATIONS_DIR = join(__dirname, '..', 'Migrations');
const MIGRATION_FILENAME = /^\d{12}_[A-Za-z0-9]+_[A-Za-z0-9_]+\.sql$/;
const PLATFORM_ADMIN_MIGRATION = '202611241000_Platform_Admin.sql';
const UPSTREAM_SOURCE_COMMIT = 'c08c44f8583d100c57bb83bbb4400769a4d6a0d7';
const UPSTREAM_MIGRATION_FILES = [
  '0004_Security_Hardening.sql', PLATFORM_ADMIN_MIGRATION,
  '202611241200_Platform_Counts_Fix.sql', '202611250900_Station_Identity.sql',
];
const CHECKSUM_PATTERN = /^[a-f0-9]{64}$/;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_POLL_MS = 100;
const SESSION_TIMEOUT_MS = 5_000;
const CHECKSUM_CONSTRAINT = 'schema_migrations_checksum_format';
const CHECKSUM_EXPRESSION = "checksum ~ '^[0-9a-f]{64}$'::text";
const APPLICATION_ROLES = ['app_rw', 'anon', 'authenticated', 'platform_rw', 'usage_rw', 'app_metrics_reader'];
const activeClients = new WeakSet<Client>();
const unverifiedClients = new WeakSet<Client>();

// A fixed, database-scoped advisory lock key for the migration session.
export const MIGRATION_LOCK_KEY = '4855287576076176743';
export const ORIGINAL_MIGRATION_FILES = Object.freeze([
  '0001_Platform_Tables.sql', '0002_Identity_Tables.sql', '0003_App_Role_Grants.sql',
]);

interface Migration_Options {
  connectionMode: Migration_Connection_Mode;
  migrationsDir?: string;
  lockTimeoutMs?: number;
  sessionTimeoutMs?: number;
  approvedExistingLedgerOwner?: string;
  onApplied?: (name: string) => void | Promise<void>;
}

interface Migration_File {
  name: string;
  sql: string;
  checksum: string;
  source: 'legacy' | 'upstream' | 'new';
}

interface Migration_Backend {
  pid: number;
  database_name: string;
  backend_started: string;
  login_role: string;
  effective_role: string;
}

interface Migration_Session extends Migration_Backend {
  timeoutMs: number;
}

class Migration_Error extends Error {}

function databaseFailure(message: string, error: unknown): Migration_Error {
  const code = (error as { code?: unknown } | null)?.code;
  const sqlstate = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? ` (SQLSTATE ${code})` : '';
  return new Migration_Error(`${message}${sqlstate}`);
}

function loadMigrations(directory: string): Map<string, Migration_File> {
  const baseline = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'Legacy_Checksums.json'), 'utf8'),
  ) as Record<string, string>;
  const legacyChecksums = new Map(Object.entries(baseline));
  if (legacyChecksums.size !== ORIGINAL_MIGRATION_FILES.length ||
      ORIGINAL_MIGRATION_FILES.some((name) => !CHECKSUM_PATTERN.test(legacyChecksums.get(name) ?? ''))) {
    throw new Migration_Error('The original migration checksum manifest is incomplete or invalid');
  }
  const upstream = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'Upstream_Checksums.json'), 'utf8'),
  ) as { sourceCommit: string; files: Record<string, string> };
  const upstreamChecksums = new Map(Object.entries(upstream.files));
  if (upstream.sourceCommit !== UPSTREAM_SOURCE_COMMIT || upstreamChecksums.size !== UPSTREAM_MIGRATION_FILES.length ||
      UPSTREAM_MIGRATION_FILES.some((name) => !CHECKSUM_PATTERN.test(upstreamChecksums.get(name) ?? ''))) {
    throw new Migration_Error('The upstream migration checksum manifest is incomplete or invalid');
  }
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql')).sort();
  const migrations = new Map<string, Migration_File>();
  for (const name of files) {
    const legacyChecksum = legacyChecksums.get(name);
    const upstreamChecksum = upstreamChecksums.get(name);
    const expectedChecksum = legacyChecksum ?? upstreamChecksum;
    if (!expectedChecksum && !MIGRATION_FILENAME.test(name)) {
      throw new Migration_Error('Migration filenames must follow YYYYMMDDHHMM_<Module>_<What>.sql');
    }
    // Hash the executed source so Windows LF/CRLF checkout differences do not change migration history.
    const sql = readFileSync(join(directory, name), 'utf8').replace(/\r\n/g, '\n');
    const checksum = createHash('sha256').update(sql).digest('hex');
    if (expectedChecksum && expectedChecksum !== checksum) {
      throw new Migration_Error(`${legacyChecksum ? 'Legacy' : 'Upstream'} migration checksum mismatch for ${name}`);
    }
    try {
      assertTransactionalSql(sql);
    } catch {
      throw new Migration_Error(`Migration ${name} contains transaction control or unsupported SQL syntax`);
    }
    const source = legacyChecksum ? 'legacy' : upstreamChecksum ? 'upstream' : 'new';
    migrations.set(name, { name, sql, checksum, source });
  }
  for (const name of legacyChecksums.keys()) {
    if (!migrations.has(name)) throw new Migration_Error(`Required legacy migration is missing: ${name}`);
  }
  if (resolve(directory) === MIGRATIONS_DIR) {
    for (const name of upstreamChecksums.keys()) {
      if (!migrations.has(name)) throw new Migration_Error(`Required upstream migration is missing: ${name}`);
    }
  }
  return migrations;
}

const BACKEND_SQL = `SELECT pg_catalog.pg_backend_pid() AS pid, pg_catalog.current_database()::text AS database_name,
  EXTRACT(EPOCH FROM backend_start)::text AS backend_started, session_user::text AS login_role,
  current_user::text AS effective_role
  FROM pg_catalog.pg_stat_activity WHERE pid = pg_catalog.pg_backend_pid()`;

const MATCHES_BACKEND = `pid = $2::integer AND database_name = $3 AND backend_started = $4
  AND login_role = $5 AND effective_role = $6`;

function backendParameters(session: Migration_Session): string[] {
  return [MIGRATION_LOCK_KEY, String(session.pid), session.database_name, session.backend_started,
    session.login_role, session.effective_role];
}

function discardClient(client: Client): void {
  if (unverifiedClients.has(client)) return;
  unverifiedClients.add(client);
  // For a non-pipelined pg Client, end() destroys the socket when a query is still active.
  void client.end().catch(() => undefined);
}

async function boundedSessionOperation<T>(client: Client, timeoutMs: number, label: string, query: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          discardClient(client);
          reject(new Migration_Error(`Timed out ${label}; use a fresh migration database connection`));
        }, timeoutMs);
      }),
      query(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function checkBackend(actual: Migration_Backend | undefined, expected: Migration_Session): void {
  if (!actual || actual.pid !== expected.pid || actual.database_name !== expected.database_name ||
      actual.backend_started !== expected.backend_started) {
    throw new Migration_Error('Migration database session changed');
  }
  if (actual.login_role !== expected.login_role || actual.effective_role !== expected.effective_role) {
    throw new Migration_Error('Migration database actor changed');
  }
}

async function verifyBackend(client: Client, timeoutMs: number): Promise<Migration_Session> {
  const { rows: [backend] } = await boundedSessionOperation(client, timeoutMs, 'verifying the migration database session',
    () => client.query<Migration_Backend>(BACKEND_SQL));
  if (!backend || backend.database_name !== client.database || !backend.backend_started) {
    throw new Migration_Error('Could not verify the migration database session');
  }
  if (APPLICATION_ROLES.includes(backend.login_role) || APPLICATION_ROLES.includes(backend.effective_role)) {
    throw new Migration_Error('An application role cannot run database migrations');
  }
  return { ...backend, timeoutMs };
}

async function acquireLock(client: Client, session: Migration_Session, timeoutMs: number): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (true) {
    try {
      const { rows: [actual] } = await boundedSessionOperation(client, Math.ceil(Math.max(1, deadline - performance.now())), 'acquiring the migration lock',
        () => client.query<Migration_Backend & { acquired: boolean }>(`
          WITH backend AS (${BACKEND_SQL})
          SELECT backend.*, CASE WHEN ${MATCHES_BACKEND}
            THEN pg_catalog.pg_try_advisory_lock($1::bigint) ELSE false END AS acquired
          FROM backend`, backendParameters(session)));
      checkBackend(actual, session);
      if (actual?.acquired) return;
    } catch (error) {
      // A missing or invalid reply cannot prove the server did not acquire the lock.
      discardClient(client);
      throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Migration_Error('Timed out waiting for the database migration lock');
    await delay(Math.min(remaining, LOCK_POLL_MS));
  }
}

async function assertAffinity(client: Client, expected: Migration_Session): Promise<void> {
  if (unverifiedClients.has(client)) throw new Migration_Error('Migration database connection was lost');
  if (client.getTransactionStatus() !== 'T') {
    throw new Migration_Error('The migration transaction is not active');
  }
  // PostgreSQL represents one bigint key in pg_locks as two unsigned halves and objsubid 1.
  const { rows: [actual] } = await boundedSessionOperation(client, expected.timeoutMs, 'verifying the migration advisory lock',
    () => client.query<Migration_Backend & { lock_held: boolean }>(`
    WITH backend AS (${BACKEND_SQL})
    SELECT backend.*,
           EXISTS (
             SELECT 1 FROM pg_catalog.pg_locks AS held
             JOIN pg_catalog.pg_database AS db ON db.oid = held.database
             WHERE held.locktype = 'advisory' AND held.granted AND held.mode = 'ExclusiveLock'
               AND held.pid = pg_catalog.pg_backend_pid() AND db.datname = pg_catalog.current_database()
               AND held.classid = ((($1::bigint >> 32) & 4294967295::bigint))::oid
               AND held.objid = (($1::bigint & 4294967295::bigint))::oid AND held.objsubid = 1
           ) AS lock_held FROM backend`, [MIGRATION_LOCK_KEY]));
  if (unverifiedClients.has(client)) throw new Migration_Error('Migration database connection was lost');
  checkBackend(actual, expected);
  if (!actual?.lock_held) throw new Migration_Error('Migration advisory lock is no longer held');
}

function assertIdle(client: Client): void {
  if (unverifiedClients.has(client)) throw new Migration_Error('Use a fresh migration database connection');
  if (client.getTransactionStatus() !== 'I') throw new Migration_Error('Migration connection must be idle');
}

async function inTransaction<T>(
  client: Client, session: Migration_Session, message: string, work: () => Promise<T>,
): Promise<T> {
  assertIdle(client);
  try {
    await boundedSessionOperation(client, session.timeoutMs, 'starting the migration transaction', () => client.query('BEGIN'));
    await assertAffinity(client, session);
    await client.query(`SET LOCAL lock_timeout = '5s';
      SET LOCAL statement_timeout = '120s';
      SET LOCAL standard_conforming_strings = on`);
    const result = await work();
    await assertAffinity(client, session);
    let command: string;
    try {
      ({ command } = await boundedSessionOperation(client, session.timeoutMs, 'confirming the migration commit', () => client.query('COMMIT')));
    } catch (error) {
      discardClient(client);
      throw databaseFailure('Could not confirm the migration commit. Verify the ledger on a fresh connection', error);
    }
    if (command !== 'COMMIT' || client.getTransactionStatus() !== 'I') {
      discardClient(client);
      throw new Migration_Error('The database did not confirm the migration commit');
    }
    return result;
  } catch (error) {
    if (!unverifiedClients.has(client) && client.getTransactionStatus() !== 'I') {
      await boundedSessionOperation(client, session.timeoutMs, 'rolling back the migration transaction', () => client.query('ROLLBACK'))
        .catch(() => discardClient(client));
    }
    throw error instanceof Migration_Error ? error : databaseFailure(message, error);
  }
}

interface Ledger_Grant {
  role: string;
  column_name: string | null;
}

interface Ledger_Object {
  oid: string;
  owner: string;
  ordinary_table: boolean;
  can_manage: boolean;
}

async function readLedger(client: Client): Promise<Ledger_Object | undefined> {
  const { rows: [ledger] } = await client.query<Ledger_Object>(`
    SELECT relation.oid::text AS oid, pg_catalog.pg_get_userbyid(relation.relowner) AS owner,
           pg_catalog.pg_has_role(relation.relowner, 'USAGE') AS can_manage,
           relation.relkind = 'r' AND relation.relpersistence = 'p' AND NOT relation.relispartition
             AND NOT relation.relrowsecurity AND NOT relation.relforcerowsecurity AND NOT relation.relhasrules
             AND NOT EXISTS (
               SELECT 1 FROM pg_catalog.pg_inherits AS family
               WHERE family.inhrelid = relation.oid OR family.inhparent = relation.oid
             )
             AND NOT EXISTS (
               SELECT 1 FROM pg_catalog.pg_trigger AS trigger_def WHERE trigger_def.tgrelid = relation.oid
             ) AS ordinary_table
    FROM pg_catalog.pg_class AS relation
    JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'app' AND relation.relname = 'schema_migrations'`);
  return ledger;
}

function assertLedgerOwner(ledger: Ledger_Object, owner: string): void {
  if (ledger.owner !== owner) {
    throw new Migration_Error('The migration ledger owner does not match the approved owner');
  }
  if (!ledger.can_manage) {
    throw new Migration_Error('The migration connection must have authority as the migration ledger owner');
  }
  if (!ledger.ordinary_table) {
    throw new Migration_Error('The migration ledger must be an ordinary permanent table without hooks or RLS');
  }
}

interface Ledger_Column {
  name: string;
  number: number;
  type: string;
  not_null: boolean;
  default_value: string | null;
  plain: boolean;
}

async function inspectLedgerShape(client: Client, ledger: Ledger_Object, allowLegacy: boolean): Promise<boolean> {
  const { rows: columns } = await client.query<Ledger_Column>(`
    SELECT column_def.attname AS name, column_def.attnum AS number,
           pg_catalog.format_type(column_def.atttypid, column_def.atttypmod) AS type,
           column_def.attnotnull AS not_null,
           pg_catalog.pg_get_expr(default_def.adbin, default_def.adrelid) AS default_value,
           column_def.attidentity = '' AND column_def.attgenerated = '' AND column_def.attislocal AS plain
    FROM pg_catalog.pg_attribute AS column_def
    LEFT JOIN pg_catalog.pg_attrdef AS default_def
      ON default_def.adrelid = column_def.attrelid AND default_def.adnum = column_def.attnum
    WHERE column_def.attrelid = $1::oid AND column_def.attnum > 0 AND NOT column_def.attisdropped`,
  [ledger.oid]);
  const name = columns.find((column) => column.name === 'name');
  const appliedAt = columns.find((column) => column.name === 'applied_at');
  const checksum = columns.find((column) => column.name === 'checksum');
  if (columns.length !== (checksum ? 3 : 2) || (!checksum && !allowLegacy)
    || !name?.plain || name.type !== 'text' || !name.not_null || name.default_value !== null
    || !appliedAt?.plain || appliedAt.type !== 'timestamp with time zone' || !appliedAt.not_null
    || !['now()', 'pg_catalog.now()'].includes(appliedAt.default_value ?? '')
    || (checksum && (!checksum.plain || checksum.type !== 'text' || !checksum.not_null
      || checksum.default_value !== null))) {
    throw new Migration_Error('The migration ledger has incompatible column definitions');
  }

  const { rows: constraints } = await client.query<{
    name: string; kind: string; valid_primary_key: boolean; validated: boolean; expression: string | null;
  }>(`
    SELECT constraint_def.conname AS name, constraint_def.contype AS kind,
           constraint_def.convalidated AS validated,
           pg_catalog.pg_get_expr(constraint_def.conbin, constraint_def.conrelid) AS expression,
           constraint_def.conkey = ARRAY[$2::smallint] AND NOT constraint_def.condeferrable
             AND index_def.indrelid = constraint_def.conrelid AND index_def.indisprimary
             AND index_def.indisunique AND index_def.indisvalid AND index_def.indisready
             AND index_def.indislive AS valid_primary_key
    FROM pg_catalog.pg_constraint AS constraint_def
    LEFT JOIN pg_catalog.pg_index AS index_def ON index_def.indexrelid = constraint_def.conindid
    WHERE constraint_def.conrelid = $1::oid`, [ledger.oid, name.number]);
  const primaryKey = constraints.find((constraint) => constraint.kind === 'p');
  if (!primaryKey?.valid_primary_key || !primaryKey.validated) {
    throw new Migration_Error('The migration ledger must have a valid primary key on name');
  }
  if (checksum) {
    const check = constraints.find((constraint) => constraint.name === CHECKSUM_CONSTRAINT);
    if (!check?.validated || check.kind !== 'c'
      || check.expression?.replace(/^\((.*)\)$/, '$1') !== CHECKSUM_EXPRESSION) {
      throw new Migration_Error('The migration ledger has an incompatible checksum format constraint');
    }
  }
  if (constraints.length !== (checksum ? 2 : 1)) {
    throw new Migration_Error('The migration ledger has unexpected constraints');
  }
  return checksum !== undefined;
}

async function ledgerGrants(client: Client, ledger: Ledger_Object): Promise<Ledger_Grant[]> {
  const { rows } = await client.query<Ledger_Grant>(`
    WITH ledger AS (
      SELECT oid, relowner, relacl
      FROM pg_catalog.pg_class
      WHERE oid = $1::oid
    ), grantees AS (
      SELECT acl.grantee, NULL::text AS column_name
      FROM ledger, LATERAL pg_catalog.aclexplode(ledger.relacl) AS acl
      WHERE acl.grantee <> ledger.relowner
      UNION
      SELECT acl.grantee, pg_catalog.quote_ident(column_acl.attname) AS column_name
      FROM ledger
      JOIN pg_catalog.pg_attribute AS column_acl ON column_acl.attrelid = ledger.oid
      CROSS JOIN LATERAL pg_catalog.aclexplode(column_acl.attacl) AS acl
      WHERE acl.grantee <> ledger.relowner AND column_acl.attnum > 0 AND NOT column_acl.attisdropped
    )
    SELECT CASE WHEN grantee = 0 THEN 'PUBLIC'
                ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(grantee)) END AS role,
           column_name
    FROM grantees
    ORDER BY grantee, column_name NULLS LAST`, [ledger.oid]);
  return rows;
}

async function protectLedger(client: Client, ledger: Ledger_Object): Promise<void> {
  const grants = await ledgerGrants(client, ledger);
  for (const grant of grants) {
    // Identifiers come from PostgreSQL's quote_ident. CASCADE is limited to grants on this ledger.
    const columns = grant.column_name === null ? '' : ` (${grant.column_name})`;
    await client.query(`REVOKE ALL PRIVILEGES${columns} ON TABLE app.schema_migrations FROM ${grant.role} CASCADE`);
  }

  const { rows: [actors] } = await client.query<{ can_access: boolean }>(`
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles AS actor
      CROSS JOIN pg_catalog.pg_roles AS member_role
      WHERE actor.rolname = ANY($2::text[])
        AND (actor.oid = member_role.oid OR pg_catalog.pg_has_role(actor.oid, member_role.oid, 'SET'))
        AND (
          pg_catalog.pg_has_role(member_role.oid, ledger.relowner, 'USAGE')
          OR pg_catalog.has_table_privilege(
            member_role.oid, ledger.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
          )
          OR pg_catalog.has_any_column_privilege(member_role.oid, ledger.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
        )
    ) AS can_access
    FROM pg_catalog.pg_class AS ledger WHERE ledger.oid = $1::oid`, [ledger.oid, APPLICATION_ROLES]);
  if (!actors || actors.can_access) {
    throw new Migration_Error('An application role has effective access to the migration ledger');
  }
  if (grants.length > 0 && (await ledgerGrants(client, ledger)).length > 0) {
    throw new Migration_Error('Could not restrict the migration ledger to its owner');
  }
}

async function confirmLedger(client: Client, expected: Ledger_Object): Promise<Ledger_Object> {
  const ledger = await readLedger(client);
  if (!ledger || ledger.oid !== expected.oid) {
    throw new Migration_Error('The migration ledger changed while the runner held the migration lock');
  }
  assertLedgerOwner(ledger, expected.owner);
  await inspectLedgerShape(client, ledger, false);
  return ledger;
}

interface Migration_History_Row {
  name: string;
  checksum: string | null;
  applied_at: string;
  revision: string;
}

// Epoch text preserves timestamp precision. The tuple revision detects updates that restore the same values.
const HISTORY_FIELDS = `name, checksum, EXTRACT(EPOCH FROM applied_at)::text AS applied_at,
  xmin::text || ':' || ctid::text AS revision`;

async function readMigrationHistory(client: Client): Promise<Migration_History_Row[]> {
  const { rows } = await client.query<Migration_History_Row>(`
    SELECT ${HISTORY_FIELDS}
    FROM app.schema_migrations ORDER BY name COLLATE "C"`);
  return rows;
}

async function assertAppliedHistory(client: Client, expected: readonly Migration_History_Row[]): Promise<void> {
  const actual = await readMigrationHistory(client);
  const matches = actual.length === expected.length && actual.every((row, index) => {
    const prior = expected[index];
    return row.name === prior.name && row.checksum === prior.checksum && row.applied_at === prior.applied_at &&
      row.revision === prior.revision;
  });
  if (!matches) throw new Migration_Error('The applied migration history changed during this run');
}

async function prepareLedger(
  client: Client, session: Migration_Session, migrations: Map<string, Migration_File>,
  approvedExistingOwner: string | undefined,
): Promise<{ applied: Migration_History_Row[]; ledger: Ledger_Object }> {
  return inTransaction(client, session, 'Could not prepare the migration ledger', async () => {
    const requiredRoles = migrations.has(PLATFORM_ADMIN_MIGRATION) ? ['app_rw', 'platform_rw'] : ['app_rw'];
    const { rows: roles } = await client.query<{ name: string }>(`
      SELECT rolname::text AS name
      FROM pg_catalog.pg_roles
      WHERE rolname = ANY($1::text[]) AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls`, [requiredRoles]);
    for (const name of requiredRoles) {
      if (!roles.some((role) => role.name === name)) {
        throw new Migration_Error(`Provision ${name} as a non-superuser login without BYPASSRLS before migrating`);
      }
    }

    let ledger = await readLedger(client);
    const owner = ledger ? approvedExistingOwner ?? session.effective_role : session.effective_role;
    if (!ledger) {
      await client.query('CREATE SCHEMA IF NOT EXISTS app');
      await client.query(`CREATE TABLE app.schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
        checksum text NOT NULL,
        CONSTRAINT ${CHECKSUM_CONSTRAINT} CHECK (${CHECKSUM_EXPRESSION})
      )`);
      ledger = await readLedger(client);
      if (!ledger) throw new Migration_Error('Could not inspect the created migration ledger');
    }
    assertLedgerOwner(ledger, owner);
    await client.query('LOCK TABLE app.schema_migrations IN SHARE ROW EXCLUSIVE MODE');
    const lockedLedger = await readLedger(client);
    if (!lockedLedger || lockedLedger.oid !== ledger.oid) {
      throw new Migration_Error('The migration ledger changed while acquiring the table lock');
    }
    assertLedgerOwner(lockedLedger, owner);
    const hasChecksum = await inspectLedgerShape(client, lockedLedger, true);
    await protectLedger(client, lockedLedger);
    if (!hasChecksum) await client.query('ALTER TABLE app.schema_migrations ADD COLUMN checksum text');
    const history = await readMigrationHistory(client);
    const orderedFiles = [...migrations.keys()];
    const applied: Migration_History_Row[] = [];
    for (const [index, row] of history.entries()) {
      const migration = migrations.get(row.name);
      if (!migration) throw new Migration_Error('An applied migration is missing from the migration directory');
      if (row.name !== orderedFiles[index]) {
        throw new Migration_Error('Applied migrations are not an ordered prefix of the migration directory');
      }
      if (row.checksum === null && migration.source === 'legacy') {
        const { rows: [upgraded] } = await client.query<Migration_History_Row>(`
          UPDATE app.schema_migrations SET checksum = $1 WHERE name = $2 RETURNING ${HISTORY_FIELDS}`,
        [migration.checksum, migration.name]);
        if (upgraded?.name !== row.name || upgraded.checksum !== migration.checksum || upgraded.applied_at !== row.applied_at) {
          throw new Migration_Error('Could not verify the upgraded migration history record');
        }
        applied.push(upgraded);
      } else if (row.checksum === migration.checksum) {
        applied.push(row);
      } else if (row.checksum === null && migration.source === 'upstream') {
        throw new Migration_Error(`Applied upstream migration ${migration.name} has no checksum. Independent ledger attestation is required`);
      } else {
        throw new Migration_Error(`Applied migration checksum mismatch for ${migration.name}`);
      }
    }
    if (!hasChecksum) {
      await client.query(`ALTER TABLE app.schema_migrations
        ALTER COLUMN checksum SET NOT NULL,
        ADD CONSTRAINT ${CHECKSUM_CONSTRAINT} CHECK (${CHECKSUM_EXPRESSION})`);
    }
    const preparedLedger = await confirmLedger(client, lockedLedger);
    await assertAppliedHistory(client, applied);
    return { applied, ledger: preparedLedger };
  });
}

async function releaseLock(client: Client, session: Migration_Session): Promise<void> {
  const { rows: [lock] } = await boundedSessionOperation(client, session.timeoutMs, 'releasing the migration advisory lock',
    () => client.query<{ released: boolean }>(`
      WITH backend AS (${BACKEND_SQL})
      SELECT CASE WHEN ${MATCHES_BACKEND}
        THEN pg_catalog.pg_advisory_unlock($1::bigint) ELSE false END AS released
      FROM backend`, backendParameters(session)));
  if (!lock?.released) throw new Migration_Error('Could not confirm database migration lock release');
}

/** Uses an idle, exclusively owned direct or session-pooled admin client. Close it after use. */
export async function runMigrations(client: Client, options: Migration_Options): Promise<void> {
  assertMigrationConnectionMode(options?.connectionMode, client.host, client.port);
  if (client.pipeline) throw new Migration_Error('Migration connections must not use query pipelining');
  const lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
  const sessionTimeoutMs = options.sessionTimeoutMs ?? SESSION_TIMEOUT_MS;
  if (![lockTimeoutMs, sessionTimeoutMs].every((ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647)) {
    throw new Migration_Error('Migration timeouts must be positive milliseconds in the timer range');
  }
  if (activeClients.has(client)) throw new Migration_Error('A migration is already running on this client');
  assertIdle(client);
  activeClients.add(client);
  const invalidateClient = () => { unverifiedClients.add(client); };
  client.on('error', invalidateClient);
  client.on('end', invalidateClient);
  let session: Migration_Session | undefined;
  let lockAcquired = false;
  let completed = false;
  try {
    const migrations = loadMigrations(options.migrationsDir ?? MIGRATIONS_DIR);
    session = await verifyBackend(client, sessionTimeoutMs);
    await acquireLock(client, session, lockTimeoutMs);
    lockAcquired = true;
    const { applied, ledger } = await prepareLedger(client, session, migrations, options.approvedExistingLedgerOwner);
    for (const migration of [...migrations.values()].slice(applied.length)) {
      const currentSession = session;
      const recorded = await inTransaction(client, currentSession, `Migration ${migration.name} failed`, async () => {
        await client.query('LOCK TABLE app.schema_migrations IN SHARE ROW EXCLUSIVE MODE');
        await confirmLedger(client, ledger);
        await assertAppliedHistory(client, applied);
        await client.query(migration.sql);
        await assertAffinity(client, currentSession);
        // Run effects queued by this SQL file before checking the final privileges and ledger contents.
        await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        const currentLedger = await confirmLedger(client, ledger);
        await protectLedger(client, currentLedger);
        await assertAppliedHistory(client, applied);
        const { rows: [row] } = await client.query<Migration_History_Row>(`
          INSERT INTO app.schema_migrations(name, checksum) VALUES ($1, $2)
          RETURNING ${HISTORY_FIELDS}`,
        [migration.name, migration.checksum]);
        if (row?.name !== migration.name || row.checksum !== migration.checksum) {
          throw new Migration_Error('Could not verify the new migration history record');
        }
        return row;
      });
      applied.push(recorded);
      await options.onApplied?.(migration.name);
    }
    completed = true;
  } finally {
    try {
      if (lockAcquired && session && !unverifiedClients.has(client)) await releaseLock(client, session);
      if (completed && unverifiedClients.has(client)) {
        throw new Migration_Error('Could not confirm database migration lock release');
      }
    } catch (error) {
      discardClient(client);
      if (completed) throw error instanceof Migration_Error ? error : databaseFailure('Could not confirm database migration lock release', error);
    } finally {
      client.off('error', invalidateClient);
      client.off('end', invalidateClient);
      activeClients.delete(client);
    }
  }
}

async function main(): Promise<void> {
  const config = migrationConfig();
  const connectionMode = migrationEndpoint(config.connectionString ?? '', process.env.MIGRATION_CONNECTION_MODE);
  const client = new Client({ ...config, connectionTimeoutMillis: SESSION_TIMEOUT_MS });
  assertMigrationConnectionMode(connectionMode, client.host, client.port);
  try {
    await client.connect();
    await runMigrations(client, { connectionMode, onApplied: (name) => console.log(`apply ${name}`) });
  } finally {
    await client.end();
  }
  console.log('Migrations done.');
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const safeError = error instanceof Migration_Error || error instanceof Migration_Connection_Error
      ? error
      : databaseFailure('Migration runner failed. Check the migration directory and MIGRATION_DATABASE_URL', error);
    console.error(safeError.message);
    process.exitCode = 1;
  });
}
