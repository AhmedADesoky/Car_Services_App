import { HttpStatus, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import {
  inStationAccessTransaction,
  loadStationActorPermissions,
  lockStationAccessChanges,
  requireCurrentStationPermission,
  requireCurrentStationSession,
} from '../../Common/Auth/Station_Access_Write';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant, Permission_Grant, Tenant_Context } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';

const Worker_Status = z.enum(['invited', 'active', 'suspended', 'deactivated', 'anonymized']);

export const Directory_Query = z
  .object({
    branch: z.uuid().optional(),
    status: Worker_Status.optional(),
    role: z.uuid().optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: z.uuid().optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]{0,2}$/)
      .transform(Number)
      .pipe(z.int().max(100))
      .default(50),
  })
  .strict();

export const Worker_Language_Update = z.object({ language: z.enum(['ar', 'en']) }).strict();
export const Worker_Job_Title = z.object({ jobTitle: z.string().trim().min(1).max(120).nullable() }).strict();

const Worker_Version = z
  .string()
  .regex(/^"[1-9][0-9]{0,9}"$/)
  .transform((etag) => Number(etag.slice(1, -1)))
  .pipe(z.int().max(2_147_483_647));

export function requestedWorkerVersion(etag: string | undefined) {
  if (etag === undefined) {
    throw new Api_Error(HttpStatus.PRECONDITION_REQUIRED, 'VERSION_REQUIRED', 'Supply the current Worker version');
  }
  return parseBody(Worker_Version, etag);
}

interface Worker_Directory_Entry {
  id: string;
  employeeCode: string;
  fullNameAr: string;
  fullNameEn: string;
  jobTitle: string | null;
  employmentType: 'full_time' | 'part_time' | 'contract';
  status: z.infer<typeof Worker_Status>;
  primaryBranchId: string | null;
}

function scopesFor(grants: Permission_Grant[], permission: string) {
  return grants.filter(({ code }) => code === permission).map(({ scope }) => scope);
}

// Like remote sign-out, require full branch coverage for linked profiles. Treat inactive
// memberships as unverified rather than allowing deactivation to confer visibility.
const DIRECTORY_SCOPE = `(
  'all' = ANY($3::text[])
  OR ('own' = ANY($3::text[]) AND w.user_id = $2)
  OR ('branch' = ANY($3::text[]) AND w.user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM app.worker_branches wb
      WHERE wb.tenant_id = w.tenant_id AND wb.user_id = w.user_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM app.worker_branches wb
      WHERE wb.tenant_id = w.tenant_id AND wb.user_id = w.user_id
        AND NOT EXISTS (
          SELECT 1 FROM app.worker_branches a
          JOIN app.branches b ON b.tenant_id = a.tenant_id AND b.id = a.branch_id AND b.is_active
          WHERE a.tenant_id = wb.tenant_id AND a.user_id = $2 AND a.branch_id = wb.branch_id
        )
    )
    AND (w.primary_branch_id IS NULL OR EXISTS (
      SELECT 1 FROM app.worker_branches a
      JOIN app.branches b ON b.tenant_id = a.tenant_id AND b.id = a.branch_id AND b.is_active
      WHERE a.tenant_id = w.tenant_id AND a.user_id = $2 AND a.branch_id = w.primary_branch_id
    ))
  )
)`;

const DIRECTORY_COLUMNS = `w.id, w.employee_code AS "employeeCode",
       w.full_name_ar AS "fullNameAr", w.full_name_en AS "fullNameEn", w.job_title AS "jobTitle",
       w.employment_type AS "employmentType", w.status, w.primary_branch_id AS "primaryBranchId"`;

export function workerNotFound(): Api_Error {
  return new Api_Error(HttpStatus.NOT_FOUND, 'WORKER_NOT_FOUND', 'Worker not found');
}

@Injectable()
export class Workers_Directory {
  constructor(
    private readonly db: Db_Client,
    private readonly audit: Audit_Service,
  ) {}

  list(query: z.infer<typeof Directory_Query>) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { grants } = await requireCurrentStationPermission(db, ctx, 'workers.view', true);
      const scopes = scopesFor(grants, 'workers.view');
      const { rows } = await db.query<Worker_Directory_Entry & { isCursor: boolean }>(
        `SELECT ${DIRECTORY_COLUMNS}, coalesce(w.id = $8::uuid, false) AS "isCursor"
           FROM app.worker_directory w
          WHERE w.tenant_id = $1 AND ${DIRECTORY_SCOPE}
            AND ($4::uuid IS NULL OR w.primary_branch_id = $4 OR EXISTS (
              SELECT 1 FROM app.worker_branches wb
              WHERE wb.tenant_id = w.tenant_id AND wb.user_id = w.user_id AND wb.branch_id = $4
            ))
            AND ($5::app.user_status IS NULL OR w.status = $5)
            AND ($6::uuid IS NULL OR EXISTS (
              SELECT 1 FROM app.user_roles ur
              WHERE ur.tenant_id = w.tenant_id AND ur.user_id = w.user_id AND ur.role_id = $6
            ))
            AND ($7::text IS NULL OR strpos(lower(w.full_name_ar), lower($7)) > 0
              OR strpos(lower(w.full_name_en), lower($7)) > 0 OR strpos(lower(w.employee_code), lower($7)) > 0)
            AND ($8::uuid IS NULL OR w.id >= $8::uuid)
          ORDER BY w.id LIMIT $9`,
        [
          ctx.tenantId,
          ctx.userId,
          scopes,
          query.branch ?? null,
          query.status ?? null,
          query.role ?? null,
          query.q ?? null,
          query.cursor ?? null,
          query.limit + 1 + Number(Boolean(query.cursor)),
        ],
      );
      if (query.cursor && !rows.shift()?.isCursor) {
        throw new Api_Error(HttpStatus.BAD_REQUEST, 'INVALID_CURSOR', 'The worker cursor is invalid');
      }
      const items = rows.slice(0, query.limit).map(({ isCursor: _isCursor, ...entry }) => entry);
      return { items, nextCursor: rows.length > query.limit ? items[items.length - 1].id : null };
    });
  }

  detail(id: string) {
    const ctx = currentTenant();
    return this.db.inCurrentTenant(async (db) => {
      const { grants } = await requireCurrentStationPermission(db, ctx, 'workers.view', true);
      const { userId: _userId, version, ...profile } = await this.findScoped(db, ctx, id, grants, 'workers.view');
      return { profile, version };
    });
  }

  async findScoped(db: PoolClient, ctx: Tenant_Context, id: string, grants: Permission_Grant[], permission: string) {
    const {
      rows: [worker],
    } = await db.query<Worker_Directory_Entry & { userId: string | null; version: number }>(
      `SELECT ${DIRECTORY_COLUMNS}, w.version, w.user_id AS "userId" FROM app.worker_directory w
        WHERE w.tenant_id = $1 AND ${DIRECTORY_SCOPE} AND w.id = $4`,
      [ctx.tenantId, ctx.userId, scopesFor(grants, permission), id],
    );
    if (!worker) throw workerNotFound();
    return worker;
  }

  updateJobTitle(id: string, version: number, jobTitle: string | null) {
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx);
      const actor = await requireCurrentStationPermission(db, ctx, 'workers.update', true);
      const grants = actor.grants.filter(({ scope }) => scope !== 'own');
      const worker = await this.findScoped(db, ctx, id, grants, 'workers.update');
      if (worker.userId && !actor.isOwner && (await loadStationActorPermissions(db, worker.userId)).isOwner) {
        throw workerNotFound();
      }
      if (worker.status === 'deactivated' || worker.status === 'anonymized') {
        throw new Api_Error(HttpStatus.CONFLICT, 'WORKER_INACTIVE', 'This Worker profile can no longer be edited');
      }
      const {
        rows: [changed],
      } = await db.query<{ version: number | null }>('SELECT app.update_worker_job_title($1, $2, $3) AS version', [
        id,
        version,
        jobTitle,
      ]);
      if (changed.version === null) {
        throw new Api_Error(
          HttpStatus.PRECONDITION_FAILED,
          'VERSION_MISMATCH',
          'The Worker changed. Reopen the profile and try again',
        );
      }
      await this.audit.record(db, { action: 'worker.job_title_update', targetId: id });
      return { id, jobTitle, version: changed.version };
    });
  }

  ownProfile() {
    const ctx = currentTenant();
    return this.db.inCurrentTenant((db) => this.findOwnProfile(db, ctx));
  }

  updateLanguage(language: z.infer<typeof Worker_Language_Update>['language']) {
    const ctx = currentTenant();
    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx);
      await requireCurrentStationSession(db, ctx);
      const profile = await this.findOwnProfile(db, ctx);
      if (profile.language !== language) {
        await db.query('UPDATE app.users SET locale = $3 WHERE tenant_id = $1 AND id = $2', [
          ctx.tenantId,
          ctx.userId,
          language,
        ]);
        await this.audit.record(db, { action: 'access.user.language_update', targetId: ctx.userId });
      }
      return { ...profile, language };
    });
  }

  private async findOwnProfile(db: PoolClient, ctx: Tenant_Context) {
    const {
      rows: [entry],
    } = await db.query<Worker_Directory_Entry & { language: string }>(
      `SELECT ${DIRECTORY_COLUMNS}, u.locale AS language FROM app.worker_directory w
       JOIN app.users u ON u.tenant_id = w.tenant_id AND u.id = w.user_id
       WHERE w.tenant_id = $1 AND w.user_id = $2`,
      [ctx.tenantId, ctx.userId],
    );
    if (!entry) throw workerNotFound();
    const { language, ...worker } = entry;
    return { worker, language };
  }
}
