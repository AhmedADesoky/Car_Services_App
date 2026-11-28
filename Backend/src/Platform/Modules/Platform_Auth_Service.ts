import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { checkPassword } from '../../Common/Security/Password_Policy';
import { newTotpSecret, otpauthUri, verifyTotp } from '../../Common/Security/Totp';
import { Platform_Audit } from '../Common/Platform_Audit';
import { Platform_Claims } from '../Common/Platform_Access_Guard';
import { PLATFORM_AUDIENCE, PLATFORM_CONFIG, PLATFORM_ISSUER, Platform_Config, STAFF_PASSWORD_MIN } from '../Common/Platform_Config';
import { Platform_Actor, Platform_Scope } from '../Common/Platform_Context';
import { Platform_Crypto, sha256Hex } from '../Common/Platform_Crypto';
import { Platform_Db } from '../Common/Platform_Db';
import { requirePlatformSession, revokeStaffRefreshTokens } from './Platform_Staff_Access';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
export const ISSUER_NAME = 'GarageOS Admin';

interface Staff_Row {
  id: string; email: string; full_name: string; password_hash: string; status: string; must_change_password: boolean;
  mfa_enabled: boolean; mfa_secret: Buffer | null; mfa_last_step: string | null; perm_version: number;
}

export type Login_Result =
  | { next: 'setup'; setupToken: string; mustChangePassword: boolean; mfaEnabled: boolean }
  | { next: 'mfa'; mfaToken: string }
  | { next: 'done'; accessToken: string; refreshToken: string; expiresIn: number };

@Injectable()
export class Platform_Auth_Service {
  private readonly dummyHash = argon2.hash(randomBytes(16).toString('hex'), { type: argon2.argon2id });

  constructor(
    private readonly db: Platform_Db,
    private readonly crypto: Platform_Crypto,
    private readonly audit: Platform_Audit,
    @Inject('PLATFORM_JWT') private readonly jwt: JwtService,
    @Inject(PLATFORM_CONFIG) private readonly config: Platform_Config,
  ) {}

  // ------------------------------------------------------------------ step 1: password
  async login(email: string, password: string, ip: string): Promise<Login_Result> {
    await this.assertNotLocked(email);
    const [user] = await this.db.query<Staff_Row>(`SELECT * FROM app.platform_users WHERE email = $1`, [email]);
    const ok = user
      ? await argon2.verify(user.password_hash, password)
      : await argon2.verify(await this.dummyHash, password).then(() => false);
    if (!user || !ok || !['active', 'invited'].includes(user.status)) {
      await this.recordAttempt(email, false, !user ? 'unknown_user' : !ok ? 'bad_password' : user.status, ip);
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    }
    await this.recordAttempt(email, true, 'password_ok', ip);
    if (user.must_change_password || !user.mfa_enabled) {
      return { next: 'setup', setupToken: await this.sign(user, 'setup', 15 * 60), mustChangePassword: user.must_change_password, mfaEnabled: user.mfa_enabled };
    }
    return { next: 'mfa', mfaToken: await this.sign(user, 'mfa', 5 * 60) };
  }

  // ------------------------------------------------------------------ step 2: TOTP
  async verifyMfa(actor: Platform_Actor, code: string, userAgent: string): Promise<Login_Result> {
    const outcome = await this.db.tx(async (tx) => {
      const user = await this.lockStaff(tx, actor);
      await this.assertNotLocked(user.email, tx);
      if (!user.mfa_enabled || !user.mfa_secret || user.must_change_password) {
        throw new Api_Error(HttpStatus.CONFLICT, 'MFA_NOT_ENABLED', 'Finish setting up the account first');
      }
      const step = verifyTotp(this.crypto.decrypt(user.mfa_secret, `mfa:${user.id}`), code);
      if (step === null || (user.mfa_last_step !== null && step <= Number(user.mfa_last_step))) {
        await this.recordAttempt(user.email, false, 'bad_totp', actor.ip, tx);
        return new Api_Error(HttpStatus.UNAUTHORIZED, 'INVALID_CODE', 'The code is wrong or already used');
      }
      await this.recordAttempt(user.email, true, 'mfa_ok', actor.ip, tx);
      await tx.query(`UPDATE app.platform_users SET mfa_last_step = $2, last_login_at = now() WHERE id = $1`, [user.id, step]);
      await this.audit.record(tx, { actorId: user.id, actorEmail: user.email, action: 'session.login', targetType: 'session', ip: actor.ip });
      return this.issue(tx, user, actor.ip, userAgent, randomUUID());
    });
    if (outcome instanceof Api_Error) throw outcome;
    return outcome;
  }

  // ------------------------------------------------------------------ setup: password change
  async changePassword(actor: Platform_Actor, currentPassword: string, newPassword: string, userAgent: string): Promise<Login_Result> {
    const outcome = await this.db.tx(async (tx) => {
      const user = await this.lockStaff(tx, actor);
      await this.assertNotLocked(user.email, tx);
      if (!(await argon2.verify(user.password_hash, currentPassword))) {
        await this.recordAttempt(user.email, false, 'bad_password_change', actor.ip, tx);
        return new Api_Error(HttpStatus.UNAUTHORIZED, 'INVALID_CREDENTIALS', 'Current password is incorrect');
      }
      const problems = checkPassword(newPassword, { minLength: STAFF_PASSWORD_MIN, username: user.email });
      if (newPassword === currentPassword) problems.push('TOO_COMMON');
      if (problems.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PASSWORD_POLICY', 'Password does not meet the policy', problems);
      const hash = await argon2.hash(newPassword, { type: argon2.argon2id });
      const { rows } = await tx.query<Staff_Row>(
        `UPDATE app.platform_users SET password_hash = $2, must_change_password = false, perm_version = perm_version + 1
          WHERE id = $1 RETURNING *`, [user.id, hash]);
      await revokeStaffRefreshTokens(tx, user.id);
      await this.audit.record(tx, { actorId: user.id, actorEmail: user.email, action: 'staff.password_change', targetType: 'staff', targetId: user.id, ip: actor.ip });
      const updated = rows[0];
      if (!updated.mfa_enabled) {
        return { next: 'setup', setupToken: await this.sign(updated, 'setup', 15 * 60), mustChangePassword: false, mfaEnabled: false } as Login_Result;
      }
      // 2FA already on: the new password alone is not enough, ask for the code again
      return { next: 'mfa', mfaToken: await this.sign(updated, 'mfa', 5 * 60) } as Login_Result;
    });
    if (outcome instanceof Api_Error) throw outcome;
    return outcome;
  }

  // ------------------------------------------------------------------ setup: 2FA
  async startMfaSetup(actor: Platform_Actor): Promise<{ secret: string; otpauthUri: string }> {
    return this.db.tx(async (tx) => {
      const user = await this.lockStaff(tx, actor);
      if (user.mfa_enabled) throw new Api_Error(HttpStatus.CONFLICT, 'MFA_ALREADY_ENABLED', '2FA is already enabled');
      if (user.must_change_password) throw new Api_Error(HttpStatus.CONFLICT, 'PASSWORD_CHANGE_REQUIRED', 'Change your password first');
      const aad = `mfa:${user.id}`;
      const secret = user.mfa_secret ? this.crypto.decrypt(user.mfa_secret, aad) : newTotpSecret();
      if (!user.mfa_secret) {
        await tx.query(`UPDATE app.platform_users SET mfa_secret = $2 WHERE id = $1`, [user.id, this.crypto.encrypt(secret, aad)]);
      }
      return { secret, otpauthUri: otpauthUri(ISSUER_NAME, user.email, secret) };
    });
  }

  async enableMfa(actor: Platform_Actor, code: string, userAgent: string): Promise<Login_Result> {
    const outcome = await this.db.tx(async (tx) => {
      const user = await this.lockStaff(tx, actor);
      await this.assertNotLocked(user.email, tx);
      if (user.mfa_enabled) throw new Api_Error(HttpStatus.CONFLICT, 'MFA_ALREADY_ENABLED', '2FA is already enabled');
      if (user.must_change_password) throw new Api_Error(HttpStatus.CONFLICT, 'PASSWORD_CHANGE_REQUIRED', 'Change your password first');
      if (!user.mfa_secret) throw new Api_Error(HttpStatus.CONFLICT, 'MFA_SETUP_NOT_STARTED', 'Start 2FA setup first');
      const step = verifyTotp(this.crypto.decrypt(user.mfa_secret, `mfa:${user.id}`), code);
      if (step === null) {
        await this.recordAttempt(user.email, false, 'bad_totp_setup', actor.ip, tx);
        return new Api_Error(HttpStatus.UNAUTHORIZED, 'INVALID_CODE', 'The code is wrong, check the time on your phone');
      }
      await this.recordAttempt(user.email, true, 'mfa_ok', actor.ip, tx);
      const { rows } = await tx.query<Staff_Row>(
        `UPDATE app.platform_users SET mfa_enabled = true, mfa_last_step = $2, status = 'active', last_login_at = now(),
                perm_version = perm_version + 1 WHERE id = $1 RETURNING *`, [user.id, step]);
      await this.audit.record(tx, { actorId: user.id, actorEmail: user.email, action: 'staff.mfa_enabled', targetType: 'staff', targetId: user.id, ip: actor.ip });
      return this.issue(tx, rows[0], actor.ip, userAgent, randomUUID());
    });
    if (outcome instanceof Api_Error) throw outcome;
    return outcome;
  }

  // ------------------------------------------------------------------ sessions
  async refresh(refreshToken: string, ip: string, userAgent: string): Promise<Login_Result> {
    const hash = sha256Hex(refreshToken);
    const outcome = await this.db.tx(async (tx) => {
      const { rows: [owner] } = await tx.query<{ user_id: string }>(
        `SELECT user_id FROM app.platform_refresh_tokens WHERE token_hash = $1`, [hash]);
      if (!owner) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Session expired, sign in again');
      // Use the same user-then-refresh lock order as password, role and status changes.
      const { rows: [user] } = await tx.query<Staff_Row>(`SELECT * FROM app.platform_users WHERE id = $1 FOR UPDATE`, [owner.user_id]);
      const { rows } = await tx.query<{
        id: string; family_id: string; expires_at: string; expired: boolean; rotated_at: Date | null; revoked_at: Date | null;
      }>(
        `SELECT id, family_id, expires_at::text, expires_at <= clock_timestamp() AS expired, rotated_at, revoked_at
           FROM app.platform_refresh_tokens WHERE token_hash = $1 FOR UPDATE`, [hash]);
      const row = rows[0];
      if (!row) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_INVALID', 'Session expired, sign in again');
      if (row.rotated_at || row.revoked_at) {
        await tx.query(`UPDATE app.platform_refresh_tokens SET revoked_at = clock_timestamp()
                         WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL`, [owner.user_id, row.family_id]);
        return new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_REUSED', 'Session revoked, sign in again');
      }
      if (row.expired) throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_EXPIRED', 'Session expired, sign in again');
      if (!user || user.status !== 'active' || !user.mfa_enabled || user.must_change_password) {
        throw new Api_Error(HttpStatus.UNAUTHORIZED, 'USER_INACTIVE', 'Account is not active');
      }
      await tx.query(`UPDATE app.platform_refresh_tokens SET rotated_at = now() WHERE id = $1`, [row.id]);
      return this.issue(tx, user, ip, userAgent, row.family_id, row.expires_at);
    });
    if (outcome instanceof Api_Error) throw outcome;
    return outcome;
  }

  async logout(actor: Platform_Actor): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.lockStaff(tx, actor);
      await tx.query(`UPDATE app.platform_refresh_tokens SET revoked_at = clock_timestamp()
                       WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL`, [actor.id, actor.sessionFamily]);
    });
  }

  async me(actor: Platform_Actor) {
    const [row] = await this.db.query<{ id: string; email: string; full_name: string; department: string | null; roles: string[]; last_login_at: Date | null }>(
      `SELECT u.id, u.email, u.full_name, d.name AS department, u.last_login_at,
              coalesce(array_agg(r.name ORDER BY r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles
         FROM app.platform_users u
         LEFT JOIN app.platform_departments d ON d.id = u.department_id
         LEFT JOIN app.platform_user_roles ur ON ur.user_id = u.id
         LEFT JOIN app.platform_roles r ON r.id = ur.role_id
        WHERE u.id = $1 GROUP BY u.id, d.name`, [actor.id]);
    return { id: row.id, email: row.email, fullName: row.full_name, department: row.department, roles: row.roles,
      permissions: [...actor.permissions].sort(), lastLoginAt: row.last_login_at };
  }

  // ------------------------------------------------------------------ helpers
  private async lockStaff(tx: PoolClient, actor: Platform_Actor): Promise<Staff_Row> {
    const { rows: [user] } = await tx.query<Staff_Row>(`SELECT * FROM app.platform_users WHERE id = $1 FOR UPDATE`, [actor.id]);
    if (!user || (user.status !== 'active' && !(actor.scope === 'setup' && user.status === 'invited'))) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'USER_INACTIVE', 'Account is not active');
    }
    if (user.perm_version !== actor.permVersion) {
      throw new Api_Error(HttpStatus.UNAUTHORIZED, 'TOKEN_STALE', 'Session changed, sign in again');
    }
    if (actor.scope === 'full') await requirePlatformSession(tx, actor);
    return user;
  }

  private async assertNotLocked(email: string, tx?: PoolClient): Promise<void> {
    const sql = `SELECT count(*)::int AS n FROM app.platform_login_attempts
        WHERE email = $1 AND success = false AND at > now() - make_interval(mins => $2)
          AND at > coalesce((SELECT max(at) FROM app.platform_login_attempts WHERE email = $1 AND success AND reason <> 'password_ok'), '-infinity')`;
    const args = [email, LOCK_MINUTES];
    const [row] = tx ? (await tx.query<{ n: number }>(sql, args)).rows : await this.db.query<{ n: number }>(sql, args);
    if (row.n >= MAX_FAILED) throw new Api_Error(HttpStatus.LOCKED, 'ACCOUNT_LOCKED', `Too many attempts. Try again in ${LOCK_MINUTES} minutes.`);
  }

  private async recordAttempt(email: string, success: boolean, reason: string, ip: string, tx?: PoolClient): Promise<void> {
    const sql = `INSERT INTO app.platform_login_attempts (email, success, reason, ip) VALUES ($1,$2,$3,$4)`;
    const params = [email, success, reason, ip];
    if (tx) await tx.query(sql, params);
    else await this.db.query(sql, params);
  }

  private sign(user: Staff_Row, scope: Platform_Scope, ttlSeconds: number, sessionFamily?: string): Promise<string> {
    const claims: Platform_Claims = { sub: user.id, scp: scope, pv: user.perm_version, sid: sessionFamily };
    return this.jwt.signAsync(claims, {
      secret: this.config.PLATFORM_JWT_SECRET, algorithm: 'HS256', issuer: PLATFORM_ISSUER, audience: PLATFORM_AUDIENCE, expiresIn: ttlSeconds,
    });
  }

  private async issue(tx: PoolClient, user: Staff_Row, ip: string, userAgent: string, familyId: string, expiresAt?: string): Promise<Login_Result> {
    const accessToken = await this.sign(user, 'full', this.config.PLATFORM_ACCESS_TTL_SECONDS, familyId);
    const refreshToken = randomBytes(32).toString('base64url');
    await tx.query(
      `INSERT INTO app.platform_refresh_tokens (user_id, family_id, token_hash, expires_at, ip, user_agent)
       VALUES ($1,$2,$3, coalesce($7::timestamptz, clock_timestamp() + make_interval(hours => $4)), $5, $6)`,
      [user.id, familyId, sha256Hex(refreshToken), this.config.PLATFORM_REFRESH_TTL_HOURS, ip, userAgent.slice(0, 200), expiresAt ?? null]);
    return { next: 'done', accessToken, refreshToken, expiresIn: this.config.PLATFORM_ACCESS_TTL_SECONDS };
  }
}
