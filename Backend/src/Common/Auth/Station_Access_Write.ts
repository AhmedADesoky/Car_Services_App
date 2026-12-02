import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Db_Client } from '../Database/Db_Client';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import type { Permission_Grant, Tenant_Context } from '../Tenant_Context/Tenant_Store';

export async function loadStationActorPermissions(db: PoolClient, userId: string) {
  const {
    rows: [authority],
  } = await db.query<{
    isOwner: boolean;
    grants: Permission_Grant[];
  }>(
    `SELECT
       COALESCE(
         bool_or(r.is_system AND r.name = 'owner'),
         false
       ) AS "isOwner",
       COALESCE(
         jsonb_agg(
           DISTINCT jsonb_build_object(
             'code', rp.permission_code,
             'scope', rp.scope
           )
         ) FILTER (WHERE rp.permission_code IS NOT NULL),
         '[]'::jsonb
       ) AS grants
     FROM app.user_roles ur
     JOIN app.roles r
       ON r.tenant_id = ur.tenant_id
      AND r.id = ur.role_id
     LEFT JOIN app.role_permissions rp
       ON rp.tenant_id = ur.tenant_id
      AND rp.role_id = ur.role_id
     WHERE ur.user_id = $1`,
    [userId],
  );

  return authority;
}

export function inStationAccessTransaction<T>(dbClient: Db_Client, work: (db: PoolClient) => Promise<T>): Promise<T> {
  return dbClient.inCurrentTenant(async (db) => {
    const {
      rows: [timeout],
    } = await db.query<{ milliseconds: number }>(
      "SELECT setting::int AS milliseconds FROM pg_catalog.pg_settings WHERE name = 'lock_timeout'",
    );
    if (!timeout || timeout.milliseconds === 0 || timeout.milliseconds > 2000) {
      await db.query("SELECT pg_catalog.set_config('lock_timeout', '2s', true)");
    }
    try {
      return await work(db);
    } catch (error) {
      if ((error as { code?: string } | null | undefined)?.code === '55P03') {
        throw new Api_Error(
          HttpStatus.SERVICE_UNAVAILABLE,
          'DATABASE_UNAVAILABLE',
          'Station access changes are temporarily busy',
        );
      }
      throw error;
    }
  });
}

export async function lockStationAccessChanges(
  db: PoolClient,
  ctx: Tenant_Context,
  targets: string[] = [],
  roleId?: string,
) {
  await db.query(
    `SELECT pg_advisory_xact_lock(
       hashtextextended('station-access:' || $1, 0)
     )`,
    [ctx.tenantId],
  );

  const members = roleId
    ? (
        await db.query<{ user_id: string }>(
          `SELECT user_id
           FROM app.user_roles
           WHERE role_id = $1
           ORDER BY user_id`,
          [roleId],
        )
      ).rows.map(({ user_id }) => user_id)
    : [];

  await db.query(
    `SELECT id
     FROM app.users
     WHERE id = ANY($1::uuid[])
     ORDER BY id
     FOR NO KEY UPDATE`,
    [[ctx.userId, ...targets, ...members]],
  );

  return members;
}

export async function requireCurrentStationSession(db: PoolClient, ctx: Tenant_Context) {
  const session = await db.query(
    `SELECT 1
     FROM app.users u
     JOIN app.tenants t
       ON t.id = u.tenant_id
     JOIN app.devices d
       ON d.tenant_id = u.tenant_id
      AND d.user_id = u.id
      AND d.id = $2
      AND d.revoked_at IS NULL
     JOIN app.refresh_tokens rt
       ON rt.tenant_id = u.tenant_id
      AND rt.user_id = u.id
      AND rt.device_id = d.id
      AND rt.family_id = $3
      AND rt.rotated_at IS NULL
      AND rt.revoked_at IS NULL
      AND rt.expires_at > statement_timestamp()
     WHERE u.id = $1
       AND u.status = 'active'
       AND u.perm_version = $4
       AND t.status IN ('active', 'trial')`,
    [ctx.userId, ctx.deviceId, ctx.sessionFamilyId, ctx.permVersion],
  );

  if (!session.rowCount) {
    throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Session changed, sign in again');
  }
}

export async function requireCurrentStationPermission(
  db: PoolClient,
  ctx: Tenant_Context,
  code: string,
  resourceScope = false,
) {
  await requireCurrentStationSession(db, ctx);
  const authority = await loadStationActorPermissions(db, ctx.userId);

  if (!authority.grants.some((grant) => grant.code === code && (resourceScope || grant.scope === 'all'))) {
    throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You do not have permission for this action');
  }

  return authority;
}
