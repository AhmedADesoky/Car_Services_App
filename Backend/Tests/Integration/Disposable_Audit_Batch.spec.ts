import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario } from '../../Database/Testing/Disposable_Db';
import {
  AUDIT_BATCH_SCENARIO,
  AUDIT_BATCH_STATIONS,
  type Audit_Batch_Checkpoints,
} from '../../Tooling/Audit_Verification/Local_Audit_Batch';

const action = 'access.user.sign_out';
const cli = 'Tooling/Audit_Verification/Local_Audit_Batch.ts';

function invoke(profile: string, manifest: string) {
  return new Promise<{ status: number | string | null; out: string; err: string }>((resolve) => {
    execFile(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', cli, profile],
      {
        env: { ...process.env, PHASE1A_AUDIT_CHECKPOINTS: manifest },
        encoding: 'utf8',
        timeout: 95_000,
        maxBuffer: 8192,
      },
      (error, out, err) => resolve({ status: error ? (error.code ?? null) : 0, out, err }),
    );
  });
}

async function createStation(admin: Client, stationCode: string) {
  const tenant = randomUUID();
  const actor = randomUUID();
  await admin.query(
    `INSERT INTO app.tenants (id, station_code, legal_name, display_name, plan_id)
       SELECT $1, $2::text::extensions.citext, $2::text, $2::text, id FROM app.plans WHERE code = 'basic'`,
    [tenant, stationCode],
  );
  await admin.query(
    `INSERT INTO app.users (id, tenant_id, username, display_name, password_hash)
       VALUES ($1, $2, 'audit-fixture', 'Audit fixture', 'unused')`,
    [actor, tenant],
  );
  return { tenant, actor };
}

async function append(db: Client, { tenant, actor }: Awaited<ReturnType<typeof createStation>>) {
  await db.query('BEGIN');
  try {
    await db.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenant]);
    await db.query('SELECT app.append_tenant_access_audit($1::uuid, $2::text, $1::uuid)', [actor, action]);
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function independentCheckpoint(
  admin: Client,
  { tenant, actor }: Awaited<ReturnType<typeof createStation>>,
): Promise<Audit_Batch_Checkpoints['first']> {
  const { rows } = await admin.query<{ epoch: string }>(
    'SELECT EXTRACT(EPOCH FROM at)::text AS epoch FROM app.tenant_audit_logs WHERE tenant_id = $1 AND seq = 1',
    [tenant],
  );
  const fields = ['tenant-audit-v1', tenant, '1', actor, action, 'user', actor, {}, rows[0].epoch, 'GENESIS'];
  // Reconstruct the first event from synthetic inputs and its database-assigned time, without reading its hash.
  const canonical = `[${fields.map((field) => JSON.stringify(field)).join(', ')}]`;
  return { sequence: '1', hash: createHash('sha256').update(canonical).digest('hex') };
}

describe('disposable Station audit batch command', () => {
  let admin: Client;
  let manifest: string;
  let originalAuditRows: string;

  async function auditRows(): Promise<string> {
    return JSON.stringify((await admin.query('SELECT * FROM app.tenant_audit_logs ORDER BY tenant_id, seq')).rows);
  }

  beforeAll(async () => {
    const connect = await createDisposableScenario(AUDIT_BATCH_SCENARIO);
    const migration = await connect('migration');
    try {
      await runMigrations(migration, { connectionMode: 'direct' });
    } finally {
      await migration.end();
    }
    admin = await connect('bootstrap');
    await admin.query("INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic')");
    const stationA = await createStation(admin, AUDIT_BATCH_STATIONS[0]);
    const stationB = await createStation(admin, AUDIT_BATCH_STATIONS[1]);
    const app = await connect('app');
    try {
      await append(app, stationA);
      await append(app, stationB);
      const checkpoints: Audit_Batch_Checkpoints = {
        first: await independentCheckpoint(admin, stationA),
        second: await independentCheckpoint(admin, stationB),
      };
      manifest = JSON.stringify(checkpoints);
      await append(app, stationA);
      originalAuditRows = await auditRows();
    } finally {
      await app.end();
    }
  });

  afterAll(async () => {
    await admin?.end();
  });

  it('runs two real read-only checks and outputs only the sanitized summary', async () => {
    const result = await invoke('healthy', manifest);
    expect(result.status).toBe(0);
    expect(result.err).toBe('');
    expect(result.out.trim()).toBe(
      JSON.stringify({
        outcome: 'verified',
        results: [
          { id: 'first', outcome: 'verified', checked: '2' },
          { id: 'second', outcome: 'verified', checked: '1' },
        ],
      }),
    );
    expect((await auditRows()) === originalAuditRows).toBe(true);
  }, 100_000);

  it('continues the batch and fails on checkpoint mismatch, missing checkpoint, unknown tenant, and closed connection', async () => {
    const result = await invoke('failures', manifest);
    expect(result.status).toBe(1);
    expect(result.err).toBe('');
    expect(result.out.trim()).toBe(
      JSON.stringify({
        outcome: 'failed',
        results: [
          { id: 'first', outcome: 'verified', checked: '2' },
          { id: 'second', outcome: 'failed', code: 'AUDIT_CHECKPOINT_MISMATCH' },
          { id: 'missing-checkpoint', outcome: 'failed', code: 'AUDIT_CHECKPOINT_REQUIRED' },
          { id: 'unknown-tenant', outcome: 'failed', code: 'AUDIT_CHECK_UNAVAILABLE' },
          { id: 'closed-connection', outcome: 'failed', code: 'AUDIT_CHECK_UNAVAILABLE' },
        ],
      }),
    );
    expect((await auditRows()) === originalAuditRows).toBe(true);
  }, 100_000);

  it('rejects malformed checkpoint input or unexpected arguments without echoing them', async () => {
    await expect(invoke('healthy', '{"first":"unexpected-marker"}')).resolves.toEqual({
      status: 1,
      out: '',
      err: 'AUDIT_FIXTURE_CHECKPOINTS_INVALID\n',
    });
    await expect(invoke('unexpected-marker', manifest)).resolves.toEqual({
      status: 1,
      out: '',
      err: 'AUDIT_FIXTURE_REQUIRED\n',
    });
  }, 100_000);
});
