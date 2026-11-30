import { INestApplication } from '@nestjs/common';
import helmet from 'helmet';
import { Problem_Json_Filter } from '../Common/Errors/Problem_Json_Filter';
import { trustedProxy } from '../Common/Config/Trusted_Proxy';
import { requestTelemetry } from '../Common/Observability/Request_Telemetry';
import { ipAllowlist, parseAllowedIps } from './Common/Ip_Allowlist';
import { platformContextMiddleware } from './Common/Platform_Context';

/** Shared by Platform_Main.ts and tests. The browser never calls this API: the Admin website's server does (no CORS). */
export function configurePlatformApp(app: INestApplication): void {
  const http = app.getHttpAdapter().getInstance();
  http.set('trust proxy', trustedProxy());
  http.disable('x-powered-by');
  app.use(helmet());
  app.use(requestTelemetry('admin'));
  app.use('/platform/v1/auth', (_request: unknown, response: { setHeader(name: string, value: string): void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  const allowEmpty = process.env.NODE_ENV !== 'production' || process.env.PLATFORM_ALLOW_ANY_IP === 'true';
  app.use(ipAllowlist(parseAllowedIps(process.env.PLATFORM_ALLOWED_IPS ?? '', allowEmpty)));
  app.use(platformContextMiddleware);
  app.setGlobalPrefix('platform/v1');
  app.useGlobalFilters(new Problem_Json_Filter());
}
