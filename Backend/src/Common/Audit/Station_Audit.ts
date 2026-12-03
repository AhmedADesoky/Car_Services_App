import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { chainHash } from '../Security/Hash_Chain';
import { tenantStore } from '../Tenant_Context/Tenant_Store';

export interface Station_Audit_Entry {
  action: string;                  // e.g. auth.password_change, role.create, user.unlock
  targetType: string;              // user | role | station | session
  targetId?: string | null;
  details?: Record<string, unknown>;
  /** Defaults to the signed-in user of the request; 'system' for public flows, 'platform' for company staff. */
  actorKind?: 'user' | 'system' | 'platform';
  actorUserId?: string | null;
  deviceId?: string | null;
  ip?: string | null;
}

export interface Audit_Row {
  seq: string; actor_kind: string; actor_user_id: string | null; device_id: string | null; ip: string | null;
  action: string; target_type: string; target_id: string | null; details: Record<string, unknown>;
  at: Date; prev_hash: string; hash: string;
}

/** The hashed body of one entry. Change it only with a new chain version: old rows must still verify. */
function linkBody(seq: number, row: Omit<Audit_Row, 'seq' | 'prev_hash' | 'hash' | 'at'> & { at: string }) {
  return {
    v: 1, seq, actorKind: row.actor_kind, actorUserId: row.actor_user_id, deviceId: row.device_id, ip: row.ip,
    action: row.action, targetType: row.target_type, targetId: row.target_id, details: row.details ?? {}, at: row.at,
  };
}

/**
 * Station audit log (#4): append-only and hash-chained per station, so any edited, removed or re-ordered row is
 * detected by verify(). Call record() INSIDE the business transaction: the change and its audit row commit together.
 * Personal data stays out of `details` (ids and codes only).
 */
@Injectable()
export class Station_Audit {
  async record(db: PoolClient, tenantId: string, entry: Station_Audit_Entry): Promise<number> {
    const ctx = tenantStore.getStore()?.context;
    const actorKind = entry.actorKind ?? (ctx ? 'user' : 'system');
    const row = {
      actor_kind: actorKind,
      actor_user_id: entry.actorUserId !== undefined ? entry.actorUserId : actorKind === 'user' ? ctx?.userId ?? null : null,
      device_id: entry.deviceId !== undefined ? entry.deviceId : ctx?.deviceId ?? null,
      ip: entry.ip !== undefined ? entry.ip : ctx?.ip ?? null,
      action: entry.action, target_type: entry.targetType, target_id: entry.targetId ?? null, details: entry.details ?? {},
    };
    await db.query(`INSERT INTO app.audit_heads (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenantId]);
    // FOR UPDATE serialises writers of ONE station; other stations are not blocked.
    const { rows: [head] } = await db.query<{ last_seq: string; last_hash: string }>(
      `SELECT last_seq, last_hash FROM app.audit_heads WHERE tenant_id = $1 FOR UPDATE`, [tenantId]);
    const seq = Number(head.last_seq) + 1;
    const at = new Date().toISOString();
    const hash = chainHash(head.last_hash, linkBody(seq, { ...row, at }));
    await db.query(
      `INSERT INTO app.audit_logs (tenant_id, seq, actor_kind, actor_user_id, device_id, ip, action, target_type, target_id, details, at, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [tenantId, seq, row.actor_kind, row.actor_user_id, row.device_id, row.ip, row.action, row.target_type, row.target_id,
        JSON.stringify(row.details), at, head.last_hash, hash]);
    await db.query(`UPDATE app.audit_heads SET last_seq = $2, last_hash = $3 WHERE tenant_id = $1`, [tenantId, seq, hash]);
    return seq;
  }

  /** Recomputes the station's whole chain and checks the head. brokenAt = first bad seq (null when intact). */
  async verify(db: PoolClient, tenantId: string): Promise<{ checked: number; brokenAt: number | null; lastSeq: number }> {
    const { rows } = await db.query<Audit_Row>(
      `SELECT seq, actor_kind, actor_user_id, device_id, ip, action, target_type, target_id, details, at, prev_hash, hash
         FROM app.audit_logs WHERE tenant_id = $1 ORDER BY seq`, [tenantId]);
    const head = (await db.query<{ last_seq: string; last_hash: string }>(
      `SELECT last_seq, last_hash FROM app.audit_heads WHERE tenant_id = $1`, [tenantId])).rows[0];
    let prev = 'GENESIS';
    let expectedSeq = 1;
    for (const row of rows) {
      const seq = Number(row.seq);
      const expected = chainHash(prev, linkBody(seq, { ...row, at: new Date(row.at).toISOString() }));
      if (seq !== expectedSeq || row.prev_hash !== prev || row.hash !== expected) {
        return { checked: rows.length, brokenAt: seq, lastSeq: Number(head?.last_seq ?? 0) };
      }
      prev = row.hash;
      expectedSeq++;
    }
    // rows removed from the END are caught by the head
    const lastSeq = Number(head?.last_seq ?? 0);
    if (lastSeq !== rows.length || (head && head.last_hash !== prev)) return { checked: rows.length, brokenAt: rows.length + 1, lastSeq };
    return { checked: rows.length, brokenAt: null, lastSeq };
  }
}
