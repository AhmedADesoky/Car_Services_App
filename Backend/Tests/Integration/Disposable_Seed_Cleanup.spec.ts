import { execFile } from 'child_process';
import { mkdtempSync, readdirSync, rmdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const backend = resolve(__dirname, '../..');
const launcher = join(backend, 'Database/Testing/Start_Disposable_Postgres.ts');

function childEnvironment(parent: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...process.env, TMPDIR: parent, DISABLE_V8_COMPILE_CACHE: '1', NODE_DISABLE_COMPILE_CACHE: '1',
  };
  for (const name of Object.keys(environment)) {
    if (name.startsWith('DOTENV_')) delete environment[name];
  }
  for (const name of [
    'PHASE1A_RUN_ID', 'PHASE1A_BOOTSTRAP_URL', 'PHASE1A_TLS_CA', 'MIGRATION_DATABASE_URL',
    'DATABASE_URL', 'JWT_ACCESS_SECRET', 'SEED_USER_PASSWORD', 'NODE_OPTIONS',
  ]) {
    delete environment[name];
  }
  return environment;
}

function runFixture(env: NodeJS.ProcessEnv) {
  // If seeding unexpectedly succeeds, run a static suite instead of recursing into this suite.
  const args = ['-r', require.resolve('ts-node/register'), launcher, '--runTestsByPath',
    'Tests/Cross_Tenant/Android_Logout_Source.spec.ts'];
  return new Promise<{ status: number | string; stdout: string; stderr: string }>((resolveResult) => {
    execFile(process.execPath, args, { cwd: backend, env, encoding: 'utf8', timeout: 45_000 }, (error, stdout, stderr) => {
      resolveResult({ status: error?.code ?? (error ? 'interrupted' : 0), stdout, stderr });
    });
  });
}

async function withTemporaryParent(run: (parent: string) => Promise<void>): Promise<void> {
  // A short path leaves room for the nested fixture's native PostgreSQL Unix socket on macOS.
  const parent = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'phase1a-cleanup-'));
  try {
    await run(parent);
    expect(readdirSync(parent)).toEqual([]);
  } finally {
    // Leave unexpected database files alone if the launcher could not confirm shutdown.
    if (readdirSync(parent).length === 0) rmdirSync(parent);
  }
}

describe('disposable seed fixture cleanup', () => {
  it('removes its temporary files after early PostgreSQL startup failure', async () => {
    await withTemporaryParent(async (parent) => {
      const result = await runFixture({ ...childEnvironment(parent), PHASE1A_PG_BIN: join(parent, 'unavailable') });
      expect(result.status).toBe(1);
      expect(result.stderr.includes('Could not initialize the isolated PostgreSQL data directory')).toBe(true);
    });
  }, 50_000);

  it('removes its temporary files after the seed guard rejects a dotenv override', async () => {
    await withTemporaryParent(async (parent) => {
      const result = await runFixture({ ...childEnvironment(parent), DOTENV_CONFIG_OVERRIDE: 'true' });
      expect(result.status).toBe(1);
      expect(result.stdout.includes('Applied 0003_App_Role_Grants.sql')).toBe(true);
      expect(result.stderr.includes('Disposable seed refuses dotenv overrides or file paths')).toBe(true);
      expect(result.stdout.includes('Seed done.')).toBe(false);
    });
  }, 50_000);
});
