import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Module, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Notifier } from '../../Common/Notify/Notifier';
import { Plan_Limits } from '../../Common/Plans/Plan_Limits';
import { checkLogo, logoUrl, storeLogo } from '../../Common/Storage/Station_Logo';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { DEFAULT_STAY } from '../Orders/Stay_Time';

/* --------------------------------------------------------------------------------------------- schemas */

const List_Query = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }).strict();
const Read_Schema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
const Push_Schema = z.object({ platform: z.enum(['android', 'ios']), token: z.string().min(20).max(4096).regex(/^[\w:.\-]+$/) }).strict();
const Notify_Prefs = z.object({ orderReady: z.boolean(), lateCheckIn: z.boolean(), refunds: z.boolean(), drawerReminder: z.boolean(), aiModels: z.boolean() }).partial().strict();
const Settings_Schema = z.object({
  version: z.number().int().min(0).optional(),
  receiptLogo: z.boolean().optional(),
  askRating: z.boolean().optional(),
  notify: Notify_Prefs.optional(),
  stayPricing: z.object({
    enabled: z.boolean(),
    hourlyFils: z.number().int().min(0).max(100_000),          // up to 100 KWD an hour
    freeMinutes: z.number().int().min(0).max(1440),
  }).partial().strict().optional(),
}).strict();
const Grant_Schema = z.object({ minutes: z.union([z.literal(30), z.literal(120), z.literal(1440)]), readOnly: z.boolean().default(true), includeMoney: z.boolean().default(false) }).strict();

const DEFAULT_PREFS = { receiptLogo: true, askRating: false, notify: { orderReady: true, lateCheckIn: true, refunds: true, drawerReminder: true, aiModels: true },
  stayPricing: { ...DEFAULT_STAY } };
type Prefs = typeof DEFAULT_PREFS;

/**
 * Phase 8 "Data & system" (S5 notifications, S6 settings, S7 plan & usage, S9 support access) + push token registration.
 */
@Controller()
export class System_Controller {
  constructor(private readonly db: Db_Client, private readonly audit: Station_Audit, private readonly notifier: Notifier,
              private readonly limits: Plan_Limits, private readonly storage: Storage_Service) {}

  /* ----------------------------------------------------------------------------------- S5 notifications */

  /** GET /v1/notifications - the signed-in person's inbox, newest first. */
  @Get('notifications') @Any_User()
  notifications(@Query() query: unknown) {
    const q = parseBody(List_Query, query);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      if (ctx.permissions.includes('cash.close')) await this.drawerReminders(db);
      const params: unknown[] = [ctx.userId];
      let page = '';
      if (q.cursor) {
        const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
        if (!at || !id || Number.isNaN(Date.parse(at))) throw new Api_Error(HttpStatus.BAD_REQUEST, 'CURSOR_INVALID', 'Bad cursor');
        params.push(at, id);
        page = `AND (created_at, id) < ($2::timestamptz, $3::uuid)`;
      }
      params.push(q.limit + 1);
      const { rows } = await db.query<{ id: string; kind: string; title_en: string; title_ar: string; data: Record<string, string>; created_at: Date; read_at: Date | null }>(
        `SELECT id, kind, title_en, title_ar, data, created_at, read_at FROM app.notifications
          WHERE user_id = $1 ${page} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`, params);
      const { rows: [u] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.notifications WHERE user_id = $1 AND read_at IS NULL`, [ctx.userId]);
      const items = rows.slice(0, q.limit);
      const last = items[items.length - 1];
      return {
        unread: u.n,
        items: items.map((n) => ({ id: n.id, kind: n.kind, titleEn: n.title_en, titleAr: n.title_ar, data: n.data, createdAt: n.created_at, readAt: n.read_at })),
        nextCursor: rows.length > q.limit && last ? Buffer.from(`${last.created_at.toISOString()}|${last.id}`).toString('base64url') : null,
      };
    });
  }

  @Get('notifications/unread-count') @Any_User()
  unread() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => ({
      unread: (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.notifications WHERE user_id = $1 AND read_at IS NULL`, [ctx.userId])).rows[0].n,
    }));
  }

  @Post('notifications/read') @Any_User() @HttpCode(200)
  read(@Body() body: unknown) {
    const input = parseBody(Read_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rowCount } = 'all' in input
        ? await db.query(`UPDATE app.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [ctx.userId])
        : await db.query(`UPDATE app.notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL`, [ctx.userId, input.ids]);
      return { marked: rowCount ?? 0 };
    });
  }

  /** PUT /v1/me/push-token - this phone's FCM / APNs token (one per device; a new sign-in on the device takes it over). */
  @Put('me/push-token') @Any_User() @HttpCode(204)
  async pushToken(@Body() body: unknown) {
    const input = parseBody(Push_Schema, body);
    const ctx = currentTenant();
    await this.db.inCurrentTenant((db) => db.query(
      `INSERT INTO app.push_tokens (tenant_id, device_id, user_id, platform, token) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, device_id) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, token = EXCLUDED.token, updated_at = now()`,
      [ctx.tenantId, ctx.deviceId, ctx.userId, input.platform, input.token]));
  }

  @Delete('me/push-token') @Any_User() @HttpCode(204)
  async dropPushToken() {
    const ctx = currentTenant();
    await this.db.inCurrentTenant((db) => db.query(`DELETE FROM app.push_tokens WHERE device_id = $1`, [ctx.deviceId]));
  }

  /** Yesterday a branch took money and nobody closed its drawer -> remind the people who can close it (once). */
  private async drawerReminders(db: PoolClient) {
    const ctx = currentTenant();
    const { rows } = await db.query<{ branch_id: string; name: string; day: string }>(
      `WITH y AS (SELECT ((now() AT TIME ZONE time_zone)::date - 1) AS day FROM app.tenants WHERE id = $1)
       SELECT ds.branch_id, b.name, y.day::text AS day FROM y JOIN app.daily_sales ds ON ds.day = y.day AND ds.receipts > 0
         JOIN app.branches b ON b.id = ds.branch_id
        WHERE NOT EXISTS (SELECT 1 FROM app.drawer_closes c WHERE c.branch_id = ds.branch_id AND c.business_date = y.day)
          AND NOT EXISTS (SELECT 1 FROM app.notifications n WHERE n.user_id = $2 AND n.dedupe_key = 'drawer:' || ds.branch_id || ':' || y.day)`,
      [ctx.tenantId, ctx.userId]);
    for (const r of rows) {
      await this.notifier.notify(db, ctx.tenantId, { kind: 'drawer.not_closed', permission: 'cash.close', branchId: r.branch_id,
        titleEn: `Cash drawer not closed yesterday · ${r.name}`, titleAr: `لم تُغلق الخزينة أمس · ${r.name}`,
        data: { branchId: r.branch_id, date: r.day }, dedupe: `drawer:${r.branch_id}:${r.day}` });
    }
  }

  /* ----------------------------------------------------------------------------------------- S6 settings */

  @Get('station/settings') @Any_User()
  settings() {
    return this.db.inCurrentTenant((db) => this.readSettings(db));
  }

  @Patch('station/settings') @Requires('settings.manage')
  updateSettings(@Body() body: unknown) {
    const input = parseBody(Settings_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      await db.query(`INSERT INTO app.station_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ctx.tenantId]);
      const { rows: [s] } = await db.query<{ preferences: Partial<Prefs>; version: number }>(
        `SELECT preferences, version FROM app.station_settings WHERE tenant_id = $1 FOR UPDATE`, [ctx.tenantId]);
      if (input.version !== undefined && input.version !== s.version) {
        throw new Api_Error(HttpStatus.PRECONDITION_FAILED, 'VERSION_CONFLICT', 'Someone else changed the settings just now');
      }
      const cur = merge(s.preferences);
      const next: Prefs = {
        receiptLogo: input.receiptLogo ?? cur.receiptLogo,
        askRating: input.askRating ?? cur.askRating,
        notify: { ...cur.notify, ...(input.notify ?? {}) },
        stayPricing: { ...cur.stayPricing, ...(input.stayPricing ?? {}) },
      };
      if (next.stayPricing.enabled && next.stayPricing.hourlyFils <= 0) {
        throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'STAY_PRICE_REQUIRED', 'Set the price per hour before turning it on');
      }
      await db.query(`UPDATE app.station_settings SET preferences = $2, version = version + 1, updated_at = now(), updated_by = $3 WHERE tenant_id = $1`,
        [ctx.tenantId, JSON.stringify(next), ctx.userId]);
      await this.audit.record(db, ctx.tenantId, { action: 'station.settings_update', targetType: 'station', targetId: null, details: { preferences: next } });
      return this.readSettings(db);
    });
  }

  /* ------------------------------------------------------------------------------------------ station logo */

  @Get('station/logo') @Any_User()
  logo() {
    return this.db.inCurrentTenant((db) => this.readLogo(db));
  }

  /** The owner uploads the station logo as raw PNG/JPEG bytes (the app sends a 512 px square). */
  @Put('station/logo') @Requires('settings.manage')
  async uploadLogo(@Req() req: Request) {
    const logo = checkLogo(req.body);
    const ctx = currentTenant();
    const path = await storeLogo(this.storage, ctx.tenantId, logo);
    return this.db.inCurrentTenant(async (db) => {
      const { rows: [r] } = await db.query<{ old: string | null }>(`SELECT app.set_station_logo($1) AS old`, [path]);
      await this.audit.record(db, ctx.tenantId, { action: 'station.logo_update', targetType: 'station', targetId: null, details: { bytes: logo.bytes.length, type: logo.type } });
      if (r.old && r.old !== path) await this.storage.remove([r.old]).catch(() => undefined);
      return this.readLogo(db);
    });
  }

  @Delete('station/logo') @Requires('settings.manage') @HttpCode(200)
  removeLogo() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows: [r] } = await db.query<{ old: string | null }>(`SELECT app.set_station_logo(NULL) AS old`);
      await this.audit.record(db, ctx.tenantId, { action: 'station.logo_remove', targetType: 'station', targetId: null, details: {} });
      if (r.old) await this.storage.remove([r.old]).catch(() => undefined);
      return { logoUrl: null, updatedAt: null };
    });
  }

  private async readLogo(db: PoolClient) {
    const ctx = currentTenant();
    const { rows: [t] } = await db.query<{ logo_uri: string | null; logo_updated_at: Date | null }>(
      `SELECT logo_uri, logo_updated_at FROM app.tenants WHERE id = $1`, [ctx.tenantId]);
    return { logoUrl: await logoUrl(this.storage, t?.logo_uri), updatedAt: t?.logo_uri ? t.logo_updated_at : null };
  }

  private async readSettings(db: PoolClient) {
    const ctx = currentTenant();
    const { rows: [s] } = await db.query<{ preferences: Partial<Prefs> | null; version: number }>(
      `SELECT preferences, version FROM app.station_settings WHERE tenant_id = $1`, [ctx.tenantId]);
    return {
      ...merge(s?.preferences ?? {}), version: s?.version ?? 0,
      whatsapp: { configured: process.env.MESSAGING_PROVIDER === 'whatsapp_cloud' },
      sms: { configured: ['twilio', 'kwtsms'].includes(process.env.SMS_PROVIDER ?? '') },
      knet: { mode: 'manual_reference' as const },
      push: { android: !!process.env.FCM_PROJECT_ID, ios: !!process.env.APNS_KEY_FILE },
    };
  }

  /* ------------------------------------------------------------------------------------- S7 plan & usage */

  @Get('station/plan') @Requires('settings.manage')
  plan() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows: [p] } = await db.query<{ code: string; name: string; limits: Record<string, unknown>; price_monthly: string; currency: string; status: string }>(
        `SELECT p.code, p.name, p.limits, p.price_monthly, p.currency, t.status FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1`,
        [ctx.tenantId]);
      const { rows: [scans] } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.plate_scans WHERE created_at >= date_trunc('month', now())`);
      const scanLimit = p.limits.plate_scans_month == null ? null : Number(p.limits.plate_scans_month);
      // the features this station subscribed to (names in both languages + monthly price), in catalogue order
      const { rows: features } = await db.query<{ code: string; name_en: string; name_ar: string; price_monthly: string }>(
        `SELECT f.code, f.name_en, f.name_ar, f.price_monthly FROM app.plan_features f WHERE f.code = ANY($1::text[]) ORDER BY f.sort_order, f.code`,
        [ctx.features]);
      const featuresPrice = features.reduce((sum, f) => sum + Number(f.price_monthly), 0);
      return {
        plan: { code: p.code, name: p.name, priceMonthly: Number(p.price_monthly), currency: p.currency },
        features: features.map((f) => ({ code: f.code, nameEn: f.name_en, nameAr: f.name_ar, priceMonthly: Number(f.price_monthly) })),
        totalMonthly: Math.round((Number(p.price_monthly) + featuresPrice) * 1000) / 1000,
        status: p.status, customRoles: p.limits.custom_roles === true,
        usage: {
          workers: await this.limits.usage(db, ctx.tenantId, 'workers'),
          branches: await this.limits.usage(db, ctx.tenantId, 'branches'),
          plateScansThisMonth: { used: scans.n, limit: Number.isFinite(scanLimit as number) ? scanLimit : null },
        },
      };
    });
  }

  /* ---------------------------------------------------------------------------------- S9 support access */

  @Get('station/support-access') @Requires('support_access.grant')
  supportAccess() {
    return this.db.inCurrentTenant((db) => this.grants(db));
  }

  /** POST /v1/station/support-access - let the company's support team in, for a limited time (max 24 h). */
  @Post('station/support-access') @Requires('support_access.grant') @HttpCode(201)
  grant(@Body() body: unknown) {
    const input = parseBody(Grant_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`support:${ctx.tenantId}`]);
      const active = await db.query(`SELECT 1 FROM app.support_grants WHERE revoked_at IS NULL AND expires_at > now()`);
      if (active.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'SUPPORT_ACCESS_ACTIVE', 'Support access is already on. End it first.');
      const { rows: [g] } = await db.query<{ id: string }>(
        `INSERT INTO app.support_grants (tenant_id, granted_by, expires_at, read_only, include_money)
         VALUES ($1,$2, now() + make_interval(mins => $3), $4, $5) RETURNING id`,
        [ctx.tenantId, ctx.userId, input.minutes, input.readOnly, input.includeMoney]);
      await this.audit.record(db, ctx.tenantId, { action: 'support.access_grant', targetType: 'support_grant', targetId: g.id,
        details: { minutes: input.minutes, readOnly: input.readOnly, includeMoney: input.includeMoney } });
      return this.grants(db);
    });
  }

  @Delete('station/support-access') @Requires('support_access.grant')
  revoke() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `UPDATE app.support_grants SET revoked_at = now(), revoked_by = $1 WHERE revoked_at IS NULL AND expires_at > now() RETURNING id`, [ctx.userId]);
      if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Support access is not on');
      await this.audit.record(db, ctx.tenantId, { action: 'support.access_revoke', targetType: 'support_grant', targetId: rows[0].id, details: {} });
      return this.grants(db);
    });
  }

  private async grants(db: PoolClient) {
    const { rows } = await db.query<{ id: string; created_at: Date; expires_at: Date; read_only: boolean; include_money: boolean; revoked_at: Date | null; by: string | null }>(
      `SELECT g.id, g.created_at, g.expires_at, g.read_only, g.include_money, g.revoked_at, u.display_name AS by
         FROM app.support_grants g LEFT JOIN app.users u ON u.tenant_id = g.tenant_id AND u.id = g.granted_by
        ORDER BY g.created_at DESC LIMIT 20`);
    const view = (g: typeof rows[number]) => ({ id: g.id, grantedAt: g.created_at, expiresAt: g.expires_at, readOnly: g.read_only,
      includeMoney: g.include_money, revokedAt: g.revoked_at, grantedBy: g.by });
    const active = rows.find((g) => !g.revoked_at && g.expires_at.getTime() > Date.now());
    return { active: active ? view(active) : null, history: rows.map(view) };
  }
}

function merge(p: Partial<Prefs> | null | undefined): Prefs {
  return { ...DEFAULT_PREFS, ...(p ?? {}), notify: { ...DEFAULT_PREFS.notify, ...(p?.notify ?? {}) },
    stayPricing: { ...DEFAULT_PREFS.stayPricing, ...(p?.stayPricing ?? {}) } };
}

@Module({ controllers: [System_Controller] })
export class System_Module {}
