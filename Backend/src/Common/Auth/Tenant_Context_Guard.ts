import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { DB_UUID, Db_Client } from '../Database/Db_Client';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { Permission_Grant, setCurrentTenant } from '../Tenant_Context/Tenant_Store';
import { ACCESS_ALLOW_SETUP, ACCESS_ANY_USER, ACCESS_PUBLIC, ACCESS_REQUIRES, ACCESS_RESOURCE_SCOPE } from './Access_Decorators';
import { verifyStationJwt } from './Verify_Station_Jwt';

export interface Access_Claims {
  sub: string;      // user id
  tid: string;      // tenant id - the ONLY source of the tenant
  dev: string;      // device id
  sid?: string;     // server-side refresh family for access tokens
  roles: string[];
  perm_v: number;
  typ?: 'access';   // MFA challenge tokens carry typ 'mfa' and are never accepted here
  rst?: 'setup';    // restricted: the account must change its password / set up 2FA first
}

interface Session_Row {
  tenant_status: string;
  user_status: string;
  perm_version: number;
  device_ok: boolean;
  session_ok: boolean;
  roles: string[];
  permission_grants: Permission_Grant[];
}

/**
 * Global station guard (registered as APP_GUARD). Default deny:
 * 1. The route must declare @Public, @Any_User or @Requires - otherwise it is refused.
 * 2. Verifies the Bearer JWT (HS256 only, issuer checked, typ must be an access token).
 * 3. Re-checks in the database that the station and user are active, the permission version did not change
 *    (role edits, password change, "sign out everywhere" revoke old tokens at once) and this device is still
 *    signed in for this user (logout on this phone kills its token immediately).
 * 4. Loads the user's CURRENT roles and permission codes from the database (never trusted from the token)
 *    and checks @Requires.
 * 5. Restricted set-up tokens are only accepted on @Allow_Setup routes.
 * TODO(P1): cache the session row in Redis for 30 s (key t:{tid}:sess:{sub}) to save a round trip.
 */
@Injectable()
export class Station_Access_Guard implements CanActivate {
  private readonly logger = new Logger('Access');

  constructor(
    private readonly jwt: JwtService,
    private readonly db: Db_Client,
    private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly config: App_Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(ACCESS_PUBLIC, targets)) return true;
    const required = this.reflector.getAllAndOverride<string[]>(ACCESS_REQUIRES, targets);
    const anyUser = this.reflector.getAllAndOverride<boolean>(ACCESS_ANY_USER, targets);
    if (!required && !anyUser) {
      this.logger.error(`Route ${context.getClass().name}.${context.getHandler().name} declares no access rule - refused`);
      throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Not allowed');
    }

    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_MISSING', 'Bearer token required');

    let claims: Access_Claims;
    try {
      claims = await verifyStationJwt<Access_Claims>(this.jwt, token, this.config.JWT_ACCESS_SECRET_PREVIOUS);
    } catch {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    }
    if (![claims.sub, claims.tid, claims.dev].every((id) => typeof id === 'string' && DB_UUID.test(id)) ||
        (claims.typ !== undefined && claims.typ !== 'access')) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    }
    if (typeof claims.sid !== 'string' || !DB_UUID.test(claims.sid)) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Refresh the session or sign in again');
    }

    let row: Session_Row | undefined;
    try {
      row = await this.db.withTenant(claims.tid, async (db) => {
        const { rows } = await db.query<Session_Row>(
          `SELECT t.status::text AS tenant_status, u.status::text AS user_status, u.perm_version,
                  EXISTS (SELECT 1 FROM app.devices d WHERE d.id = $2 AND d.revoked_at IS NULL AND d.user_id = u.id) AS device_ok,
                  EXISTS (SELECT 1 FROM app.refresh_tokens rt
                           WHERE rt.tenant_id = u.tenant_id AND rt.user_id = u.id AND rt.device_id = $2 AND rt.family_id = $3
                             AND rt.revoked_at IS NULL AND rt.rotated_at IS NULL AND rt.expires_at > now()) AS session_ok,
                  ARRAY(SELECT r.name FROM app.user_roles ur JOIN app.roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
                         WHERE ur.user_id = u.id ORDER BY r.name) AS roles,
                  COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('code', rp.permission_code, 'scope', rp.scope))
                          FROM app.user_roles ur
                          JOIN app.role_permissions rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id
                         WHERE ur.user_id = u.id), '[]'::jsonb) AS permission_grants
             FROM app.users u JOIN app.tenants t ON t.id = u.tenant_id
            WHERE u.id = $1`,
          [claims.sub, claims.dev, claims.sid],
        );
        return rows[0];
      });
    } catch (error) {
      if (error instanceof Api_Error && error.getStatus() === HttpStatus.SERVICE_UNAVAILABLE) throw error;
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    }

    if (!row) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    if (row.tenant_status !== 'active' && row.tenant_status !== 'trial') {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'STATION_SUSPENDED', 'This station is not active');
    }
    if (row.user_status !== 'active') throw new Api_Error(HttpStatus.UNAUTHORIZED, 'USER_INACTIVE', 'Account is not active');
    if (!row.device_ok) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'SIGNED_OUT', 'You were signed out on this device');
    if (!row.session_ok) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'SIGNED_OUT', 'This session has ended');
    if (row.perm_version !== claims.perm_v) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Permissions changed, refresh the token');
    }

    const restricted = claims.rst === 'setup';
    if (restricted && !this.reflector.getAllAndOverride<boolean>(ACCESS_ALLOW_SETUP, targets)) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'SETUP_REQUIRED', 'Finish setting up your account first');
    }
    if (required?.length) {
      const resourceScope = this.reflector.getAllAndOverride<boolean>(ACCESS_RESOURCE_SCOPE, targets);
      const held = new Set(row.permission_grants.filter((grant) => resourceScope || grant.scope === 'all').map(({ code }) => code));
      const missing = required.filter((p) => !held.has(p));
      if (missing.length) throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You do not have permission for this action');
    }

    setCurrentTenant({
      tenantId: claims.tid,
      userId: claims.sub,
      deviceId: claims.dev,
      roles: row.roles,
      permissions: [...new Set(row.permission_grants.map(({ code }) => code))].sort(),
      permissionGrants: row.permission_grants,
      permVersion: claims.perm_v,
      sessionFamilyId: claims.sid,
      restricted,
    });
    return true;
  }
}
