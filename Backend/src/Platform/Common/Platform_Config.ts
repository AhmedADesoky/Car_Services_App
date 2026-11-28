import { z } from 'zod';
import { isSafeDatabaseUrl } from '../../Common/Database/Db_Ssl';
import { parseAllowedIps } from './Ip_Allowlist';

/** Configuration of the Admin Console API (separate process: npm run start:platform). */
const Platform_Env_Schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PLATFORM_PORT: z.coerce.number().default(3001),
  PLATFORM_DATABASE_URL: z.string().refine(isSafeDatabaseUrl, 'must be a PostgreSQL URL without connection overrides'),
  PLATFORM_JWT_SECRET: z.string().min(32, 'PLATFORM_JWT_SECRET must be at least 32 characters'),
  PLATFORM_ENCRYPTION_KEY: z.string().refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes in base64'),
  PLATFORM_ALLOWED_IPS: z.string().default(''),
  PLATFORM_ALLOW_ANY_IP: z.enum(['true', 'false']).default('false'),
  PUBLIC_SITE_URL: z.string().url().default('http://localhost:3002'),
  PLATFORM_ACCESS_TTL_SECONDS: z.coerce.number().default(900),      // 15 min
  PLATFORM_REFRESH_TTL_HOURS: z.coerce.number().default(12),        // staff sessions end every working day
  OWNER_INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(48).default(48),
});

export type Platform_Config = z.infer<typeof Platform_Env_Schema>;
export const PLATFORM_CONFIG = Symbol('PLATFORM_CONFIG');

export function loadPlatformConfig(): Platform_Config {
  const parsed = Platform_Env_Schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid platform configuration in Backend/.env:\n${issues}`);
  }
  const config = parsed.data;
  parseAllowedIps(config.PLATFORM_ALLOWED_IPS, config.NODE_ENV !== 'production' || config.PLATFORM_ALLOW_ANY_IP === 'true');
  const inviteOrigin = new URL(config.PUBLIC_SITE_URL);
  if ((config.NODE_ENV === 'production' && inviteOrigin.protocol !== 'https:') ||
      !['http:', 'https:'].includes(inviteOrigin.protocol) || inviteOrigin.username || inviteOrigin.password ||
      inviteOrigin.pathname !== '/' || inviteOrigin.search || inviteOrigin.hash) {
    throw new Error('PUBLIC_SITE_URL must be a public origin and use HTTPS in production');
  }
  return config;
}

export const PLATFORM_ISSUER = 'car-services-platform';
export const PLATFORM_AUDIENCE = 'platform';
export const STAFF_PASSWORD_MIN = 12;
