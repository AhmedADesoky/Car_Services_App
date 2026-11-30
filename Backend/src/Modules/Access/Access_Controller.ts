import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Audit_Service } from '../../Common/Audit/Audit_Service';
import { Requires, Resource_Scope } from '../../Common/Auth/Access_Decorators';
import {
  inStationAccessTransaction,
  loadStationActorPermissions,
  lockStationAccessChanges,
  requireCurrentStationPermission,
} from '../../Common/Auth/Station_Access_Write';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { currentTenant, Permission_Grant, Tenant_Context } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Auth_Service } from '../Auth/Auth_Service';
import { Plan_Limits } from '../Plans/Plan_Limits';

const Code = z
  .string()
  .regex(/^[a-z_]+(\.[a-z_]+)+$/)
  .max(60);

const Grant = z.union([
  Code.transform((code) => ({ code, scope: 'all' as const })),
  z
    .object({
      code: Code,
      scope: z.enum(['all', 'branch', 'own']),
    })
    .strict(),
]);

const Grants = z
  .array(Grant)
  .min(1)
  .max(100)
  .refine(
    (entries) => new Set(entries.map(({ code }) => code)).size === entries.length,
    'Permission codes must be unique',
  );

const Role_Create_Schema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2)
      .max(40)
      .regex(/^[\p{L}\p{N} _-]+$/u),
    description: z.string().trim().max(200).optional(),
    permissions: Grants,
  })
  .strict();

const Role_Permissions_Schema = z
  .object({
    permissions: Grants,
  })
  .strict();

const User_Roles_Schema = z
  .object({
    roleIds: z.array(z.string().uuid()).min(1).max(5),
  })
  .strict();

const User_Branches_Schema = z
  .object({
    branchIds: z.array(z.string().uuid()).max(100),
  })
  .strict();

interface Role_Row {
  id: string;
  name: string;
  is_system: boolean;
  description: string | null;
  permissions: string[];
  permissionGrants: Permission_Grant[];
  users: number;
}

/**
 * Roles & permissions + account controls.
 * Anti-escalation rule: an actor can only grant permissions they hold.
 */
@Controller()
export class Access_Controller {
  constructor(
    private readonly db: Db_Client,
    private readonly auth: Auth_Service,
    private readonly planLimits: Plan_Limits,
    private readonly audit: Audit_Service,
  ) {}

  /** GET /v1/permissions */
  @Get('permissions')
  @Requires('roles.manage')
  permissions() {
    return this.db.inCurrentTenant(
      async (db) =>
        (
          await db.query<{ code: string; description: string }>(
            `SELECT code, description
           FROM app.permissions
           ORDER BY code`,
          )
        ).rows,
    );
  }

  /** GET /v1/roles */
  @Get('roles')
  @Requires('roles.manage')
  roles() {
    return this.db.inCurrentTenant((db) => this.listRoles(db));
  }

  /** POST /v1/roles */
  @Post('roles')
  @Requires('roles.manage')
  create(@Body() body: unknown) {
    const input = parseBody(Role_Create_Schema, body);
    const ctx = currentTenant();

    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx);

      const actor = await requireCurrentStationPermission(db, ctx, 'roles.manage');

      await this.planLimits.assert(db, ctx.tenantId, 'custom_roles');

      await this.assertGrantable(
        db,
        actor,
        input.permissions.map(({ code }) => code),
      );

      const exists = await db.query(
        `SELECT 1
         FROM app.roles
         WHERE lower(name) = lower($1)`,
        [input.name],
      );

      if (exists.rowCount) {
        throw new Api_Error(HttpStatus.CONFLICT, 'ROLE_EXISTS', 'A role with this name already exists');
      }

      const {
        rows: [role],
      } = await db.query<{ id: string }>(
        `INSERT INTO app.roles
          (tenant_id, name, is_system, description)
         VALUES ($1, $2, false, $3)
         RETURNING id`,
        [ctx.tenantId, input.name, input.description ?? null],
      );

      await this.insertGrants(db, ctx.tenantId, role.id, input.permissions);
      await this.audit.record(db, { action: 'access.role.create', targetId: role.id });

      return (await this.listRoles(db, role.id))[0];
    });
  }

  /** PUT /v1/roles/{id}/permissions */
  @Put('roles/:id/permissions')
  @Requires('roles.manage')
  setPermissions(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parseBody(Role_Permissions_Schema, body);
    const ctx = currentTenant();

    return inStationAccessTransaction(this.db, async (db) => {
      const members = await lockStationAccessChanges(db, ctx, [], id);

      const actor = await requireCurrentStationPermission(db, ctx, 'roles.manage');

      const role = await this.findRole(db, id);

      if (role.is_system) {
        throw new Api_Error(HttpStatus.FORBIDDEN, 'SYSTEM_ROLE', 'Built-in roles cannot be edited');
      }

      await this.assertGrantable(db, actor, [...role.permissions, ...input.permissions.map(({ code }) => code)]);

      await db.query(
        `DELETE FROM app.role_permissions
         WHERE role_id = $1`,
        [id],
      );

      await this.insertGrants(db, ctx.tenantId, id, input.permissions);

      for (const userId of members) {
        await this.auth.endAllSessions(db, userId);
      }
      await this.audit.record(db, { action: 'access.role.permissions_replace', targetId: id });

      return (await this.listRoles(db, id))[0];
    });
  }

  /** DELETE /v1/roles/{id} */
  @Delete('roles/:id')
  @Requires('roles.manage')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const ctx = currentTenant();

    await inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx, [], id);

      const actor = await requireCurrentStationPermission(db, ctx, 'roles.manage');

      const role = await this.findRole(db, id);

      if (role.is_system) {
        throw new Api_Error(HttpStatus.FORBIDDEN, 'SYSTEM_ROLE', 'Built-in roles cannot be deleted');
      }

      if (role.users > 0) {
        throw new Api_Error(HttpStatus.CONFLICT, 'ROLE_IN_USE', 'Move the people in this role to another role first');
      }

      await this.assertGrantable(db, actor, role.permissions);

      // Record before deleting so the audit append can verify the role belongs to this tenant.
      await this.audit.record(db, { action: 'access.role.delete', targetId: id });
      await db.query(
        `DELETE FROM app.roles
         WHERE id = $1`,
        [id],
      );
    });
  }

  /** PUT /v1/users/{id}/roles */
  @Put('users/:id/roles')
  @Requires('roles.manage')
  setUserRoles(@Param('id', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    const input = parseBody(User_Roles_Schema, body);
    const ctx = currentTenant();

    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx, [userId]);

      const actor = await requireCurrentStationPermission(db, ctx, 'roles.manage');

      const user = await db.query(
        `SELECT 1
         FROM app.users
         WHERE id = $1`,
        [userId],
      );

      if (!user.rowCount) {
        throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
      }

      const roleIds = [...new Set(input.roleIds)];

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

      await this.assertGrantable(db, actor, [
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
    });
  }

  /** PUT /v1/users/{id}/branches */
  @Put('users/:id/branches')
  @Requires('branches.manage')
  setUserBranches(@Param('id', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    const { branchIds } = parseBody(User_Branches_Schema, body);
    const ctx = currentTenant();

    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx, [userId]);

      const actor = await requireCurrentStationPermission(db, ctx, 'branches.manage');

      if (!actor.isOwner) {
        throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Only an owner can change branch assignments');
      }

      const target = await db.query(
        `SELECT 1
         FROM app.users
         WHERE id = $1`,
        [userId],
      );

      if (!target.rowCount) {
        throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
      }

      const ids = [...new Set(branchIds.map((id) => id.toLowerCase()))].sort();

      const active = await db.query(
        `SELECT id
         FROM app.branches
         WHERE id = ANY($1::uuid[])
           AND is_active`,
        [ids],
      );

      if (active.rowCount !== ids.length) {
        throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Branch not found');
      }

      const existing = (
        await db.query<{ branch_id: string }>(
          `SELECT branch_id
           FROM app.worker_branches
           WHERE user_id = $1
           ORDER BY branch_id`,
          [userId],
        )
      ).rows.map(({ branch_id }) => branch_id);

      if (ids.length !== existing.length || ids.some((id, index) => id !== existing[index])) {
        await db.query(
          `DELETE FROM app.worker_branches
           WHERE user_id = $1`,
          [userId],
        );

        await db.query(
          `INSERT INTO app.worker_branches
            (tenant_id, user_id, branch_id)
           SELECT $1, $2, unnest($3::uuid[])`,
          [ctx.tenantId, userId, ids],
        );

        await this.auth.endAllSessions(db, userId);
        await this.audit.record(db, { action: 'access.user.branches_replace', targetId: userId });
      }

      return {
        userId,
        branchIds: ids,
      };
    });
  }

  /** POST /v1/users/{id}/sign-out */
  @Post('users/:id/sign-out')
  @Requires('workers.update')
  @Resource_Scope()
  @HttpCode(200)
  signOutUser(@Param('id', ParseUUIDPipe) userId: string) {
    const ctx = currentTenant();

    return inStationAccessTransaction(this.db, async (db) => {
      await lockStationAccessChanges(db, ctx, [userId]);

      const actor = await requireCurrentStationPermission(db, ctx, 'workers.update', true);

      const target = await db.query<{ is_owner: boolean }>(
        `SELECT EXISTS (
           SELECT 1
           FROM app.user_roles ur
           JOIN app.roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id
             AND r.is_system
             AND r.name = 'owner'
         ) AS is_owner
         FROM app.users u
         WHERE u.id = $1`,
        [userId],
      );

      if (!target.rowCount) {
        throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
      }

      await this.assertSignOutScope(db, ctx.userId, userId, actor.grants);

      if (target.rows[0].is_owner && !actor.isOwner) {
        throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Only an owner can sign out an owner');
      }

      await this.auth.endAllSessions(db, userId);
      await this.audit.record(db, { action: 'access.user.sign_out', targetId: userId });

      return { signedOut: true };
    });
  }

  /* -------------------------------------------------------------------------- */
  /* Helpers                                                                    */
  /* -------------------------------------------------------------------------- */

  private async listRoles(
    db: PoolClient,
    id?: string,
  ): Promise<Array<Omit<Role_Row, 'is_system'> & { isSystem: boolean }>> {
    const { rows } = await db.query<Role_Row>(
      `SELECT
         r.id,
         r.name,
         r.is_system,
         r.description,
         ARRAY(
           SELECT rp.permission_code
           FROM app.role_permissions rp
           WHERE rp.role_id = r.id
           ORDER BY 1
         ) AS permissions,
         COALESCE(
           (
             SELECT jsonb_agg(
               jsonb_build_object(
                 'code', rp.permission_code,
                 'scope', rp.scope
               )
               ORDER BY rp.permission_code
             )
             FROM app.role_permissions rp
             WHERE rp.role_id = r.id
           ),
           '[]'::jsonb
         ) AS "permissionGrants",
         (
           SELECT count(*)::int
           FROM app.user_roles ur
           WHERE ur.role_id = r.id
         ) AS users
       FROM app.roles r
       ${id ? 'WHERE r.id = $1' : ''}
       ORDER BY r.is_system DESC, r.name`,
      id ? [id] : [],
    );

    return rows.map(({ is_system, ...rest }) => ({
      ...rest,
      isSystem: is_system,
    }));
  }

  private async findRole(db: PoolClient, id: string): Promise<Role_Row> {
    const { rows } = await db.query<Role_Row>(
      `SELECT
         r.id,
         r.name,
         r.is_system,
         r.description,
         ARRAY(
           SELECT permission_code
           FROM app.role_permissions rp
           WHERE rp.role_id = r.id
         ) AS permissions,
         '[]'::jsonb AS "permissionGrants",
         (
           SELECT count(*)::int
           FROM app.user_roles ur
           WHERE ur.role_id = r.id
         ) AS users
       FROM app.roles r
       WHERE r.id = $1`,
      [id],
    );

    if (!rows[0]) {
      throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Role not found');
    }

    return rows[0];
  }

  /** Every code must exist, and the actor must hold it with all scope. */
  private async assertGrantable(db: PoolClient, actor: { grants: Permission_Grant[] }, codes: string[]) {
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

  private async insertGrants(db: PoolClient, tenantId: string, roleId: string, grants: Permission_Grant[]) {
    await db.query(
      `INSERT INTO app.role_permissions
        (tenant_id, role_id, permission_code, scope)
       SELECT $1, $2, code, scope
       FROM unnest($3::text[], $4::text[]) AS grant_row(code, scope)`,
      [tenantId, roleId, grants.map(({ code }) => code), grants.map(({ scope }) => scope)],
    );
  }

  private async assertSignOutScope(db: PoolClient, actorId: string, targetId: string, grants: Permission_Grant[]) {
    const scopes = grants.filter(({ code }) => code === 'workers.update').map(({ scope }) => scope);

    if (scopes.includes('all') || (scopes.includes('own') && actorId === targetId.toLowerCase())) {
      return;
    }

    if (scopes.includes('branch')) {
      const {
        rows: [scope],
      } = await db.query<{
        allowed: boolean;
      }>(
        `WITH target_branches AS (
           SELECT wb.branch_id
           FROM app.worker_branches wb
           JOIN app.branches b
             ON b.id = wb.branch_id
            AND b.tenant_id = wb.tenant_id
           WHERE wb.user_id = $2
             AND b.is_active
         )
         SELECT
           EXISTS (
             SELECT 1 FROM target_branches
           )
           AND NOT EXISTS (
             SELECT 1
             FROM target_branches target
             WHERE NOT EXISTS (
               SELECT 1
               FROM app.worker_branches actor
               WHERE actor.user_id = $1
                 AND actor.branch_id = target.branch_id
             )
           ) AS allowed`,
        [actorId, targetId],
      );

      if (scope.allowed) return;
    }

    throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'User not found');
  }
}
