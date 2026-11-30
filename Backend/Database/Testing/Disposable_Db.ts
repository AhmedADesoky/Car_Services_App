import type { ConnectionOptions } from 'node:tls';
import { Client } from 'pg';

const LOGIN = { bootstrap: 'phase1a_bootstrap', migration: 'phase1a_migrator', app: 'app_rw', platform: 'platform_rw', usage: 'usage_rw' } as const;
type Fixture_Role = keyof typeof LOGIN;

function loopbackUrl(value: string | undefined): URL | undefined {
  const url = URL.parse(value ?? '');
  if (!url || url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || !url.port || url.search || url.hash) {
    return undefined;
  }
  return url;
}

function localUrl(value: string | undefined, role: Fixture_Role, database: string): URL {
  const url = loopbackUrl(value);
  if (!url || url.pathname !== `/${database}` || url.username !== LOGIN[role] || !url.password) {
    throw new Error(`Invalid disposable ${role} connection`);
  }
  return url;
}

export function disposableFixture() {
  const runId = process.env.PHASE1A_RUN_ID ?? '';
  const seedPassword = process.env.SEED_USER_PASSWORD ?? '';
  const ca = process.env.PHASE1A_TLS_CA;
  if (!/^[a-f0-9]{16}$/.test(runId) || seedPassword.length < 8 || !ca?.trim()) {
    throw new Error('Run the disposable fixture with npm run test:phase1a');
  }
  const database = `phase1a_${runId}`;
  const app = localUrl(process.env.DATABASE_URL, 'app', database);
  const migration = localUrl(process.env.MIGRATION_DATABASE_URL, 'migration', database);
  const bootstrap = localUrl(process.env.PHASE1A_BOOTSTRAP_URL, 'bootstrap', database);
  const platform = localUrl(process.env.PLATFORM_DATABASE_URL, 'platform', database);
  const usage = localUrl(process.env.PHASE1A_USAGE_URL, 'usage', database);
  if ([migration, bootstrap, platform, usage].some((connection) => connection.port !== app.port)) {
    throw new Error('Disposable connections must use the same local PostgreSQL port');
  }
  return {
    database, databaseUrl: app.href, migrationUrl: migration.href, bootstrapUrl: bootstrap.href,
    platformUrl: platform.href, usageUrl: usage.href, runId, seedPassword, ca,
  };
}

function marker(runId: string): string {
  return `vehicle-service-phase1a:${runId}`;
}

export function fixtureTlsOptions(ca: string): ConnectionOptions {
  if (!ca?.trim()) throw new Error('The disposable PostgreSQL certificate is required');
  return { ca, rejectUnauthorized: true };
}

export function fixtureClient(connectionString: string, ca: string): Client {
  // A PostgreSQL URL query can override explicit SSL options in node-postgres.
  if (!loopbackUrl(connectionString)) throw new Error('Invalid disposable PostgreSQL connection');
  return new Client({
    connectionString,
    ssl: fixtureTlsOptions(ca),
    connectionTimeoutMillis: 1500,
  });
}

export async function verifyDisposableSeedConnection(
  client: Client,
  { database, runId }: Pick<ReturnType<typeof disposableFixture>, 'database' | 'runId'> = disposableFixture(),
): Promise<void> {
  const { rows: [identity] } = await client.query<{
    database: string; login: string; effectiveRole: string; marker: string | null;
    owner: string; bootstrapAuthorized: boolean;
  }>(`
    SELECT d.datname AS database, session_user AS login, current_user AS "effectiveRole",
           pg_catalog.shobj_description(d.oid, 'pg_database') AS marker,
           pg_catalog.pg_get_userbyid(d.datdba) AS owner,
           r.rolcanlogin AND r.rolsuper AND NOT pg_catalog.pg_is_in_recovery() AS "bootstrapAuthorized"
    FROM pg_catalog.pg_database AS d
    JOIN pg_catalog.pg_roles AS r ON r.rolname = session_user
    WHERE d.datname = pg_catalog.current_database()
  `);
  if (identity?.database !== database) throw new Error('Unexpected database identity for disposable seed');
  if (identity.login !== LOGIN.bootstrap || identity.effectiveRole !== LOGIN.bootstrap) {
    throw new Error('Unexpected database role for disposable seed');
  }
  if (identity.marker !== marker(runId)) throw new Error('Unexpected fixture marker for disposable seed');
  if (identity.owner !== LOGIN.migration || !identity.bootstrapAuthorized) {
    throw new Error('Unexpected authorization context for disposable seed');
  }
}

export async function prepareFixtureDatabase(admin: Client, database: string, runId: string): Promise<void> {
  if (!/^[a-f0-9]{16}$/.test(runId) || !/^phase1a_[a-f0-9]{16}(?:_[a-z][a-z0-9_]{0,24})?$/.test(database) ||
      !database.startsWith(`phase1a_${runId}`)) {
    throw new Error('Invalid disposable database identity');
  }
  const identifier = admin.escapeIdentifier(database);
  await admin.query(`CREATE DATABASE ${identifier} OWNER phase1a_migrator TEMPLATE template0`);
  await admin.query(`REVOKE CONNECT ON DATABASE ${identifier} FROM PUBLIC`);
  await admin.query(`GRANT CONNECT ON DATABASE ${identifier} TO app_rw, platform_rw, usage_rw`);
  await admin.query(`COMMENT ON DATABASE ${identifier} IS ${admin.escapeLiteral(marker(runId))}`);
  // Supabase places these extensions in a shared schema used by the historical migrations.
  await admin.query(`ALTER DATABASE ${identifier} SET search_path TO public, extensions`);
}

async function connectChecked(role: Fixture_Role, database: string): Promise<Client> {
  const config = disposableFixture();
  const source = {
    app: config.databaseUrl, migration: config.migrationUrl, bootstrap: config.bootstrapUrl,
    platform: config.platformUrl, usage: config.usageUrl,
  }[role];
  const url = new URL(source);
  url.pathname = `/${database}`;
  localUrl(url.href, role, database);
  const client = fixtureClient(url.href, config.ca);
  try {
    await client.connect();
    const { rows: [identity] } = await client.query<{ login: string; effective_role: string; db: string; marker: string | null }>(`
      SELECT session_user AS login, current_user AS effective_role, current_database() AS db,
             shobj_description(oid, 'pg_database') AS marker
      FROM pg_database WHERE datname = current_database()`);
    if (identity?.login !== LOGIN[role] || identity.effective_role !== LOGIN[role] ||
        identity.db !== database || identity.marker !== marker(config.runId)) {
      throw new Error('Disposable database marker or login did not match');
    }
    return client;
  } catch {
    await client.end().catch(() => undefined);
    throw new Error(`Could not verify disposable ${role} connection`);
  }
}

export function connectDisposable(role: Fixture_Role): Promise<Client> {
  return connectChecked(role, disposableFixture().database);
}

export function connectDisposableScenario(role: Fixture_Role, suffix: string): Promise<Client> {
  if (!/^[a-z][a-z0-9_]{0,24}$/.test(suffix)) throw new Error('Invalid disposable database scenario');
  return connectChecked(role, `${disposableFixture().database}_${suffix}`);
}

async function prepareExtensions(admin: Client): Promise<void> {
  await admin.query(`
    CREATE SCHEMA extensions;
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
    CREATE EXTENSION citext WITH SCHEMA extensions;
    CREATE EXTENSION pg_trgm WITH SCHEMA extensions;
    CREATE EXTENSION vector WITH SCHEMA extensions;
    CREATE EXTENSION btree_gist WITH SCHEMA extensions;
    GRANT USAGE ON SCHEMA extensions TO phase1a_migrator WITH GRANT OPTION;
  `);
}

export async function initializeFixtureDatabase(): Promise<void> {
  const admin = await connectDisposable('bootstrap');
  try {
    await prepareExtensions(admin);
  } finally {
    await admin.end();
  }
}

export async function createDisposableScenario(suffix: string) {
  const { database, runId } = disposableFixture();
  const name = `${database}_${suffix}`;
  const admin = await connectDisposable('bootstrap');
  try {
    await prepareFixtureDatabase(admin, name, runId);
  } finally {
    await admin.end();
  }
  const scenarioAdmin = await connectDisposableScenario('bootstrap', suffix);
  try {
    await prepareExtensions(scenarioAdmin);
  } finally {
    await scenarioAdmin.end();
  }
  return (role: Fixture_Role) => connectDisposableScenario(role, suffix);
}
