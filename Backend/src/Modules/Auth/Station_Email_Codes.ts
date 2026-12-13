import { HttpStatus } from '@nestjs/common';
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import { PoolClient } from 'pg';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { stationCodeEmail } from '../../Common/Messaging/Login_Code_Email';
import { maskEmail, sendMessage } from '../../Common/Messaging/Messaging';

/**
 * 2-step verification by a 6-digit code sent to the user's own email (mfa_type 'email').
 * One live code per user (a new one replaces the old), only an HMAC is stored, 10 minutes, single use,
 * 5 wrong tries, one code a minute and five an hour. Runs inside the caller's tenant transaction (RLS).
 */
export const EMAIL_CODE_MINUTES = 10;
const RESEND_SECONDS = 60;
const MAX_PER_HOUR = 5;
const MAX_TRIES = 5;

export type Email_Code_Purpose = 'setup' | 'signin';
export interface Email_Code_Sent { sent: boolean; sentTo: string; resendInSeconds: number; expiresInSeconds: number }

export class Station_Email_Codes {
  constructor(private readonly secret: string) {}

  private hash(tenantId: string, userId: string, purpose: Email_Code_Purpose, code: string): string {
    return createHmac('sha256', this.secret).update(`station-email-code:${tenantId}:${userId}:${purpose}:${code}`).digest('hex');
  }

  /**
   * Sends a fresh code. With `quietIfRecent` (used right after the password) a code sent less than a minute ago is kept
   * instead of throwing, so typing the password again does not lock the user out of their own code.
   */
  async send(db: PoolClient, o: { tenantId: string; userId: string; email: string; purpose: Email_Code_Purpose; name: string; stationName: string;
    locale: string; quietIfRecent?: boolean }): Promise<Email_Code_Sent> {
    const sentTo = maskEmail(o.email);
    const { rows: [prev] } = await db.query<{ wait: number; recent: number; purpose: string }>(
      `SELECT ceil(extract(epoch FROM sent_at + make_interval(secs => $2) - now()))::int AS wait, purpose,
              CASE WHEN window_start > now() - interval '1 hour' THEN sends_in_window ELSE 0 END AS recent
         FROM app.user_email_codes WHERE user_id = $1 FOR UPDATE`, [o.userId, RESEND_SECONDS]);
    if (prev && prev.wait > 0 && prev.purpose === o.purpose) {
      if (o.quietIfRecent) return { sent: false, sentTo, resendInSeconds: prev.wait, expiresInSeconds: EMAIL_CODE_MINUTES * 60 };
      throw new Api_Error(HttpStatus.TOO_MANY_REQUESTS, 'CODE_RECENTLY_SENT', `Wait ${prev.wait} seconds before asking for a new code`, [{ retryInSeconds: prev.wait }]);
    }
    if (prev && prev.recent >= MAX_PER_HOUR) {
      throw new Api_Error(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_CODES', 'Too many codes were asked for. Try again in an hour or use a recovery code.');
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    await db.query(
      `INSERT INTO app.user_email_codes (tenant_id, user_id, purpose, code_hash, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET purpose = EXCLUDED.purpose, code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
         attempts = 0, sent_at = now(),
         window_start = CASE WHEN app.user_email_codes.window_start > now() - interval '1 hour' THEN app.user_email_codes.window_start ELSE now() END,
         sends_in_window = CASE WHEN app.user_email_codes.window_start > now() - interval '1 hour' THEN app.user_email_codes.sends_in_window + 1 ELSE 1 END`,
      [o.tenantId, o.userId, o.purpose, this.hash(o.tenantId, o.userId, o.purpose, code), EMAIL_CODE_MINUTES]);
    const mail = stationCodeEmail({ locale: o.locale === 'en' ? 'en' : 'ar', name: o.name, stationName: o.stationName, code, minutes: EMAIL_CODE_MINUTES, purpose: o.purpose });
    try {
      await sendMessage({ channel: 'email', to: o.email, template: 'otp', locale: o.locale, subject: mail.subject, text: mail.text, html: mail.html });
    } catch {
      await db.query(`DELETE FROM app.user_email_codes WHERE user_id = $1`, [o.userId]);
      throw new Api_Error(HttpStatus.BAD_GATEWAY, 'EMAIL_NOT_SENT', 'The code email could not be sent. Try again in a moment.');
    }
    return { sent: true, sentTo, resendInSeconds: RESEND_SECONDS, expiresInSeconds: EMAIL_CODE_MINUTES * 60 };
  }

  /**
   * Checks a code. The try is counted in a separate transaction first (`countTry`), so a wrong code is counted even
   * though the caller's transaction then rolls back. On success the code is deleted (single use).
   */
  async check(db: PoolClient, countTry: (sql: string, params: unknown[]) => Promise<{ code_hash: string } | undefined>,
    o: { tenantId: string; userId: string; purpose: Email_Code_Purpose; code: string }): Promise<boolean> {
    const row = await countTry(
      `UPDATE app.user_email_codes SET attempts = attempts + 1
        WHERE user_id = $1 AND purpose = $2 AND expires_at > now() AND attempts < $3 RETURNING code_hash`, [o.userId, o.purpose, MAX_TRIES]);
    if (!row) return false;
    const expected = Buffer.from(row.code_hash, 'hex');
    const given = Buffer.from(this.hash(o.tenantId, o.userId, o.purpose, o.code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
    const { rowCount } = await db.query(`DELETE FROM app.user_email_codes WHERE user_id = $1 AND code_hash = $2`, [o.userId, row.code_hash]);
    return (rowCount ?? 0) > 0;
  }
}
