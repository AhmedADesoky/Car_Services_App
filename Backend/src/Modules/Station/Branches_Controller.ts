import { Body, Controller, Get, Headers, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User, Requires } from '../../Common/Auth/Access_Decorators';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Plan_Limits } from '../../Common/Plans/Plan_Limits';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { expectedVersion } from '../Workers/Versioning';
import { polygonProblems } from './Geo';

const Lat = z.number().min(-90).max(90);
const Lng = z.number().min(-180).max(180);
const Hours = z.record(z.enum(['0', '1', '2', '3', '4', '5', '6']),
  z.array(z.object({ open: z.string().regex(/^\d{2}:\d{2}$/), close: z.string().regex(/^\d{2}:\d{2}$/) })).max(3)).optional();
const Geofence = z.object({
  lat: Lat, lng: Lng,
  radiusM: z.number().int().min(30).max(1000).default(100),
  polygon: z.array(z.tuple([Lat, Lng])).min(3).max(50).nullable().optional(),
}).strict();
const Branch_Create = z.object({
  name: z.string().trim().min(2).max(80),
  address: z.string().trim().max(200).optional(),
  phone: z.string().trim().regex(/^\+?[0-9 ]{7,20}$/).optional(),
  receiptPrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,10}$/).optional(),
  openingHours: Hours,
  geofence: Geofence.optional(),
}).strict();
const Branch_Patch = Branch_Create.omit({ geofence: true }).partial().extend({ isActive: z.boolean().optional() }).strict();

interface Branch_Row {
  id: string; name: string; address: string | null; phone: string | null; geo_center_lat: string | null; geo_center_lng: string | null;
  geofence_radius_m: number; geofence_polygon: Array<[number, number]> | null; opening_hours: unknown; receipt_prefix: string | null;
  is_active: boolean; version: number; workers: number;
}

export function branchDto(r: Branch_Row) {
  return {
    id: r.id, name: r.name, address: r.address, phone: r.phone, receiptPrefix: r.receipt_prefix, openingHours: r.opening_hours,
    isActive: r.is_active, version: r.version, workers: r.workers,
    geofence: r.geo_center_lat === null ? null : {
      lat: Number(r.geo_center_lat), lng: Number(r.geo_center_lng), radiusM: r.geofence_radius_m, polygon: r.geofence_polygon,
    },
  };
}

const SELECT_BRANCH = `SELECT b.*, (SELECT count(*)::int FROM app.worker_branches wb WHERE wb.tenant_id = b.tenant_id AND wb.branch_id = b.id) AS workers
                         FROM app.branches b`;

/** Branches + geofence (S4, BR-01..04). Branches are deactivated, never deleted. */
@Controller('branches')
export class Branches_Controller {
  constructor(private readonly db: Db_Client, private readonly limits: Plan_Limits, private readonly audit: Station_Audit) {}

  /** GET /v1/branches - every signed-in person (workers need their branch geofence for check-in). */
  @Get() @Any_User()
  list() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { rows } = await db.query<Branch_Row>(`${SELECT_BRANCH} WHERE b.tenant_id = $1 ORDER BY b.is_active DESC, b.name`, [ctx.tenantId]);
      return { items: rows.map(branchDto), usage: await this.limits.usage(db, ctx.tenantId, 'branches') };
    });
  }

  @Get(':id') @Any_User()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant(async (db) => branchDto(await this.find(db, id)));
  }

  /** POST /v1/branches - plan limit applies. */
  @Post() @Requires('branches.manage')
  create(@Body() body: unknown) {
    const input = parseBody(Branch_Create, body);
    const ctx = currentTenant();
    const warnings = input.geofence ? this.checkGeofence(input.geofence) : [];
    return this.db.inCurrentTenant(async (db) => {
      await this.limits.assert(db, ctx.tenantId, 'branches');
      await this.assertUnique(db, ctx.tenantId, input.name, input.receiptPrefix);
      const g = input.geofence;
      const { rows: [row] } = await db.query<{ id: string }>(
        `INSERT INTO app.branches (tenant_id, name, address, phone, receipt_prefix, opening_hours, geo_center_lat, geo_center_lng, geofence_radius_m, geofence_polygon)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [ctx.tenantId, input.name, input.address ?? null, input.phone ?? null, input.receiptPrefix ?? null,
          input.openingHours ? JSON.stringify(input.openingHours) : null, g?.lat ?? null, g?.lng ?? null, g?.radiusM ?? 100,
          g?.polygon ? JSON.stringify(g.polygon) : null]);
      await this.audit.record(db, ctx.tenantId, { action: 'branch.create', targetType: 'branch', targetId: row.id, details: { name: input.name } });
      return { ...branchDto(await this.find(db, row.id)), warnings };
    });
  }

  /** PATCH /v1/branches/{id} - If-Match: <version>. Re-activating a branch takes a seat again. */
  @Patch(':id') @Requires('branches.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const input = parseBody(Branch_Patch, body);
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const current = await this.find(db, id, true);
      expectedVersion(ifMatch, current.version);
      if (input.isActive === true && !current.is_active) await this.limits.assert(db, ctx.tenantId, 'branches');
      if (input.isActive === false && current.is_active) {
        const primary = await db.query(`SELECT 1 FROM app.worker_profiles WHERE tenant_id = $1 AND primary_branch_id = $2 LIMIT 1`, [ctx.tenantId, id]);
        if (primary.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'BRANCH_HAS_WORKERS', 'Move the workers whose main branch this is first');
      }
      if (input.name || input.receiptPrefix) await this.assertUnique(db, ctx.tenantId, input.name, input.receiptPrefix, id);
      await db.query(
        `UPDATE app.branches SET name = coalesce($2, name), address = coalesce($3, address), phone = coalesce($4, phone),
                receipt_prefix = coalesce($5, receipt_prefix), opening_hours = coalesce($6, opening_hours), is_active = coalesce($7, is_active),
                version = version + 1, updated_at = now()
          WHERE id = $1`,
        [id, input.name ?? null, input.address ?? null, input.phone ?? null, input.receiptPrefix ?? null,
          input.openingHours ? JSON.stringify(input.openingHours) : null, input.isActive ?? null]);
      await this.audit.record(db, ctx.tenantId, { action: 'branch.update', targetType: 'branch', targetId: id, details: { changed: Object.keys(input) } });
      return branchDto(await this.find(db, id));
    });
  }

  /** PUT /v1/branches/{id}/geofence - centre + radius (30-1000 m) and an optional polygon. */
  @Put(':id/geofence') @Requires('branches.manage')
  setGeofence(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Headers('if-match') ifMatch?: string) {
    const g = parseBody(Geofence, body);
    const ctx = currentTenant();
    const warnings = this.checkGeofence(g);
    return this.db.inCurrentTenant(async (db) => {
      const current = await this.find(db, id, true);
      expectedVersion(ifMatch, current.version);
      await db.query(
        `UPDATE app.branches SET geo_center_lat = $2, geo_center_lng = $3, geofence_radius_m = $4, geofence_polygon = $5,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, g.lat, g.lng, g.radiusM, g.polygon ? JSON.stringify(g.polygon) : null]);
      await this.audit.record(db, ctx.tenantId, { action: 'branch.geofence_update', targetType: 'branch', targetId: id,
        details: { radiusM: g.radiusM, polygonPoints: g.polygon?.length ?? 0 } });
      return { ...branchDto(await this.find(db, id)), warnings };
    });
  }

  /* --------------------------------------------------------------------------------- helpers */

  private checkGeofence(g: z.infer<typeof Geofence>): string[] {
    if (g.polygon) {
      const problems = polygonProblems(g.polygon);
      if (problems.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'GEOFENCE_INVALID', 'The check-in area is not valid', problems);
    }
    // phones report position within about 20-50 m: a very small circle refuses honest check-ins
    return g.radiusM < 50 ? ['RADIUS_BELOW_GPS_ACCURACY'] : [];
  }

  private async assertUnique(db: PoolClient, tenantId: string, name?: string, prefix?: string, exceptId?: string) {
    const { rows } = await db.query<{ name_taken: boolean; prefix_taken: boolean }>(
      `SELECT bool_or(lower(name) = lower($2)) AS name_taken, bool_or(receipt_prefix = $3) AS prefix_taken
         FROM app.branches WHERE tenant_id = $1 AND ($4::uuid IS NULL OR id <> $4)`, [tenantId, name ?? null, prefix ?? null, exceptId ?? null]);
    if (rows[0]?.name_taken) throw new Api_Error(HttpStatus.CONFLICT, 'BRANCH_NAME_TAKEN', 'Another branch has this name');
    if (rows[0]?.prefix_taken) throw new Api_Error(HttpStatus.CONFLICT, 'RECEIPT_PREFIX_TAKEN', 'Another branch uses this receipt prefix');
  }

  private async find(db: PoolClient, id: string, lock = false): Promise<Branch_Row> {
    const { rows } = await db.query<Branch_Row>(`${SELECT_BRANCH} WHERE b.id = $1${lock ? ' FOR UPDATE OF b' : ''}`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Branch not found');   // other stations: invisible (RLS)
    return rows[0];
  }
}
