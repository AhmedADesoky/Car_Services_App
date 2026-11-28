import { HttpStatus } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import type { Platform_Actor } from '../Common/Platform_Context';

export interface Staff_Access {
  permissions: ReadonlySet<string>;
  superAdmin: boolean;
}

export function lockPlatformStaffAccess(db: Pick<PoolClient, 'query'>) {
  return db.query('SELECT pg_catalog.pg_advisory_xact_lock(170319, 1)');
}

export async function currentStaffAccess(tx: PoolClient, actor: Platform_Actor, required: string): Promise<Staff_Access> {
  await lockPlatformStaffAccess(tx);
  const { rows: [staff] } = await tx.query<{ eligible: boolean; perm_version: number }>(
    `SELECT status = 'active' AND mfa_enabled AND NOT must_change_password AS eligible, perm_version
       FROM app.platform_users WHERE id = $1 FOR UPDATE`, [actor.id]);
  if (!staff?.eligible || actor.scope !== 'full' || staff.perm_version !== actor.permVersion) {
    throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Session changed, sign in again');
  }
  await requirePlatformSession(tx, actor);
  const { rows } = await tx.query<{ name: string; code: string | null }>(
    `SELECT r.name, rp.permission_code AS code FROM app.platform_user_roles ur
       JOIN app.platform_roles r ON r.id = ur.role_id
       LEFT JOIN app.platform_role_permissions rp ON rp.role_id = r.id WHERE ur.user_id = $1`, [actor.id]);
  const permissions = new Set(rows.flatMap(({ code }) => code === null ? [] : [code]));
  if (!permissions.has(required)) {
    throw new Api_Error(HttpStatus.FORBIDDEN, 'PERMISSION_DENIED', 'You do not have permission for this action');
  }
  return { permissions, superAdmin: rows.some(({ name }) => name === 'Super Admin') };
}

/** Recheck liveness after taking a staff row lock, in the same transaction as the mutation. */
export async function requirePlatformSession(tx: PoolClient, actor: Platform_Actor): Promise<void> {
  const live = await tx.query(
    `SELECT 1 FROM app.platform_refresh_tokens WHERE user_id = $1 AND family_id = $2
       AND revoked_at IS NULL AND rotated_at IS NULL AND expires_at > statement_timestamp() LIMIT 1`,
    [actor.id, actor.sessionFamily ?? null]);
  if (!live.rowCount) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Session changed, sign in again');
}

export function revokeStaffRefreshTokens(tx: PoolClient, id: string) {
  return tx.query('UPDATE app.platform_refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
}
