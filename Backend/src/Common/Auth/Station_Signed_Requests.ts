import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { DB_UUID } from '../Database/Db_Client';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { verifyStationJwt } from './Verify_Station_Jwt';

export interface Access_Claims {
  sub: string; // user id
  tid: string; // tenant id - the ONLY source of the tenant
  dev: string; // device id
  sid?: string; // server-side refresh family for access tokens
  roles: string[];
  perm_v: number;
  typ?: 'access'; // MFA challenge tokens carry typ 'mfa' and are never accepted here
  rst?: 'setup'; // restricted: the account must change its password / set up 2FA first
}

/** Cache signature verification per HTTP request, including rejections seen by the IP guard. */
@Injectable()
export class Station_Signed_Requests {
  private readonly verified = new WeakMap<Request, Promise<Access_Claims & { sid: string }>>();

  constructor(
    private readonly jwt: JwtService,
    @Inject(APP_CONFIG) private readonly config: App_Config,
  ) {}

  claims(request: Request): Promise<Access_Claims & { sid: string }> {
    const cached = this.verified.get(request);
    if (cached) return cached;
    const pending = this.verify(request.headers.authorization);
    this.verified.set(request, pending);
    return pending;
  }

  private async verify(authorization: string | undefined): Promise<Access_Claims & { sid: string }> {
    const header = authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_MISSING', 'Bearer token required');

    let claims: Access_Claims;
    try {
      claims = await verifyStationJwt<Access_Claims>(this.jwt, token, this.config.JWT_ACCESS_SECRET_PREVIOUS);
    } catch {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    }
    if (
      ![claims.sub, claims.tid, claims.dev].every((id) => typeof id === 'string' && DB_UUID.test(id)) ||
      (claims.typ !== undefined && claims.typ !== 'access')
    ) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Token is invalid or expired');
    }
    if (typeof claims.sid !== 'string' || !DB_UUID.test(claims.sid)) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Refresh the session or sign in again');
    }

    return { ...claims, sid: claims.sid };
  }
}
