import { HttpStatus, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import {
  loadStationActorPermissions,
  lockStationAccessChanges,
  requireCurrentStationPermission,
} from '../../Common/Auth/Station_Access_Write';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import type { Permission_Grant, Tenant_Context } from '../../Common/Tenant_Context/Tenant_Store';
import { Auth_Service } from '../Auth/Auth_Service';

/** Every code must exist, and the actor must hold it with all scope. */
export async function assertGrantable(db: PoolClient, actor: { grants: Permission_Grant[] }, codes: string[]) {
  const unique = [...new Set(codes)];

  const known = await db.query<{ code: string }>(
    `SELECT code
     FROM app.permissions
     WHERE code = ANY($1::text[])`,
    [unique],
  );

  if (known.rowCount !== unique.length) {
    throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PERMISSION_UNKNOWN', 'Unknown permission code');
  }

  const held = new Set(actor.grants.filter(({ scope }) => scope === 'all').map(({ code }) => code));

  if (unique.some((code) => !held.has(code))) {
    throw new Api_Error(HttpStatus.FORBIDDEN, 'CANNOT_GRANT', 'You can only give permissions that you have yourself');
  }
}

@Injectable()
export class Station_Role_Assignments {
  constructor(
    private readonly auth: Auth_Service,
    private readonly audit: Audit_Service,
  ) {}

  async replace(db: PoolClient, ctx: Tenant_Context, userId: string, roleIds: string[], ownerOnly = false) {
    await lockStationAccessChanges(db, ctx, [userId]);

    const actor = await requireCurrentStationPermission(db, ctx, 'roles.manage');
    if (ownerOnly && !actor.isOwner)
      throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Only an owner can change a Worker role');

    const user = await db.query(
      `SELECT 1
       FROM app.users
       WHERE id = $1`,
      [userId],
    );

    if (!user.rowCount) {
      throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
    }

    const roles = await db.query<{
      id: string;
      name: string;
      is_system: boolean;
      permissions: string[];
    }>(
      `SELECT
         r.id,
         r.name,
         r.is_system,
         ARRAY(
           SELECT permission_code
           FROM app.role_permissions rp
           WHERE rp.role_id = r.id
         ) AS permissions
       FROM app.roles r
       WHERE r.id = ANY($1::uuid[])`,
      [roleIds],
    );

    if (roles.rowCount !== roleIds.length) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'ROLE_UNKNOWN', 'One of the roles does not exist');
    }

    const isOwnerRole = (role: { name: string; is_system: boolean }) => role.is_system && role.name === 'owner';

    const current = await loadStationActorPermissions(db, userId);

    if ((current.isOwner || roles.rows.some(isOwnerRole)) && !actor.isOwner) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Only an owner can change owner assignments');
    }

    await assertGrantable(db, actor, [
      ...current.grants.map(({ code }) => code),
      ...roles.rows.flatMap((role) => role.permissions),
    ]);

    if (!roles.rows.some(isOwnerRole)) {
      const owners = await db.query<{ n: string }>(
        `SELECT count(DISTINCT ur.user_id) AS n
         FROM app.user_roles ur
         JOIN app.roles r ON r.id = ur.role_id
         JOIN app.users u ON u.id = ur.user_id
         WHERE r.is_system
           AND r.name = 'owner'
           AND u.status = 'active'
           AND ur.user_id <> $1`,
        [userId],
      );

      if (current.isOwner && Number(owners.rows[0].n) === 0) {
        throw new Api_Error(HttpStatus.CONFLICT, 'LAST_OWNER', 'The station must keep at least one owner');
      }
    }

    await db.query(
      `DELETE FROM app.user_roles
       WHERE user_id = $1`,
      [userId],
    );

    await db.query(
      `INSERT INTO app.user_roles (tenant_id, user_id, role_id)
       SELECT $1, $2, unnest($3::uuid[])`,
      [ctx.tenantId, userId, roleIds],
    );

    await this.auth.endAllSessions(db, userId);
    await this.audit.record(db, { action: 'access.user.roles_replace', targetId: userId });

    return {
      userId,
      roles: roles.rows.map((role) => role.name).sort(),
    };
  }
}
