import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Platform_Audit } from '../Common/Platform_Audit';
import { currentActor } from '../Common/Platform_Context';
import { Platform_Requires } from '../Common/Platform_Decorators';
import { Platform_Db } from '../Common/Platform_Db';

const text = (max: number) => z.string().trim().max(max);
const Plan_Schema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  nameAr: z.string().trim().min(2).max(60).optional(),
  taglineEn: text(120).optional(),
  taglineAr: text(120).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isPublic: z.boolean().optional(),
  highlight: z.boolean().optional(),
  priceMonthly: z.number().min(0).max(1_000_000).optional(),
  limits: z.object({
    branches: z.number().int().positive().nullable().optional(),
    workers: z.number().int().positive().nullable().optional(),
    plate_scans_month: z.number().int().positive().nullable().optional(),
    fine_tune: z.union([z.boolean(), z.enum(['quarterly', 'monthly'])]).optional(),
    custom_roles: z.boolean().optional(),
    import: z.boolean().optional(),
  }).strict().optional(),
  isActive: z.boolean().optional(),
}).strict();

const New_Plan_Schema = Plan_Schema.extend({
  code: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,29}$/, '2-30 lower-case letters, digits or _'),
  name: z.string().trim().min(2).max(60),
  nameAr: z.string().trim().min(2).max(60),
}).strict();

const Feature_Schema = z.object({
  nameEn: z.string().trim().min(2).max(80).optional(),
  nameAr: z.string().trim().min(2).max(80).optional(),
  descriptionEn: text(300).optional(),
  descriptionAr: text(300).optional(),
  priceMonthly: z.number().min(0).max(1_000_000).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isActive: z.boolean().optional(),
}).strict();

const PLAN_COLUMNS = `p.code, p.name, p.name_ar, p.tagline_en, p.tagline_ar, p.sort_order, p.is_public, p.highlight, p.limits, p.price_monthly,
              p.currency, p.is_active, p.updated_at`;

/** Dashboard (totals only), plans, audit log. No station business data is ever returned here. */
@Controller()
export class Overview_Controller {
  constructor(private readonly db: Platform_Db, private readonly audit: Platform_Audit) {}

  @Get('dashboard') @Platform_Requires('dashboard.view')
  async dashboard() {
    const [byStatus, byPlan, requests, monthly, totals, recentRequests] = await Promise.all([
      this.db.query(`SELECT status::text AS status, count(*)::int AS count FROM app.tenants WHERE status <> 'deleted' GROUP BY status`),
      this.db.query(`SELECT p.code AS plan, count(t.id)::int AS count FROM app.plans p
                       LEFT JOIN app.tenants t ON t.plan_id = p.id AND t.status NOT IN ('deleted') GROUP BY p.code ORDER BY p.code`),
      this.db.query(`SELECT status::text AS status, count(*)::int AS count FROM app.station_requests GROUP BY status`),
      this.db.query(`SELECT to_char(m, 'YYYY-MM') AS month,
                            (SELECT count(*)::int FROM app.tenants t WHERE date_trunc('month', t.created_at) = m) AS stations,
                            (SELECT count(*)::int FROM app.station_requests r WHERE date_trunc('month', r.created_at) = m) AS requests
                       FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') m
                      ORDER BY m`),
      this.db.query(`SELECT coalesce(sum(active_users), 0)::int AS active_users, coalesce(sum(invited_users), 0)::int AS invited_users,
                            coalesce(sum(devices), 0)::int AS devices FROM app.platform_tenant_counts()`),
      this.db.query(`SELECT id, business_name, plan_code, status::text AS status, created_at FROM app.station_requests
                      ORDER BY created_at DESC LIMIT 5`),
    ]);
    return { stationsByStatus: byStatus, stationsByPlan: byPlan, requestsByStatus: requests, monthly, totals: totals[0], recentRequests };
  }

  @Get('plans') @Platform_Requires('stations.view')
  plans() {
    return this.db.query(
      `SELECT ${PLAN_COLUMNS},
              (SELECT count(*)::int FROM app.tenants t WHERE t.plan_id = p.id AND t.status <> 'deleted') AS stations
         FROM app.plans p ORDER BY p.sort_order, p.price_monthly, p.code`);
  }

  /** A new plan (shown on the public website at once if active + public). */
  @Post('plans') @HttpCode(201) @Platform_Requires('plans.manage')
  createPlan(@Body() body: unknown) {
    const input = parseBody(New_Plan_Schema, body);
    const actor = currentActor();
    return this.db.tx(async (tx) => {
      const exists = await tx.query(`SELECT 1 FROM app.plans WHERE code = $1`, [input.code]);
      if (exists.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'PLAN_CODE_TAKEN', 'A plan with this code already exists');
      await tx.query(
        `INSERT INTO app.plans (code, name, name_ar, tagline_en, tagline_ar, sort_order, is_public, highlight, limits, price_monthly, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
        [input.code, input.name, input.nameAr, input.taglineEn ?? null, input.taglineAr ?? null, input.sortOrder ?? 10, input.isPublic ?? true,
          input.highlight ?? false, JSON.stringify(input.limits ?? {}), input.priceMonthly ?? 0, input.isActive ?? true]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'plan.create', targetType: 'plan',
        targetId: input.code, details: { plan: input }, ip: actor.ip });
      return { code: input.code };
    });
  }

  @Get('plan-features') @Platform_Requires('stations.view')
  features() {
    return this.db.query(
      `SELECT f.code, f.name_en, f.name_ar, f.description_en, f.description_ar, f.price_monthly, f.needs_limit, f.sort_order, f.is_active, f.updated_at,
              (SELECT count(*)::int FROM app.tenants t WHERE f.code = ANY(t.features) AND t.status <> 'deleted') AS stations
         FROM app.plan_features f ORDER BY f.sort_order, f.code`);
  }

  /** Names, description and price of a feature. The list of features itself is fixed by the code (each one switches real screens). */
  @Patch('plan-features/:code') @Platform_Requires('plans.manage')
  updateFeature(@Param('code') code: string, @Body() body: unknown) {
    const input = parseBody(Feature_Schema, body);
    const actor = currentActor();
    return this.db.tx(async (tx) => {
      const before = (await tx.query(`SELECT name_en, name_ar, description_en, description_ar, price_monthly, sort_order, is_active
                                        FROM app.plan_features WHERE code = $1 FOR UPDATE`, [code])).rows[0];
      if (!before) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Feature not found');
      await tx.query(
        `UPDATE app.plan_features SET name_en = coalesce($2, name_en), name_ar = coalesce($3, name_ar), description_en = coalesce($4, description_en),
                description_ar = coalesce($5, description_ar), price_monthly = coalesce($6, price_monthly), sort_order = coalesce($7, sort_order),
                is_active = coalesce($8, is_active), updated_at = now()
          WHERE code = $1`,
        [code, input.nameEn ?? null, input.nameAr ?? null, input.descriptionEn ?? null, input.descriptionAr ?? null, input.priceMonthly ?? null,
          input.sortOrder ?? null, input.isActive ?? null]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'plan_feature.update', targetType: 'plan_feature',
        targetId: code, details: { before, change: input }, ip: actor.ip });
      return { ok: true };
    });
  }

  @Patch('plans/:code') @Platform_Requires('plans.manage')
  updatePlan(@Param('code') code: string, @Body() body: unknown) {
    const input = parseBody(Plan_Schema, body);
    const actor = currentActor();
    return this.db.tx(async (tx) => {
      const before = (await tx.query(`SELECT name, name_ar, tagline_en, tagline_ar, sort_order, is_public, highlight, limits, price_monthly, is_active
                                        FROM app.plans WHERE code = $1 FOR UPDATE`, [code])).rows[0];
      if (!before) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Plan not found');
      await tx.query(
        `UPDATE app.plans SET name = coalesce($2, name), price_monthly = coalesce($3, price_monthly),
                limits = CASE WHEN $4::jsonb IS NULL THEN limits ELSE limits || $4::jsonb END, is_active = coalesce($5, is_active),
                name_ar = coalesce($6, name_ar), tagline_en = coalesce($7, tagline_en), tagline_ar = coalesce($8, tagline_ar),
                sort_order = coalesce($9, sort_order), is_public = coalesce($10, is_public), highlight = coalesce($11, highlight), updated_at = now()
          WHERE code = $1`,
        [code, input.name ?? null, input.priceMonthly ?? null, input.limits ? JSON.stringify(input.limits) : null, input.isActive ?? null,
          input.nameAr ?? null, input.taglineEn ?? null, input.taglineAr ?? null, input.sortOrder ?? null, input.isPublic ?? null, input.highlight ?? null]);
      await this.audit.record(tx, { actorId: actor.id, actorEmail: actor.email, action: 'plan.update', targetType: 'plan',
        targetId: code, details: { before, change: input }, ip: actor.ip });
      return { ok: true };
    });
  }

  @Get('audit-logs') @Platform_Requires('audit.view')
  auditLogs(@Query('before') before?: string, @Query('action') action?: string) {
    const beforeSeq = before && /^\d+$/.test(before) ? before : null;
    return this.db.query(
      `SELECT seq, actor_email, action, target_type, target_id, tenant_id, details, ip, at FROM app.platform_audit_logs
        WHERE ($1::bigint IS NULL OR seq < $1) AND ($2::text IS NULL OR action LIKE $2 || '%')
        ORDER BY seq DESC LIMIT 100`, [beforeSeq, action?.slice(0, 40) || null]);
  }

  @Get('audit-logs/verify') @Platform_Requires('audit.view')
  verifyAudit() {
    return this.audit.verify();
  }
}
