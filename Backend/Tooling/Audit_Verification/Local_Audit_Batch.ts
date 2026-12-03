import type { Client } from 'pg';
import { z } from 'zod';
import { verifyScheduledTenantAudit } from '../../Database/Scripts/Verify_Tenant_Audit';
import {
  connectDisposableScenario,
  disposableFixture,
  verifyDisposableSeedConnection,
} from '../../Database/Testing/Disposable_Db';

export const AUDIT_BATCH_SCENARIO = 'audit_batch';
export const AUDIT_BATCH_STATIONS = ['AUDITPROOFA', 'AUDITPROOFB'] as const;

const checkpointSchema = z.object({ sequence: z.literal('1'), hash: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
const checkpointManifest = z.object({ first: checkpointSchema, second: checkpointSchema }).strict();
export type Audit_Batch_Checkpoints = z.infer<typeof checkpointManifest>;

const failureCodes = [
  'AUDIT_CHECKPOINT_REQUIRED',
  'AUDIT_CHECKPOINT_MISMATCH',
  'AUDIT_CHAIN_INVALID',
  'AUDIT_CHECK_UNAVAILABLE',
] as const;
type Failure_Code = (typeof failureCodes)[number];
type Check_Id = 'first' | 'second' | 'missing-checkpoint' | 'unknown-tenant' | 'closed-connection';
type Check_Result =
  { id: Check_Id; outcome: 'verified'; checked: string } | { id: Check_Id; outcome: 'failed'; code: Failure_Code };
type Profile = 'healthy' | 'failures';

async function openLocalReader(): Promise<Client> {
  const { database, runId } = disposableFixture();
  const client = await connectDisposableScenario('bootstrap', AUDIT_BATCH_SCENARIO);
  // An idle disconnection is surfaced as an unavailable check without exposing driver diagnostics.
  client.on('error', () => undefined);
  try {
    await client.query('SET default_transaction_read_only = on');
    await verifyDisposableSeedConnection(client, { database: `${database}_${AUDIT_BATCH_SCENARIO}`, runId });
    const { rows } = await client.query<{ ssl: boolean }>(
      'SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid = pg_catalog.pg_backend_pid()',
    );
    if (!rows[0]?.ssl) throw new Error('AUDIT_FIXTURE_UNAVAILABLE');
    return client;
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

async function check(
  id: Check_Id,
  client: Client,
  tenantId: string,
  checkpoint?: Audit_Batch_Checkpoints['first'],
): Promise<Check_Result> {
  try {
    const { checked } = await verifyScheduledTenantAudit(client, tenantId, checkpoint);
    return { id, outcome: 'verified', checked };
  } catch (error) {
    const code = failureCodes.find((value) => error instanceof Error && error.message === value);
    return { id, outcome: 'failed', code: code ?? 'AUDIT_CHECK_UNAVAILABLE' };
  }
}

async function verifyBatch(profile: Profile, checkpoints: Audit_Batch_Checkpoints): Promise<Check_Result[]> {
  const reader = await openLocalReader();
  try {
    const { rows } = await reader.query<{ id: string }>(
      `SELECT id FROM app.tenants WHERE station_code::text = ANY($1::text[])
        ORDER BY station_code::text COLLATE "C" LIMIT 3`,
      [AUDIT_BATCH_STATIONS],
    );
    if (rows.length !== AUDIT_BATCH_STATIONS.length) throw new Error('AUDIT_FIXTURE_UNAVAILABLE');
    const [first, second] = rows;

    const results = [await check('first', reader, first.id, checkpoints.first)];
    results.push(
      await check('second', reader, second.id, profile === 'healthy' ? checkpoints.second : checkpoints.first),
    );
    if (profile === 'failures') {
      results.push(await check('missing-checkpoint', reader, first.id));
      const unknown = '00000000-0000-4000-8000-000000000000';
      results.push(await check('unknown-tenant', reader, unknown, checkpoints.first));
      const disconnectedReader = await openLocalReader();
      await disconnectedReader.end();
      results.push(await check('closed-connection', disconnectedReader, first.id, checkpoints.first));
    }
    return results;
  } finally {
    await reader.end();
  }
}

async function main(): Promise<void> {
  const profile = process.argv[2];
  if (
    process.env.NODE_ENV !== 'test' ||
    process.argv.length !== 3 ||
    (profile !== 'healthy' && profile !== 'failures')
  ) {
    console.error('AUDIT_FIXTURE_REQUIRED');
    process.exitCode = 1;
    return;
  }
  const manifest = process.env.PHASE1A_AUDIT_CHECKPOINTS ?? '';
  let checkpoints: Audit_Batch_Checkpoints;
  try {
    if (!manifest || Buffer.byteLength(manifest) > 512) throw new Error();
    checkpoints = checkpointManifest.parse(JSON.parse(manifest));
  } catch {
    console.error('AUDIT_FIXTURE_CHECKPOINTS_INVALID');
    process.exitCode = 1;
    return;
  }

  const results = await verifyBatch(profile, checkpoints);
  const failed = results.some(({ outcome }) => outcome === 'failed');
  console.log(JSON.stringify({ outcome: failed ? 'failed' : 'verified', results }));
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  // A live connection holds the process open, so the outer limit still applies to a stalled session.
  const deadline = setTimeout(() => {
    console.error('AUDIT_FIXTURE_TIMEOUT');
    process.exit(1);
  }, 90_000).unref();
  void main()
    .catch(() => {
      console.error('AUDIT_FIXTURE_UNAVAILABLE');
      process.exitCode = 1;
    })
    .finally(() => clearTimeout(deadline));
}
