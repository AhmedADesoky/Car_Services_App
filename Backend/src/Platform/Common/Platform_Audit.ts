import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { PoolClient } from 'pg';
import { Platform_Db } from './Platform_Db';

export interface Platform_Audit_Entry {
  actorId: string | null;
  actorEmail: string | null;
  action: string;          // e.g. station.create
  targetType: string;      // station | request | staff | role | plan | session
  targetId?: string | null;
  tenantId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Deterministic JSON (sorted keys) so the hash can be recomputed exactly when verifying. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`).join(',')}}`;
}

export function auditHash(prevHash: string, seq: number, entry: Platform_Audit_Entry, at: string, version = 1): string {
  const body = canonical({
    seq, actorId: entry.actorId, action: entry.action, targetType: entry.targetType, targetId: entry.targetId ?? null,
    tenantId: entry.tenantId ?? null, details: entry.details ?? {}, at,
    ...(version === 2 ? { hashVersion: 2, actorEmail: entry.actorEmail, ip: entry.ip ?? null } : {}),
  });
  return createHash('sha256').update(prevHash + body).digest('hex');
}

/** Append in the mutation's transaction so the audit and the mutation commit together. */
export async function recordPlatformAudit(tx: Pick<PoolClient, 'query'>, entry: Platform_Audit_Entry): Promise<void> {
  const { rows: [head] } = await tx.query<{ last_seq: string; last_hash: string }>(
    `SELECT last_seq, last_hash FROM app.platform_audit_head WHERE id = 1 FOR UPDATE`);
  if (!head) throw new Error('Company audit head is missing');
  const seq = Number(head.last_seq) + 1;
  if (!Number.isSafeInteger(seq)) throw new Error('Company audit sequence is out of range');
  const at = new Date().toISOString();
  const hash = auditHash(head.last_hash, seq, entry, at, 2);
  await tx.query(
    `INSERT INTO app.platform_audit_logs
       (seq, actor_id, actor_email, action, target_type, target_id, tenant_id, details, ip, at, prev_hash, hash, hash_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,2)`,
    [seq, entry.actorId, entry.actorEmail, entry.action, entry.targetType, entry.targetId ?? null, entry.tenantId ?? null,
      JSON.stringify(entry.details ?? {}), entry.ip ?? null, at, head.last_hash, hash]);
  await tx.query(`UPDATE app.platform_audit_head SET last_seq = $1, last_hash = $2 WHERE id = 1`, [seq, hash]);
}

/** Verify against the caller's consistent read snapshot. */
export async function verifyPlatformAudit(tx: Pick<PoolClient, 'query'>): Promise<{ checked: number; brokenAt: number | null }> {
  const { rows } = await tx.query<{
    seq: string; actor_id: string | null; actor_email: string | null; action: string; target_type: string; target_id: string | null;
    tenant_id: string | null; details: Record<string, unknown>; ip: string | null; at: Date; prev_hash: string; hash: string;
    hash_version: number;
  }>(`SELECT seq, actor_id, actor_email, action, target_type, target_id, tenant_id, details, ip, at, prev_hash, hash, hash_version
        FROM app.platform_audit_logs ORDER BY seq`);
  let prev = 'GENESIS';
  let seq = 0;
  for (const row of rows) {
    seq++;
    const expected = auditHash(prev, seq, {
      actorId: row.actor_id, actorEmail: row.actor_email, action: row.action, targetType: row.target_type,
      targetId: row.target_id, tenantId: row.tenant_id, details: row.details, ip: row.ip,
    }, row.at.toISOString(), row.hash_version);
    if (Number(row.seq) !== seq || row.prev_hash !== prev || row.hash !== expected) {
      return { checked: rows.length, brokenAt: seq };
    }
    prev = row.hash;
  }
  const { rows: [head] } = await tx.query<{ last_seq: string; last_hash: string }>(
    `SELECT last_seq, last_hash FROM app.platform_audit_head WHERE id = 1`);
  const validHead = head && Number(head.last_seq) === seq && head.last_hash === prev;
  return { checked: rows.length, brokenAt: validHead ? null : seq + 1 };
}

/** Append-only, hash-chained company audit log. Call it INSIDE the business transaction. */
@Injectable()
export class Platform_Audit {
  constructor(private readonly db: Platform_Db) {}

  record(tx: PoolClient, entry: Platform_Audit_Entry): Promise<void> {
    return recordPlatformAudit(tx, entry);
  }

  /** Recomputes the whole chain. Returns the first broken seq, or null when intact. */
  async verify(): Promise<{ checked: number; brokenAt: number | null }> {
    return this.db.tx(async (tx) => {
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      return verifyPlatformAudit(tx);
    });
  }
}
