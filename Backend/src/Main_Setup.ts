import { INestApplication } from '@nestjs/common';
import helmet from 'helmet';
import { trustedProxy } from './Common/Config/Trusted_Proxy';
import { requestTelemetry } from './Common/Observability/Request_Telemetry';
import { tenantStoreMiddleware } from './Common/Tenant_Context/Tenant_Store';

/** Shared by Main.ts and the tests so both run the exact same HTTP pipeline. */
export function configureApp(app: INestApplication): void {
  const http = app.getHttpAdapter().getInstance();
  http.set('trust proxy', trustedProxy());
  http.disable('x-powered-by');
  app.use(helmet());
  app.use('/v1/auth', (_request: unknown, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(tenantStoreMiddleware);
  app.use(requestTelemetry('station'));
  // CORS only for the public website (request form, owner activation). Mobile apps send no Origin header.
  const origins = (process.env.PUBLIC_SITE_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (origins.length) app.enableCors({ origin: origins, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type'], maxAge: 600 });
  app.setGlobalPrefix('v1');
}
