import { Body, Controller, Get, Header, Headers, HttpStatus, Param, Patch, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import { Requires } from '../../Common/Auth/Access_Decorators';
import {
  inStationAccessTransaction,
  lockStationAccessChanges,
  requireCurrentStationPermission,
} from '../../Common/Auth/Station_Access_Write';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Patch_Branch_Details } from './Branch_Details';
import { Branch_Geofence, Geofence } from './Branch_Geofence';

const List_Branches = z
  .object({
    cursor: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.int().max(100))
      .default(50),
  })
  .strict();

interface Branch_Summary {
  id: string;
  name: string;
  isActive: boolean;
  version: number;
  geofence: Branch_Geofence | null;
  details: Record<string, unknown>;
}

const Branch_Parameters = z.object({ id: z.uuid() });
const Branch_Version = z
  .string()
  .regex(/^"[1-9][0-9]{0,9}"$/)
  .transform((etag) => Number(etag.slice(1, -1)))
  .pipe(z.int().max(2_147_483_647));

function requestedBranchVersion(etag: string | undefined): number {
  if (etag === undefined) {
    throw new Api_Error(HttpStatus.PRECONDITION_REQUIRED, 'VERSION_REQUIRED', 'Supply the current branch version');
  }
  return parseBody(Branch_Version, etag);
}

@Controller('branches')
export class Branches_Controller {
  constructor(
    private readonly db: Db_Client,
    private readonly audit: Audit_Service,
  ) {}

  @Get()
  @Requires('branches.manage')
  @Header('Cache-Control', 'no-store')
  async list(@Query() query: unknown) {
    const { cursor, limit } = parseBody(List_Branches, query);
    const { tenantId } = currentTenant();

    return this.db.inCurrentTenant(async (db) => {
      if (cursor) {
        const anchor = await db.query('SELECT id FROM app.branches WHERE tenant_id = $1 AND id = $2', [
          tenantId,
          cursor,
        ]);
        if (anchor.rowCount !== 1) {
          throw new Api_Error(HttpStatus.BAD_REQUEST, 'INVALID_CURSOR', 'The branch cursor is invalid');
        }
      }

      const { rows } = await db.query<Branch_Summary>(
        `SELECT id, name, is_active AS "isActive", version,
                jsonb_strip_nulls(jsonb_build_object('address', address, 'phone', phone,
                  'openingHours', opening_hours, 'receiptPrefix', receipt_prefix)) AS details,
                CASE WHEN geofence_polygon IS NOT NULL THEN jsonb_build_object('polygon', geofence_polygon)
                     WHEN geo_center_lat IS NOT NULL THEN jsonb_build_object(
                       'center', jsonb_build_object('latitude', geo_center_lat, 'longitude', geo_center_lng),
                       'radiusMeters', geofence_radius_m
                     )
                 END AS geofence
           FROM app.branches
          WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid)
          ORDER BY id
          LIMIT $3`,
        [tenantId, cursor ?? null, limit + 1],
      );

      const items = rows.slice(0, limit).map(({ details, ...branch }) => ({ ...branch, ...details }));
      return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
    });
  }

  @Patch(':id')
  @Requires('branches.manage')
  @Header('Cache-Control', 'no-store')
  async editDetails(
    @Param() params: unknown,
    @Headers('if-match') etag: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { id } = parseBody(Branch_Parameters, params);
    const version = requestedBranchVersion(etag);
    const patch = parseBody(Patch_Branch_Details, body);
    const context = currentTenant();

    const updated = await inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, context);
      await requireCurrentStationPermission(db, context, 'branches.manage');
      const current = await db.query<{ version: number }>(
        'SELECT version FROM app.branches WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
        [context.tenantId, id],
      );
      if (!current.rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'BRANCH_NOT_FOUND', 'Branch not found');
      if (current.rows[0].version !== version) {
        throw new Api_Error(
          HttpStatus.PRECONDITION_FAILED,
          'VERSION_MISMATCH',
          'The branch changed. Reopen it and try again',
        );
      }
      const {
        rows: [branch],
      } = await db.query(
        `UPDATE app.branches
            SET name = coalesce($3::jsonb ->> 'name', name),
                address = CASE WHEN $3::jsonb ? 'address' THEN $3::jsonb ->> 'address' ELSE address END,
                phone = CASE WHEN $3::jsonb ? 'phone' THEN $3::jsonb ->> 'phone' ELSE phone END,
                opening_hours = CASE WHEN $3::jsonb ? 'openingHours'
                  THEN nullif($3::jsonb -> 'openingHours', 'null'::jsonb) ELSE opening_hours END,
                receipt_prefix = CASE WHEN $3::jsonb ? 'receiptPrefix' THEN $3::jsonb ->> 'receiptPrefix' ELSE receipt_prefix END,
                version = version + 1
          WHERE tenant_id = $1 AND id = $2
          RETURNING id, version, name, address, phone, opening_hours AS "openingHours", receipt_prefix AS "receiptPrefix"`,
        [context.tenantId, id, JSON.stringify(patch)],
      );
      await this.audit.record(db, { action: 'branch.details_update', targetId: id });
      return branch;
    });

    response.setHeader('ETag', `"${updated.version}"`);
    return updated;
  }

  @Put(':id/geofence')
  @Requires('branches.manage')
  @Header('Cache-Control', 'no-store')
  async replaceGeofence(
    @Param() params: unknown,
    @Headers('if-match') etag: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { id } = parseBody(Branch_Parameters, params);
    const version = requestedBranchVersion(etag);
    const geofence = parseBody(Geofence, body);
    const circular = 'center' in geofence ? geofence : null;
    const polygon = 'polygon' in geofence ? geofence.polygon : null;
    const context = currentTenant();

    const updatedVersion = await inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, context);
      await requireCurrentStationPermission(db, context, 'branches.manage');
      const {
        rows: [changed],
      } = await db.query<{ version: number }>(
        `UPDATE app.branches SET geo_center_lat = $4, geo_center_lng = $5, geofence_radius_m = $6,
                                 geofence_polygon = $7::jsonb, version = version + 1
          WHERE tenant_id = $1 AND id = $2 AND version = $3
          RETURNING version`,
        [
          context.tenantId,
          id,
          version,
          circular?.center.latitude ?? null,
          circular?.center.longitude ?? null,
          circular?.radiusMeters ?? 100,
          polygon && JSON.stringify(polygon),
        ],
      );
      if (!changed) {
        const existing = await db.query('SELECT id FROM app.branches WHERE tenant_id = $1 AND id = $2', [
          context.tenantId,
          id,
        ]);
        if (!existing.rowCount) throw new Api_Error(HttpStatus.NOT_FOUND, 'BRANCH_NOT_FOUND', 'Branch not found');
        throw new Api_Error(
          HttpStatus.PRECONDITION_FAILED,
          'VERSION_MISMATCH',
          'The branch changed. Reopen it and try again',
        );
      }
      await this.audit.record(db, { action: 'branch.geofence_replace', targetId: id });
      return changed.version;
    });

    response.setHeader('ETag', `"${updatedVersion}"`);
    return { id, version: updatedVersion, geofence };
  }
}
