import { HttpStatus, Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomInt, randomUUID } from 'crypto';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { resetCodeEmail } from '../../Common/Messaging/Account_Emails';
import { Outbox } from '../../Common/Outbox/Outbox';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { openPhone } from '../../Common/Security/Phone_Crypto';
import { checkPassword } from '../../Common/Security/Password_Policy';
import { Station_Lookup } from '../Devices/Station_Lookup';
import { Auth_Service } from './Auth_Service';

const CODE_MINUTES = 10;
const MAX_CODE_ATTEMPTS = 5;
const MAX_REQUESTS_PER_HOUR = 3;

export interface Forgot_Input { stationCode: string; deviceId: string; username: string; ip?: string; channel?: 'sms' | 'email' }
export interface Reset_Input extends Forgot_Input { code: string; newPassword: string }

/**
 * Forgot password with a code sent by SMS or by email - the person chooses (#6). Every role, the owner included. Rules:
 *  - The answer to "send me a code" is always the same, whether or not the account exists (no account discovery).
 *  - Only on a phone already bound to the station; max 3 codes per hour per account; a code lives 10 minutes,
 *    allows 5 tries and works once. Only an HMAC of the code (station key) is stored.
 *  - The SMS goes through the outbox, in the same transaction that creates the code.
 *  - A successful reset signs the account out everywhere, clears a lock-out and is written to the audit log.
 */
@Injectable()
export class Password_Reset_Service {
  constructor(
    private readonly db: Db_Client,
    private readonly stations: Station_Lookup,
    private readonly auth: Auth_Service,
    private readonly crypto: Crypto_Service,
    private readonly outbox: Outbox,
    private readonly audit: Station_Audit,
  ) {}

  async requestCode(input: Forgot_Input) {
    const channel = input.channel ?? 'sms';
    const generic = { sent: true, channel, expiresInSeconds: CODE_MINUTES * 60,
      message: channel === 'email' ? 'If this account has an email address, a code was sent to it.' : 'If this account has a phone number, a code was sent to it.' };
    const station = await this.stations.findActive(input.stationCode);
    await this.db.withTenant(station.id, async (db) => {
      await this.auth.assertDeviceBound(db, input.deviceId);
      const { rows: [user] } = await db.query<{ id: string; status: string; phone_e164: Buffer | null; email: string | null; display_name: string; locale: string }>(
        `SELECT id, status::text AS status, phone_e164, email::text AS email, display_name, locale FROM app.users WHERE username = $1`, [input.username]);
      if (!user || user.status !== 'active') return;
      if (channel === 'sms' ? !user.phone_e164 : !user.email) return;      // silently: same answer
      const recent = await db.query<{ n: string }>(
        `SELECT count(*) AS n FROM app.password_resets WHERE user_id = $1 AND created_at > now() - interval '1 hour'`, [user.id]);
      if (Number(recent.rows[0].n) >= MAX_REQUESTS_PER_HOUR) return;     // silently: same answer

      const id = randomUUID();
      const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
      await db.query(`UPDATE app.password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [user.id]);
      await db.query(
        `INSERT INTO app.password_resets (id, tenant_id, user_id, code_hash, device_id, expires_at, channel)
         VALUES ($1,$2,$3,$4,$5, now() + make_interval(mins => $6), $7)`,
        [id, station.id, user.id, await this.codeHash(db, station.id, id, code), input.deviceId, CODE_MINUTES, channel]);
      if (channel === 'email') {
        const mail = resetCodeEmail({ locale: user.locale === 'en' ? 'en' : 'ar', name: user.display_name, stationName: station.display_name,
          code, minutes: CODE_MINUTES });
        await this.outbox.enqueue(db, station.id, 'message.send', {
          channel: 'email', to: user.email, template: 'password_reset', subject: mail.subject, text: mail.text, html: mail.html,
        }, `password_reset:${id}`);
      } else {
        const phone = await openPhone(this.crypto, db, station.id, user.id, user.phone_e164!);
        await this.outbox.enqueue(db, station.id, 'message.send', {
          channel: 'sms', to: phone, template: 'password_reset',
          text: `${station.display_name}: your password reset code is ${code}. It expires in ${CODE_MINUTES} minutes. Never share it.`,
        }, `password_reset:${id}`);
      }
      await this.audit.record(db, station.id, { action: 'auth.password_reset_requested', targetType: 'user', targetId: user.id,
        actorKind: 'system', deviceId: input.deviceId, ip: input.ip ?? null, details: { channel } });
    });
    return generic;
  }

  async reset(input: Reset_Input) {
    const station = await this.stations.findActive(input.stationCode);
    const invalid = () => new Api_Error(HttpStatus.UNAUTHORIZED, 'RESET_INVALID', 'The code is wrong or expired. Ask for a new code.');
    // Wrong tries must be counted even though the request fails: decide inside, throw after the commit.
    const outcome = await this.db.withTenant(station.id, async (db) => {
      await this.auth.assertDeviceBound(db, input.deviceId);
      const { rows: [user] } = await db.query<{ id: string; username: string; status: string }>(
        `SELECT id, username, status::text AS status FROM app.users WHERE username = $1`, [input.username]);
      if (!user || user.status !== 'active') return { error: invalid() };
      const { rows: [reset] } = await db.query<{ id: string; code_hash: string; attempts: number }>(
        `SELECT id, code_hash, attempts FROM app.password_resets
          WHERE user_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [user.id]);
      if (!reset) return { error: invalid() };
      const code = input.code.replace(/\s+/g, '');
      const right = /^\d{6}$/.test(code) && Crypto_Service.sameHash(reset.code_hash, await this.codeHash(db, station.id, reset.id, code));
      if (!right) {
        const attempts = reset.attempts + 1;
        await db.query(`UPDATE app.password_resets SET attempts = $2::int, used_at = CASE WHEN $2::int >= $3::int THEN now() END WHERE id = $1`,
          [reset.id, attempts, MAX_CODE_ATTEMPTS]);
        return { error: attempts >= MAX_CODE_ATTEMPTS
          ? new Api_Error(HttpStatus.TOO_MANY_REQUESTS, 'RESET_LOCKED', 'Too many wrong codes. Ask for a new code.')
          : invalid() };
      }

      const roles = await this.auth.rolesOf(db, user.id);
      const problems = checkPassword(input.newPassword, { minLength: this.auth.passwordMinLength(roles), username: user.username });
      if (problems.length) return { error: new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PASSWORD_POLICY', 'Password does not meet the policy', problems) };

      const hash = await argon2.hash(input.newPassword, { type: argon2.argon2id });
      await db.query(`UPDATE app.password_resets SET used_at = now() WHERE id = $1`, [reset.id]);
      await db.query(
        `UPDATE app.users SET password_hash = $2, must_change_password = false, password_changed_at = now(), updated_at = now() WHERE id = $1`,
        [user.id, hash]);
      await this.auth.endAllSessions(db, user.id);
      // a success row ends any lock-out (the lock counts failures since the last success)
      await this.auth.recordAttempt(db, station.id, user.username, input.deviceId, input.ip, true, 'password_reset');
      await this.audit.record(db, station.id, { action: 'auth.password_reset', targetType: 'user', targetId: user.id,
        actorKind: 'user', actorUserId: user.id, deviceId: input.deviceId, ip: input.ip ?? null });
      return { error: null };
    });
    if (outcome.error) throw outcome.error;
    return { reset: true };
  }

  private codeHash(db: import('pg').PoolClient, tenantId: string, resetId: string, code: string) {
    return this.crypto.blindIndex(db, tenantId, 'password-reset', `${resetId}:${code}`);
  }
}
