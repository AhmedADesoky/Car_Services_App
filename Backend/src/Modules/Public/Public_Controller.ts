import { Public } from '../../Common/Auth/Access_Decorators';
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Ip, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomUUID } from 'crypto';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { checkPassword } from '../../Common/Security/Password_Policy';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { MFA_REQUIRED_ROLES } from '../Auth/Auth_Service';

const OWNER_PASSWORD_MIN = 10;     // owners, managers, accountants (same rule as Auth_Service.passwordMinLength)
const STAFF_PASSWORD_MIN = 8;

/**
 * Own secret for hashing visitor IPs (abuse limits). Never reuse the login-token secret for another purpose:
 * a key that signs tokens must not be exposed to other uses.
 */
function ipHashSecret(): string {
  const secret = process.env.PUBLIC_IP_HASH_SECRET ?? '';
  if (secret.length >= 32) return secret;
  if (process.env.NODE_ENV === 'production') throw new Error('PUBLIC_IP_HASH_SECRET (32+ chars) is required in production');
  return 'development-only-ip-hash-secret-not-for-production';
}

const Request_Schema = z.object({
  planCode: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{1,29}$/),
  features: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).max(40).default([]),
  businessName: z.string().trim().min(2).max(120),
  businessNameAr: z.string().trim().max(120).optional(),
  contactName: z.string().trim().min(2).max(120),
  contactPhone: z.string().trim().regex(/^\+?[0-9 ]{8,20}$/),
  contactEmail: z.string().trim().toLowerCase().email().max(200),   // the activation link is emailed here
  city: z.string().trim().max(80).optional(),
  branchesCount: z.number().int().min(1).max(500),
  workersCount: z.number().int().min(1).max(5000),
  message: z.string().trim().max(1000).optional(),
  locale: z.enum(['ar', 'en']).default('en'),
  website: z.string().max(0).optional(),   // honeypot: real people never fill this hidden field
}).strict();

const Activate_Schema = z.object({ token: z.string().min(40).max(200), password: z.string().min(1).max(200) }).strict();

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Public website endpoints (no login). Strict rate limits; never reveal whether something exists beyond what the token proves. */
@Controller('public')
@Public()
export class Public_Controller {
  constructor(private readonly db: Db_Client, private readonly audit: Station_Audit) {}

  /** "Request your station" form. Creates a REQUEST only - a company Super Admin / Sales reviews it. */
  @Post('station-requests') @HttpCode(202) @Throttle({ default: { ttl: 600_000, limit: 3 } })
  async requestStation(@Body() body: unknown, @Ip() ip: string) {
    const input = parseBody(Request_Schema, body);
    if (input.website) return { received: true };   // bot: pretend success, store nothing
    const ipHash = createHmac('sha256', ipHashSecret()).update(ip).digest('hex').slice(0, 32);
    // plan and features must exist in the live catalogue (the same one the website shows)
    const catalog = await this.catalogRows();
    if (!catalog.plans.some((p) => p.code === input.planCode)) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLAN_NOT_FOUND', 'Unknown plan');
    const features = [...new Set(input.features)];
    const unknown = features.filter((f) => !catalog.features.some((x) => x.code === f));
    if (unknown.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FEATURE_NOT_FOUND', 'Unknown feature');
    await this.db.platformQuery(
      `INSERT INTO app.station_requests (id, plan_code, business_name, business_name_ar, contact_name, contact_phone, contact_email,
                                         city, branches_count, workers_count, message, locale, source_ip_hash, features)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [randomUUID(), input.planCode, input.businessName, input.businessNameAr ?? null, input.contactName, input.contactPhone,
        input.contactEmail, input.city ?? null, input.branchesCount, input.workersCount, input.message ?? null, input.locale, ipHash, features]);
    return { received: true };
  }

  /**
   * Plans + features, exactly as the company maintains them in the Admin Console (the website shows these, never a copy).
   * Only active, public plans and active features. Short cache: an admin edit shows on the website within a minute.
   */
  @Get('catalog') @Header('Cache-Control', 'public, max-age=30') @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async catalog() {
    const { plans, features } = await this.catalogRows();
    const n = (v: unknown) => (v == null || v === 'null' ? null : Number(v));
    return {
      currency: plans[0]?.currency ?? 'KWD',
      plans: plans.map((p) => ({
        code: p.code, nameEn: p.name, nameAr: p.name_ar ?? p.name, taglineEn: p.tagline_en ?? '', taglineAr: p.tagline_ar ?? p.tagline_en ?? '',
        priceMonthly: Number(p.price_monthly), highlight: p.highlight,
        limits: { workers: n(p.limits.workers), branches: n(p.limits.branches), plateScansMonth: n(p.limits.plate_scans_month),
          fineTune: typeof p.limits.fine_tune === 'string' ? p.limits.fine_tune : null, customRoles: p.limits.custom_roles === true },
      })),
      features: features.map((f) => ({ code: f.code, nameEn: f.name_en, nameAr: f.name_ar, descriptionEn: f.description_en, descriptionAr: f.description_ar,
        priceMonthly: Number(f.price_monthly), needsLimit: f.needs_limit })),
    };
  }

  private async catalogRows() {
    const [plans, features] = await Promise.all([
      this.db.platformQuery<{ code: string; name: string; name_ar: string | null; tagline_en: string | null; tagline_ar: string | null; price_monthly: string;
        currency: string; highlight: boolean; limits: Record<string, unknown> }>(
        `SELECT code, name, name_ar, tagline_en, tagline_ar, price_monthly, currency, highlight, limits
           FROM app.plans WHERE is_active AND is_public ORDER BY sort_order, price_monthly, code`),
      this.db.platformQuery<{ code: string; name_en: string; name_ar: string; description_en: string; description_ar: string; price_monthly: string; needs_limit: string | null }>(
        `SELECT code, name_en, name_ar, description_en, description_ar, price_monthly, needs_limit FROM app.plan_features WHERE is_active ORDER BY sort_order, code`),
    ]);
    return { plans, features };
  }

  /** Activation page: shows which station / username the link is for (proves possession of the link only). */
  @Get('invitations/:token') @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async invitation(@Param('token') token: string) {
    const found = await this.findInvitation(token);
    return { stationName: found.station_name, stationCode: found.station_code, username: found.username, displayName: found.display_name,
      expiresAt: found.expires_at, passwordMinLength: found.min_length, purpose: found.purpose, forOwner: found.for_owner };
  }

  /**
   * The person chooses their own password from a one-time link. Single use. 'activate' turns an invited account on;
   * 'reset' (a manager asked for a new password) replaces the password and signs the account out everywhere.
   * Afterwards they sign in in the mobile app (owners / managers set up 2-step verification there).
   */
  @Post('invitations/activate') @HttpCode(200) @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async activate(@Body() body: unknown) {
    const input = parseBody(Activate_Schema, body);
    const found = await this.findInvitation(input.token);
    const problems = checkPassword(input.password, { minLength: found.min_length, username: found.username });
    if (problems.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PASSWORD_POLICY', 'Password does not meet the policy', problems);
    const hash = await argon2.hash(input.password, { type: argon2.argon2id });
    await this.db.withTenant(found.tenant_id, async (db) => {
      const used = await db.query(
        `UPDATE app.owner_invitations SET used_at = now() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`,
        [found.id]);
      if (!used.rowCount) throw new Api_Error(HttpStatus.GONE, 'INVITATION_INVALID', 'This link was already used or expired');
      const changed = await db.query(
        `UPDATE app.users SET password_hash = $2, status = 'active', must_change_password = false, password_changed_at = now(),
                perm_version = perm_version + 1, updated_at = now()
          WHERE id = $1 AND status = $3::app.user_status`, [found.user_id, hash, found.purpose === 'reset' ? 'active' : 'invited']);
      if (!changed.rowCount) throw new Api_Error(HttpStatus.GONE, 'INVITATION_INVALID', 'This link was already used or expired');
      if (found.purpose === 'reset') {
        // every phone signs in again with the new password
        await db.query(`UPDATE app.refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [found.user_id]);
        await db.query(`UPDATE app.devices SET user_id = NULL WHERE user_id = $1`, [found.user_id]);
      }
      await this.audit.record(db, found.tenant_id, { action: found.purpose === 'reset' ? 'auth.password_link_used' : 'auth.account_activated',
        targetType: 'user', targetId: found.user_id, actorKind: 'user', actorUserId: found.user_id, deviceId: null, ip: null });
    });
    return { activated: true, stationCode: found.station_code, username: found.username, purpose: found.purpose };
  }

  private async findInvitation(token: string) {
    const [tenantPart] = token.split('.');
    let tenantId = '';
    try { tenantId = Buffer.from(tenantPart, 'base64url').toString('utf8'); } catch { /* invalid */ }
    const invalid = new Api_Error(HttpStatus.GONE, 'INVITATION_INVALID', 'This link is invalid, used or expired. Ask for a new one.');
    if (!/^[0-9a-f-]{36}$/i.test(tenantId)) throw invalid;
    const [station] = await this.db.platformQuery<{ display_name: string; station_code: string; status: string }>(
      `SELECT display_name, station_code, status::text AS status FROM app.tenants WHERE id = $1`, [tenantId]).catch(() => []);
    if (!station || !['trial', 'active'].includes(station.status)) throw invalid;
    const row = await this.db.withTenant(tenantId, async (db) => {
      const { rows } = await db.query<{ id: string; user_id: string; expires_at: Date; username: string; display_name: string; purpose: 'activate' | 'reset';
        strong: boolean; for_owner: boolean }>(
        `SELECT i.id, i.user_id, i.expires_at, u.username, u.display_name, i.purpose, (i.created_by_platform_user IS NOT NULL) AS for_owner,
                EXISTS (SELECT 1 FROM app.user_roles ur JOIN app.roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
                         WHERE ur.user_id = u.id AND r.name = ANY($2::text[])) AS strong
           FROM app.owner_invitations i
           JOIN app.users u ON u.id = i.user_id
          WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
            AND ((i.purpose = 'activate' AND u.status = 'invited') OR (i.purpose = 'reset' AND u.status = 'active'))`,
        [sha256(token), MFA_REQUIRED_ROLES]);
      return rows[0] ? { ...rows[0], min_length: rows[0].strong ? OWNER_PASSWORD_MIN : STAFF_PASSWORD_MIN } : undefined;
    });
    if (!row) throw invalid;
    return { ...row, tenant_id: tenantId, station_name: station.display_name, station_code: station.station_code };
  }
}
