import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { describeAudit } from '../../Common/Audit/Audit_Text';
import { Audit_Row, Station_Audit } from '../../Common/Audit/Station_Audit';
import { Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

const List_Query = z.object({
  beforeSeq: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().regex(/^[a-z_.]+$/).max(60).optional(),
  category: z.enum(['money', 'team', 'sign_ins', 'settings']).optional(),
});

/** Screen 26 filter chips -> action prefixes. */
const CATEGORIES: Record<string, string[]> = {
  money: ['receipt.%', 'cash.%', 'journal.%'],
  team: ['worker.%', 'staff.%', 'attendance.%', 'role.%', 'user.%'],
  sign_ins: ['session.%', 'auth.%'],
  settings: ['station.%', 'branch.%', 'service.%', 'support.%', 'data.%', 'customer.%', 'vehicle.%'],
};

/** Station audit log (#4): owners and accountants read it; nobody can change it. */
@Controller('audit')
export class Audit_Controller {
  constructor(private readonly db: Db_Client, private readonly audit: Station_Audit) {}

  /** GET /v1/audit?beforeSeq=&limit=&action= - newest first, paged by sequence number. */
  @Get() @Requires('audit.view')
  list(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows } = await db.query<Audit_Row & { actor_name: string | null }>(
        `SELECT a.seq, a.actor_kind, a.actor_user_id, u.display_name AS actor_name, a.device_id, a.action, a.target_type, a.target_id,
                a.details, a.at, a.hash
           FROM app.audit_logs a LEFT JOIN app.users u ON u.tenant_id = a.tenant_id AND u.id = a.actor_user_id
          WHERE a.tenant_id = $1 AND ($2::bigint IS NULL OR a.seq < $2) AND ($3::text IS NULL OR a.action = $3)
            AND ($5::text[] IS NULL OR a.action LIKE ANY($5))
          ORDER BY a.seq DESC LIMIT $4`,
        [ctx.tenantId, q.beforeSeq ?? null, q.action ?? null, q.limit, q.category ? CATEGORIES[q.category] : null]);
      return {
        items: rows.map((r) => ({ seq: Number(r.seq), actorKind: r.actor_kind, actorUserId: r.actor_user_id, actorName: r.actor_name,
          deviceId: r.device_id, action: r.action, targetType: r.target_type, targetId: r.target_id, details: r.details, at: r.at, hash: r.hash,
          text: describeAudit(r.action, r.details) })),
        nextBeforeSeq: rows.length === q.limit ? Number(rows[rows.length - 1].seq) : null,
      };
    });
  }

  /** GET /v1/audit/verify - recompute the whole hash chain; brokenAt is the first tampered entry (null = intact). */
  @Get('verify') @Requires('audit.view')
  verify() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => ({ ...(await this.audit.verify(db, ctx.tenantId)), verifiedAt: new Date().toISOString() }));
  }
}
