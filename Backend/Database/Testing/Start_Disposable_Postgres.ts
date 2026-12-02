import { ChildProcess, execFileSync, spawn, spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { Client } from 'pg';
import { runMigrations } from '../Scripts/Run_Migrations';
import { disposableSeedContext, seedDisposableDatabase } from '../Seeds/Seed_Three_Tenants';
import { connectDisposable, fixtureClient, initializeFixtureDatabase, prepareFixtureDatabase } from './Disposable_Db';

const POSTGRES_IMAGE = 'pgvector/pgvector:0.8.7-pg16-bookworm@sha256:484e838076e04939d27d3e176e91c86eea96236126023be8d3059761122e579f';
const runId = randomBytes(8).toString('hex');
const database = `phase1a_${runId}`;
const directory = mkdtempSync(join(tmpdir(), 'vehicle-phase1a-'));
const container = `vehicle-phase1a-${runId}`;
const bootstrapPassword = randomBytes(24).toString('hex');
const migrationPassword = randomBytes(24).toString('hex');
const appPassword = randomBytes(24).toString('hex');
const platformPassword = randomBytes(24).toString('hex');
const usagePassword = randomBytes(24).toString('hex');
const nativeBin = process.env.PHASE1A_PG_BIN;
let stopPostgres: (() => void) | undefined;
let activeChild: ChildProcess | undefined;
let interrupted = false;

function interrupt(): void {
  interrupted = true;
  activeChild?.kill('SIGTERM');
}

process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);

function checkInterrupted(): void {
  if (interrupted) throw new Error('Disposable PostgreSQL run interrupted');
}

function run(program: string, args: string[], label: string, env = process.env): string {
  try {
    return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, env }).trim();
  } catch {
    throw new Error(label);
  }
}

function child(program: string, args: string[]): Promise<void> {
  checkInterrupted();
  return new Promise((resolve, reject) => {
    const processTask = spawn(program, args, { stdio: 'inherit', env: process.env });
    activeChild = processTask;
    processTask.once('exit', (code) => {
      activeChild = undefined;
      if (code === 0) resolve();
      else reject(new Error(`Fixture command ${args[0]} exited with status ${code ?? 'interrupted'}`));
    });
    processTask.once('error', () => {
      activeChild = undefined;
      reject(new Error(`Could not start ${program}`));
    });
  });
}

function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error('Could not reserve a loopback port for PostgreSQL')));
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error || !address || typeof address === 'string') reject(new Error('Could not release the fixture port'));
        else resolve(address.port);
      });
    });
  });
}

async function startNative(bin: string): Promise<number> {
  const port = await availablePort();
  const data = join(directory, 'data');
  const pgCtl = join(bin, 'pg_ctl');
  run(join(bin, 'initdb'), [
    '-D', data, '-U', 'phase1a_bootstrap', '--auth=scram-sha-256', '--encoding=UTF8', '--no-locale',
    `--pwfile=${join(directory, 'bootstrap.password')}`,
  ], 'Could not initialize the isolated PostgreSQL data directory');
  const configPath = (name: string) => join(directory, name).replaceAll("'", "''");
  appendFileSync(join(data, 'postgresql.conf'), `\nlisten_addresses = '127.0.0.1'\nport = ${port}\n` +
    `unix_socket_directories = '${configPath('')}'\nssl = on\n` +
    `ssl_cert_file = '${configPath('server.crt')}'\nssl_key_file = '${configPath('server.key')}'\n`);
  stopPostgres = () => {
    try {
      run(pgCtl, ['-D', data, '-m', 'fast', '-w', 'stop'], 'Could not stop disposable PostgreSQL');
    } catch (error) {
      // pg_ctl status exits 3 for an initialized data directory without a running server.
      if (spawnSync(pgCtl, ['-D', data, 'status'], { stdio: 'ignore', timeout: 5000 }).status !== 3) throw error;
    }
  };
  run(pgCtl, ['-D', data, '-l', join(directory, 'postgres.log'), '-w', '-t', '25', 'start'],
    'Could not start isolated PostgreSQL. Verify the PostgreSQL 16 toolchain and local socket permissions.');
  return port;
}

function startDocker(): number {
  const { DOCKER_CONTEXT: context, DOCKER_HOST: configuredHost, ...dockerEnv } = process.env;
  const contextArgs = context ? [context] : [];
  const endpoint = (!context && configuredHost) || run('docker', [
    'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}', ...contextArgs,
  ], 'Docker is unavailable. Start local Docker or set PHASE1A_PG_BIN to a PostgreSQL 16/pgvector bin directory.', dockerEnv);
  if (!endpoint.startsWith('unix:///')) throw new Error('The fixture requires a local Docker socket');
  const docker = (args: string[], label: string) => run('docker', ['--host', endpoint, ...args], label, dockerEnv);
  const fixtureLabel = `vehicle-service.phase1a.run=${runId}`;
  const matchingContainers = () => docker(['ps', '--all', '--filter', `label=${fixtureLabel}`, '--format', '{{.ID}}'],
    'Could not check the disposable PostgreSQL container');
  stopPostgres = () => {
    const id = matchingContainers();
    if (!id) return;
    if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('Could not identify a unique disposable PostgreSQL container');
    try {
      docker(['stop', id], 'Could not stop the disposable PostgreSQL container');
    } catch (error) {
      if (matchingContainers()) throw error;
    }
  };
  // The image runs postgres as a non-root user. Copy the key into the container with the required ownership.
  const entrypoint = 'set -eu; install -m 0644 /phase1a/server.crt /tmp/phase1a.crt; ' +
    'install -m 0600 -o postgres /phase1a/server.key /tmp/phase1a.key; exec docker-entrypoint.sh "$@"';
  docker(['run', '--detach', '--rm', '--name', container, '--label', fixtureLabel, '--user', '0:0', '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=phase1a_bootstrap', '--env', 'POSTGRES_DB=postgres',
    '--env', 'POSTGRES_PASSWORD_FILE=/phase1a/bootstrap.password',
    '--volume', `${directory}:/phase1a:ro`, '--entrypoint', 'sh', POSTGRES_IMAGE,
    '-c', entrypoint, 'phase1a', 'postgres', '-c', 'ssl=on', '-c', 'ssl_cert_file=/tmp/phase1a.crt',
    '-c', 'ssl_key_file=/tmp/phase1a.key', '-c', 'listen_addresses=*'],
  'Could not start the disposable PostgreSQL container');
  const published = docker(['port', container, '5432/tcp'], 'Could not find the disposable port');
  const port = /^127\.0\.0\.1:(\d+)$/.exec(published)?.[1];
  if (!port) throw new Error('PostgreSQL was not published on loopback');
  return Number(port);
}

function url(role: string, password: string, port: number, db: string): string {
  const address = new URL(`postgresql://127.0.0.1:${port}/${db}`);
  address.username = role;
  address.password = password;
  return address.href;
}

async function connectBootstrap(port: number, ca: string): Promise<Client> {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    checkInterrupted();
    const client = fixtureClient(url('phase1a_bootstrap', bootstrapPassword, port, 'postgres'), ca);
    try {
      await client.connect();
      return client;
    } catch {
      await client.end().catch(() => undefined);
      await delay(200);
    }
  }
  throw new Error('Disposable PostgreSQL did not accept its bootstrap login over TLS');
}

async function main(): Promise<void> {
  writeFileSync(join(directory, 'bootstrap.password'), `${bootstrapPassword}\n`, { mode: 0o600 });
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(directory, 'server.key'),
    '-out', join(directory, 'server.crt')], 'Could not generate a disposable PostgreSQL TLS certificate');
  const ca = readFileSync(join(directory, 'server.crt'), 'utf8');

  const port = nativeBin ? await startNative(nativeBin) : startDocker();
  const admin = await connectBootstrap(port, ca);
  try {
    checkInterrupted();
    const { rows: [version] } = await admin.query<{ version: string }>("SELECT current_setting('server_version_num') AS version");
    if (!version?.version.startsWith('16')) throw new Error('Phase 1A uses PostgreSQL 16');
    await admin.query(`
      CREATE ROLE phase1a_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
        PASSWORD ${admin.escapeLiteral(migrationPassword)};
      CREATE ROLE app_rw LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
        PASSWORD ${admin.escapeLiteral(appPassword)};
      CREATE ROLE platform_rw LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
        PASSWORD ${admin.escapeLiteral(platformPassword)};
      CREATE ROLE usage_rw LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
        PASSWORD ${admin.escapeLiteral(usagePassword)};
      CREATE ROLE app_metrics_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      GRANT app_metrics_reader TO phase1a_migrator WITH ADMIN FALSE, INHERIT TRUE, SET TRUE;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
    `);
    await prepareFixtureDatabase(admin, database, runId);
  } finally {
    await admin.end();
  }

  const migrationUrl = url('phase1a_migrator', migrationPassword, port, database);
  const bootstrapUrl = url('phase1a_bootstrap', bootstrapPassword, port, database);
  const usageUrl = url('usage_rw', usagePassword, port, database);
  // Never point a disposable API or test suite at an inherited Redis service.
  delete process.env.STATION_RATE_LIMIT_REDIS_URL;
  delete process.env.STATION_RATE_LIMIT_NAMESPACE;
  delete process.env.STATION_RATE_LIMIT_PER_SECOND;
  Object.assign(process.env, {
    PHASE1A_RUN_ID: runId,
    PHASE1A_BOOTSTRAP_URL: bootstrapUrl,
    MIGRATION_DATABASE_URL: migrationUrl,
    DATABASE_URL: url('app_rw', appPassword, port, database),
    PLATFORM_DATABASE_URL: url('platform_rw', platformPassword, port, database),
    PHASE1A_USAGE_URL: usageUrl,
    METERING_DATABASE_URL: usageUrl,
    PHASE1A_TLS_CA: ca,
    DB_SSL_CA_PATH: join(directory, 'server.crt'),
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    JWT_ACCESS_SECRET_PREVIOUS: randomBytes(32).toString('hex'),
    PLATFORM_JWT_SECRET: randomBytes(32).toString('hex'),
    PLATFORM_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    STATION_SECRETS_KEY: randomBytes(32).toString('base64'),
    PLATFORM_ALLOWED_IPS: '127.0.0.1,::1,::ffff:127.0.0.1',
    PLATFORM_ALLOW_ANY_IP: 'false',
    TRUST_PROXY: '',
    PUBLIC_SITE_URL: 'http://localhost:3002',
    PUBLIC_IP_HASH_SECRET: randomBytes(32).toString('hex'),
    ANTHROPIC_API_KEY: '',
    SEED_USER_PASSWORD: randomBytes(24).toString('hex'),
    NODE_ENV: 'test',
  });
  const seedContext = disposableSeedContext();

  await initializeFixtureDatabase();
  const migrator = await connectDisposable('migration');
  try {
    await runMigrations(migrator, { connectionMode: 'direct', onApplied: (name) => { console.log(`Applied ${name}`); } });
  } finally {
    await migrator.end();
  }
  checkInterrupted();
  await seedDisposableDatabase(seedContext);
  try {
    await child(process.execPath, ['node_modules/jest/bin/jest.js', '--runInBand', ...process.argv.slice(2)]);
  } finally {
    // Still evaluate security drift when tests fail.
    await child('npm', ['run', 'Db_Rls_Check', '--', '--strict-disposable']).catch((error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}

main().catch((error: unknown) => {
  // Drivers may embed connection material in error detail. Only controlled messages and SQLSTATE are printed.
  const state = (error as { code?: string })?.code;
  console.error(typeof state === 'string' && /^[A-Z0-9_]+$/.test(state) ? `Disposable database setup failed (${state})` :
    error instanceof Error ? error.message : 'Disposable database setup failed');
  process.exitCode = 1;
}).finally(() => {
  try {
    stopPostgres?.();
    rmSync(directory, { recursive: true, force: true });
  } catch {
    console.error('Disposable PostgreSQL cleanup failed');
    process.exitCode = 1;
  } finally {
    if (interrupted) process.exitCode = 1;
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
});
