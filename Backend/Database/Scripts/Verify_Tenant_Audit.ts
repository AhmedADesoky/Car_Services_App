import type { Client } from 'pg';
import { DB_UUID } from '../../src/Common/Database/Db_Client';

interface Audit_Checkpoint {
  sequence: string;
  hash: string;
}

interface Audit_Verification {
  checked: string;
  brokenAt: string | null;
  head: Audit_Checkpoint | null;
  checkpointMatches: boolean | null;
}

/**
 * Caller supplies a dedicated, idle connection authorized to inspect the named Station.
 * Run strict ACL/routine verification separately. The database's canonical hash function is trusted.
 */
export async function verifyTenantAudit(
  client: Pick<Client, 'query' | 'getTransactionStatus'>,
  tenantId: string,
  checkpoint?: Audit_Checkpoint,
): Promise<Audit_Verification> {
  if (!DB_UUID.test(tenantId)) throw new Error('Invalid audit tenant');
  if (
    checkpoint &&
    (!/^[1-9][0-9]{0,18}$/.test(checkpoint.sequence) ||
      BigInt(checkpoint.sequence) > 9_223_372_036_854_775_807n ||
      !/^[0-9a-f]{64}$/.test(checkpoint.hash))
  ) {
    throw new Error('Invalid audit checkpoint');
  }
  if (client.getTransactionStatus() !== 'I') throw new Error('Audit verification requires an idle connection');

  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SELECT pg_catalog.set_config('app.tenant_id', $1, true)", [tenantId]);
    const known = await client.query('SELECT id FROM app.tenants WHERE id = $1', [tenantId]);
    if (known.rowCount !== 1) throw new Error('Audit tenant was not found');

    const {
      rows: [report],
    } = await client.query<Audit_Verification>(
      `WITH chain AS (
         SELECT seq, hash,
                row_number() OVER (ORDER BY seq) AS ordinal,
                lag(hash, 1, 'GENESIS') OVER (ORDER BY seq) AS prior_hash,
                prev_hash,
                app.tenant_audit_hash(
                  tenant_id, seq, actor_user_id, action, target_type, target_id, details, at, prev_hash
                ) AS expected_hash
           FROM app.tenant_audit_logs
          WHERE tenant_id = $1
       )
       SELECT count(*)::text AS checked,
              (min(ordinal) FILTER (
                WHERE seq <> ordinal OR prev_hash <> prior_hash OR hash IS DISTINCT FROM expected_hash
              ))::text AS "brokenAt",
              (SELECT jsonb_build_object('sequence', seq::text, 'hash', hash)
                 FROM chain ORDER BY seq DESC LIMIT 1) AS head,
              CASE WHEN $2::bigint IS NULL THEN NULL
                   ELSE COALESCE(bool_or(seq = $2 AND hash = $3), false)
               END AS "checkpointMatches"
         FROM chain`,
      [tenantId, checkpoint?.sequence ?? null, checkpoint?.hash ?? null],
    );

    await client.query('COMMIT');
    return report;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/** One scheduled check. The caller provides an authorized connection and an independently held checkpoint. */
export async function verifyScheduledTenantAudit(
  client: Pick<Client, 'query' | 'getTransactionStatus'>,
  tenantId: string,
  checkpoint?: Audit_Checkpoint,
) {
  if (!checkpoint) throw new Error('AUDIT_CHECKPOINT_REQUIRED');
  const report = await verifyTenantAudit(client, tenantId, checkpoint).catch(() => {
    throw new Error('AUDIT_CHECK_UNAVAILABLE');
  });
  if (report.brokenAt !== null) throw new Error('AUDIT_CHAIN_INVALID');
  if (report.checkpointMatches !== true || !report.head) throw new Error('AUDIT_CHECKPOINT_MISMATCH');
  return { checked: report.checked, head: report.head };
}
