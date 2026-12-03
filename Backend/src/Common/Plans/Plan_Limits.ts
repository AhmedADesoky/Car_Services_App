import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Api_Error } from '../Errors/Problem_Json_Filter';

export type Seat_Kind = 'workers' | 'branches';
export interface Seat_Usage { used: number; limit: number | null }

/**
 * Plan seat limits (spec 2.4): workers = staff accounts with a worker profile that are active, suspended or invited
 * (owners use no seat; deactivated people free their seat); branches = active branches. null limit = unlimited.
 * assert() takes a per-station advisory lock, so two people adding the last seat at the same moment cannot both win.
 */
@Injectable()
export class Plan_Limits {
  async usage(db: PoolClient, tenantId: string, kind: Seat_Kind): Promise<Seat_Usage> {
    const count = kind === 'workers'
      ? `SELECT count(*)::int FROM app.worker_profiles wp JOIN app.users u ON u.tenant_id = wp.tenant_id AND u.id = wp.user_id
          WHERE wp.tenant_id = $1 AND u.status IN ('active','suspended','invited')`
      : `SELECT count(*)::int FROM app.branches WHERE tenant_id = $1 AND is_active`;
    const { rows: [r] } = await db.query<{ limit: string | null; used: number }>(
      `SELECT (SELECT p.limits ->> $2 FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1) AS limit, (${count}) AS used`,
      [tenantId, kind]);
    const limit = r.limit == null || r.limit === 'null' ? null : Number(r.limit);
    return { used: r.used, limit: Number.isFinite(limit as number) ? limit : null };
  }

  async assert(db: PoolClient, tenantId: string, kind: Seat_Kind): Promise<Seat_Usage> {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`seats:${kind}:${tenantId}`]);
    const usage = await this.usage(db, tenantId, kind);
    if (usage.limit !== null && usage.used >= usage.limit) {
      throw new Api_Error(HttpStatus.PAYMENT_REQUIRED, 'PLAN_LIMIT_REACHED',
        `Your plan allows ${usage.limit} ${kind}. Upgrade the plan or free a seat first.`, [{ kind, ...usage }]);
    }
    return usage;
  }
}
