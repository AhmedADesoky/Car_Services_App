import { z } from 'zod';

/** All runtime configuration, validated once at start-up. Values come from Backend/.env. */
const Env_Schema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Runtime connection: role app_rw through the Supabase TRANSACTION pooler (port 6543)
  DATABASE_URL: z.string().startsWith('postgres'),
  DB_POOL_MAX: z.coerce.number().default(10),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().default(900),
  REFRESH_TTL_DAYS: z.coerce.number().default(30),
  // Server-side only. Used later for Supabase Storage signed URLs. Never sent to the apps.
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SECRET_KEY: z.string().optional(),
  // Private Inference Service (server plate fallback). Unset = /plates/recognize answers 503 INFERENCE_UNAVAILABLE.
  INFERENCE_URL: z.string().url().optional(),
  INFERENCE_KEY: z.string().min(32).optional(),
  // Headless Chrome / Chromium used to print receipt PDFs (Arabic shaping is right only in a real browser engine).
  // Unset = receipts are sent as WhatsApp text without a PDF.
  CHROME_PATH: z.string().optional(),
  // Version of the platform plate package the Inference Service serves by default (phase 9: base of station fine-tunes).
  PLATE_PLATFORM_VERSION: z.string().regex(/^[0-9A-Za-z.\-]{1,40}$/).default('2.1.0-kw'),
  INFERENCE_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(4000),
  // Phase 6 check-in. Face frames go to the Inference Service (/face/analyze); a check-in burst takes longer than a plate.
  FACE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(6000),
  // Device integrity at check-in (SEC-09): 'play' = Play Integrity verdict required (not built yet - needs the Google
  // Cloud project), 'dev' = record what the app reports but do not block (development / pilot), 'off' = not asked.
  ATTENDANCE_INTEGRITY: z.enum(['play', 'dev', 'off']).default('dev'),
  // Sign of the head-turn signal: 1 = the app sends upright, NOT mirrored frames (a turn to the worker's right moves the
  // nose to the image's left = negative yaw). Set -1 only if field tests on a phone model show mirrored frames.
  // Public website that hosts the account activation page (/activate?token=...) and how long an account link lives.
  PUBLIC_SITE_URL: z.string().url().default('http://localhost:3002'),
  ACCOUNT_LINK_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(48),
  // Subscription payments. 'test' = a built-in practice checkout page (refused in production); 'tap' = Tap Payments
  // hosted checkout (KNET + cards; card details are typed on Tap's page, never on ours). API_PUBLIC_URL is this API's
  // address as the payment page and the phone can reach it (return page + webhook).
  PAYMENT_PROVIDER: z.enum(['test', 'tap']).default('test'),
  TAP_SECRET_KEY: z.string().min(10).optional(),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  ATTENDANCE_YAW_SIGN: z.coerce.number().int().refine((v) => v === 1 || v === -1).default(1),
});

export type App_Config = z.infer<typeof Env_Schema>;

export function loadConfig(): App_Config {
  const parsed = Env_Schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid Backend/.env configuration:\n${issues}`);
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
