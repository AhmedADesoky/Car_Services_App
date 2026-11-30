import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import { tenantStore } from '../Tenant_Context/Tenant_Store';

const logger = new Logger('HTTP');
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** Emit only server-generated metadata. Paths can contain invitation tokens. */
export function requestTelemetry(service: 'station' | 'admin'): RequestHandler {
  return (request, response, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    const method = methods.has(request.method) ? request.method : 'OTHER';
    const station = service === 'station' ? tenantStore.getStore() : undefined;
    response.setHeader('X-Request-ID', requestId);

    const record = (completed: boolean) => {
      const tenantId = station?.context?.tenantId;
      logger.log({
        event: completed ? 'http_request_completed' : 'http_request_interrupted',
        service,
        request_id: requestId,
        ...(tenantId ? { tenant_id: tenantId } : {}),
        method,
        status: completed ? response.statusCode : null,
        duration_ms: Math.round(performance.now() - start),
      });
    };

    response.once('finish', () => record(true));
    response.once('close', () => {
      if (!response.writableFinished) record(false);
    });
    next();
  };
}
