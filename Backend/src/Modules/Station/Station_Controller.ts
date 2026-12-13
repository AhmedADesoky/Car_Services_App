import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Plan_Limits } from '../../Common/Plans/Plan_Limits';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Catalog_Service } from '../Catalog/Catalog_Service';
import { expectedVersion } from '../Workers/Versioning';

const GOVERNORATES = ['capital', 'hawalli', 'farwaniya', 'mubarak_al_kabeer', 'ahmadi', 'jahra'] as const;
const Profile_Schema = z.object({
  displayNameAr: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().regex(/^\+?[0-9 ]{7,20}$/).optional(),
  address: z.string().trim().max(200).optional(),
  governorate: z.enum(GOVERNORATES).optional(),
  workingDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
}).strict();
const Tax_Schema = z.object({
  enabled: z.boolean(),
  ratePct: z.number().min(0).max(25).multipleOf(0.01),
  pricesIncludeTax: z.boolean().default(false),   // false: tax added on top of the price; true: the price includes it
}).strict().refine((t) => t.enabled || t.ratePct === 0, { message: 'ratePct must be 0 when tax is off' });

interface Settings_Row { profile: Record<string, unknown>; tax: Record<string, unknown>; setup_completed_at: Date | null; version: number }

/**
 * S3 owner set-up wizard: station details -> tax -> first branch -> done. Each step can be saved alone; the app
 * resumes at the first unfinished step. Kuwait has no VAT today, so tax starts off (a station can enable it later).
 */
@Controller('station')
export class Station_Controller {
  constructor(private readonly db: Db_Client, private readonly limits: Plan_Limits, private readonly audit: Station_Audit,
              private readonly catalog: Catalog_Service) {}

  /** GET /v1/station/setup - where the owner is in the wizard. */
  @Get('setup') @Any_User()
  setup() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant((db) => this.state(db, ctx.tenantId));
  }

  /** PUT /v1/station/setup/profile - step 1. */
  @Put('setup/profile') @Requires('settings.manage')
  saveProfile(@Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Profile_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const current = await this.settings(db, ctx.tenantId);
      expectedVersion(ifMatch, current.version);
      await db.query(
        `UPDATE app.station_settings SET profile = profile || $2::jsonb, version = version + 1, updated_at = now(), updated_by = $3 WHERE tenant_id = $1`,
        [ctx.tenantId, JSON.stringify(input), ctx.userId]);
      await this.audit.record(db, ctx.tenantId, { action: 'station.profile_update', targetType: 'station', targetId: ctx.tenantId, details: { changed: Object.keys(input) } });
      return this.state(db, ctx.tenantId);
    });
  }

  /** PUT /v1/station/setup/tax - step 2. */
  @Put('setup/tax') @Requires('settings.manage')
  saveTax(@Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Tax_Schema, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const current = await this.settings(db, ctx.tenantId);
      expectedVersion(ifMatch, current.version);
      await db.query(
        `UPDATE app.station_settings SET tax = $2::jsonb || jsonb_build_object('confirmed', true), version = version + 1, updated_at = now(), updated_by = $3
          WHERE tenant_id = $1`, [ctx.tenantId, JSON.stringify(input), ctx.userId]);
      // the versioned rate is what prices use from now on (orders snapshot it)
      await this.catalog.setTaxRate(db, ctx.tenantId, 'standard', input.enabled ? input.ratePct : 0, null, ctx.userId, input.pricesIncludeTax);
      await this.audit.record(db, ctx.tenantId, { action: 'station.tax_update', targetType: 'station', targetId: ctx.tenantId, details: input });
      return this.state(db, ctx.tenantId);
    });
  }

  /** POST /v1/station/setup/complete - needs details, tax and at least one active branch with a check-in area. */
  @Post('setup/complete') @Requires('settings.manage') @HttpCode(200)
  complete() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const state = await this.state(db, ctx.tenantId);
      const missing = Object.entries(state.steps).filter(([, done]) => !done).map(([step]) => step);
      if (missing.length) throw new Api_Error(HttpStatus.CONFLICT, 'SETUP_INCOMPLETE', 'Finish every set-up step first', missing);
      if (!state.completedAt) {
        await db.query(`UPDATE app.station_settings SET setup_completed_at = now(), version = version + 1 WHERE tenant_id = $1`, [ctx.tenantId]);
        await this.audit.record(db, ctx.tenantId, { action: 'station.setup_complete', targetType: 'station', targetId: ctx.tenantId });
      }
      return this.state(db, ctx.tenantId);
    });
  }

  /** GET /v1/station/usage - plan seats (W1 header "8 / 10", S7). */
  @Get('usage') @Any_User()
  usage() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => ({
      workers: await this.limits.usage(db, ctx.tenantId, 'workers'),
      branches: await this.limits.usage(db, ctx.tenantId, 'branches'),
    }));
  }

  /* --------------------------------------------------------------------------------- helpers */

  private async settings(db: PoolClient, tenantId: string): Promise<Settings_Row> {
    await db.query(`INSERT INTO app.station_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`, [tenantId]);
    return (await db.query<Settings_Row>(
      `SELECT profile, tax, setup_completed_at, version FROM app.station_settings WHERE tenant_id = $1 FOR UPDATE`, [tenantId])).rows[0];
  }

  private async state(db: PoolClient, tenantId: string) {
    const s = await this.settings(db, tenantId);
    const { rows: [station] } = await db.query<{ station_code: string; display_name: string; currency: string; time_zone: string; default_locale: string }>(
      `SELECT station_code, display_name, currency, time_zone, default_locale FROM app.tenants WHERE id = $1`, [tenantId]);
    const branch = await db.query(
      `SELECT 1 FROM app.branches WHERE tenant_id = $1 AND is_active AND geo_center_lat IS NOT NULL LIMIT 1`, [tenantId]);
    const profile = s.profile as { displayNameAr?: string; phone?: string; governorate?: string };
    const steps = {
      details: !!(profile.displayNameAr && profile.phone && profile.governorate),
      tax: (s.tax as { confirmed?: boolean }).confirmed === true,
      branch: (branch.rowCount ?? 0) > 0,
    };
    return {
      station: { code: station.station_code, displayName: station.display_name, currency: station.currency, timeZone: station.time_zone,
        defaultLocale: station.default_locale },
      profile: s.profile, tax: s.tax, steps, completedAt: s.setup_completed_at, version: s.version,
      nextStep: !steps.details ? 'details' : !steps.tax ? 'tax' : !steps.branch ? 'branch' : s.setup_completed_at ? null : 'finish',
    };
  }
}
