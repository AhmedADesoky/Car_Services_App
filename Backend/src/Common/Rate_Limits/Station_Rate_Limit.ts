import { applyDecorators, ExecutionContext, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  Throttle,
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ACCESS_PUBLIC } from '../Auth/Access_Decorators';
import { Station_Signed_Requests } from '../Auth/Station_Signed_Requests';
import { Api_Error } from '../Errors/Problem_Json_Filter';
import { Station_Throttle_Storage } from './Station_Throttle_Storage';

const STATION_IP_LIMIT = 'station:ip-limit';
const STATION_RATE_LIMIT = z.coerce.number().int().min(1).max(10_000).default(1_200);

/** Retain the pre-authentication IP budget on sensitive authenticated endpoints. */
export function Station_Ip_Throttle(limit: number) {
  return applyDecorators(SetMetadata(STATION_IP_LIMIT, true), Throttle({ default: { ttl: 60_000, limit } }));
}

/** A request earns the tenant budget only after its signed station identity is verified. */
@Injectable()
export class Station_Ip_Guard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly signedRequests: Station_Signed_Requests,
  ) {
    super(options, storage, reflector);
  }

  protected async shouldSkip(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (
      this.reflector.getAllAndOverride<boolean>(ACCESS_PUBLIC, targets) ||
      this.reflector.getAllAndOverride<boolean>(STATION_IP_LIMIT, targets)
    ) {
      return false;
    }

    const request = context.switchToHttp().getRequest<Request>();
    try {
      await this.signedRequests.claims(request);
      return true;
    } catch {
      return false;
    }
  }
}

@Injectable()
export class Station_Rate_Limit {
  private readonly limit = STATION_RATE_LIMIT.parse(process.env.STATION_RATE_LIMIT_PER_SECOND);

  constructor(private readonly storage: Station_Throttle_Storage) {}

  async checkVerifiedTenant(tenantId: string, response: Response): Promise<void> {
    const result = await this.storage.increment(tenantId.toLowerCase(), 1_000, this.limit, 0, 'tenant');
    if (result.isBlocked) {
      response.setHeader('Retry-After', Math.max(1, result.timeToBlockExpire));
      throw new Api_Error(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_REQUESTS', 'Tenant request limit exceeded');
    }
  }
}
