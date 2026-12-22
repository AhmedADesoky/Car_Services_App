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
  // a Date is stored in jsonb as its ISO text: hash it the same way (Object.keys(new Date()) is empty)
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`).join(',')}}`;
}

/**
 * Entries written before 15 Dec 2026 were hashed by an older canonical() that turned a Date into {} (the stored jsonb
 * holds its ISO text). Found by the 21 Dec 2026 security audit (seq 512 and 551, both station.trial_change). For those
 * entries only, verify() also accepts that old form; every later entry must match the current form exactly.
 */
const LEGACY_DATE_HASH_BEFORE = Date.parse('2026-12-15T00:00:00Z');
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
function legacyDetails(value: unknown): unknown {
  if (typeof value === 'string' && ISO_TIME.test(value)) return {};
  if (Array.isArray(value)) return value.map(legacyDetails);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, legacyDetails(v)]));
  return value;
}

export function auditHash(prevHash: string, seq: number, entry: Platform_Audit_Entry, at: string): string {
  const body = canonical({
    seq, actorId: entry.actorId, action: entry.action, targetType: entry.targetType, targetId: entry.targetId ?? null,
    tenantId: entry.tenantId ?? null, details: entry.details ?? {}, at,
  });
  return createHash('sha256').update(prevHash + body).digest('hex');
}

/** Append-only, hash-chained company audit log. Call it INSIDE the business transaction. */
@Injectable()
export class Platform_Audit {
  constructor(private readonly db: Platform_Db) {}

  async record(tx: PoolClient, entry: Platform_Audit_Entry): Promise<void> {
    const { rows } = await tx.query<{ last_seq: string; last_hash: string }>(
      `SELECT last_seq, last_hash FROM app.platform_audit_head WHERE id = 1 FOR UPDATE`,
    );
    const seq = Number(rows[0].last_seq) + 1;
    const at = new Date().toISOString();
    const hash = auditHash(rows[0].last_hash, seq, entry, at);
    await tx.query(
      `INSERT INTO app.platform_audit_logs (seq, actor_id, actor_email, action, target_type, target_id, tenant_id, details, ip, at, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [seq, entry.actorId, entry.actorEmail, entry.action, entry.targetType, entry.targetId ?? null, entry.tenantId ?? null,
        JSON.stringify(entry.details ?? {}), entry.ip ?? null, at, rows[0].last_hash, hash],
    );
    await tx.query(`UPDATE app.platform_audit_head SET last_seq = $1, last_hash = $2 WHERE id = 1`, [seq, hash]);
  }

  /** Recomputes the whole chain. Returns the first broken seq, or null when intact. */
  async verify(): Promise<{ checked: number; brokenAt: number | null; legacyHashed: number[] }> {
    const rows = await this.db.query<{
      seq: string; actor_id: string | null; action: string; target_type: string; target_id: string | null;
      tenant_id: string | null; details: Record<string, unknown>; at: Date; prev_hash: string; hash: string;
    }>(`SELECT seq, actor_id, action, target_type, target_id, tenant_id, details, at, prev_hash, hash
          FROM app.platform_audit_logs ORDER BY seq`);
    let prev = 'GENESIS';
    const legacyHashed: number[] = [];
    for (const row of rows) {
      const at = new Date(row.at);
      const entry = { actorId: row.actor_id, actorEmail: null, action: row.action, targetType: row.target_type,
        targetId: row.target_id, tenantId: row.tenant_id, details: row.details };
      let ok = row.prev_hash === prev && row.hash === auditHash(prev, Number(row.seq), entry, at.toISOString());
      if (!ok && row.prev_hash === prev && at.getTime() < LEGACY_DATE_HASH_BEFORE
          && row.hash === auditHash(prev, Number(row.seq), { ...entry, details: legacyDetails(row.details) as Record<string, unknown> }, at.toISOString())) {
        ok = true;
        legacyHashed.push(Number(row.seq));
      }
      if (!ok) return { checked: rows.length, brokenAt: Number(row.seq), legacyHashed };
      prev = row.hash;
    }
    return { checked: rows.length, brokenAt: null, legacyHashed };
  }
}
