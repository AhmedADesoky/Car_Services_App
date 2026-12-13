import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Outbox } from '../Outbox/Outbox';

/** Notification kinds and the station preference that can switch each one off (S6). */
export const NOTIFY_KINDS = {
  'order.ready': 'orderReady',
  'attendance.late': 'lateCheckIn',
  'receipt.refund': 'refunds',
  'drawer.not_closed': 'drawerReminder',
  'ai.model_ready': 'aiModels',
  'ai.accuracy_drop': 'aiModels',
} as const;
export type Notify_Kind = keyof typeof NOTIFY_KINDS;

export interface Notify_Input {
  kind: Notify_Kind;
  permission: string;               // who gets it: active people holding this permission ...
  branchId?: string | null;         // ... and, unless station-wide, working in this branch
  titleEn: string; titleAr: string;
  data?: Record<string, string>;    // ids only
  dedupe?: string;                  // the same event never notifies a person twice
  exceptUserId?: string;            // do not tell the person who did it
}

/**
 * In-app notifications (S5) + push. Written INSIDE the business transaction (an order that rolls back notifies nobody);
 * the push goes through the outbox after commit.
 */
@Injectable()
export class Notifier {
  constructor(private readonly outbox: Outbox) {}

  async notify(db: PoolClient, tenantId: string, n: Notify_Input): Promise<number> {
    const { rows } = await db.query<{ user_id: string }>(
      `INSERT INTO app.notifications (tenant_id, user_id, kind, title_en, title_ar, data, dedupe_key)
       SELECT $1, u.id, $3, $4, $5, $6, $7 FROM app.users u
        WHERE u.status = 'active' AND ($9::uuid IS NULL OR u.id <> $9)
          AND EXISTS (SELECT 1 FROM app.user_roles ur JOIN app.role_permissions rp ON rp.role_id = ur.role_id
                       WHERE ur.user_id = u.id AND rp.permission_code = $2)
          AND ($8::uuid IS NULL
               OR EXISTS (SELECT 1 FROM app.user_roles ur JOIN app.role_permissions rp ON rp.role_id = ur.role_id
                           WHERE ur.user_id = u.id AND rp.permission_code IN ('reports.finance','settings.manage'))
               OR EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.user_id = u.id AND wb.branch_id = $8))
          AND coalesce((SELECT (s.preferences -> 'notify' ->> $10)::boolean FROM app.station_settings s WHERE s.tenant_id = $1), true)
       ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
       RETURNING user_id`,
      [tenantId, n.permission, n.kind, n.titleEn.slice(0, 200), n.titleAr.slice(0, 200), JSON.stringify(n.data ?? {}), n.dedupe ?? null,
        n.branchId ?? null, n.exceptUserId ?? null, NOTIFY_KINDS[n.kind]]);
    if (rows.length) {
      await this.outbox.enqueue(db, tenantId, 'push.send',
        { userIds: rows.map((r) => r.user_id), kind: n.kind, titleEn: n.titleEn, titleAr: n.titleAr, data: n.data ?? {} },
        n.dedupe ? `push:${n.kind}:${n.dedupe}` : undefined);
    }
    return rows.length;
  }
}
