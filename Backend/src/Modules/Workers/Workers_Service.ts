import { HttpStatus, Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomBytes } from 'crypto';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Outbox } from '../../Common/Outbox/Outbox';
import { Plan_Limits } from '../../Common/Plans/Plan_Limits';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { normalPhone, phoneColumns } from '../../Common/Security/Phone_Crypto';
import { currentTenant, Tenant_Context } from '../../Common/Tenant_Context/Tenant_Store';
import { Auth_Service } from '../Auth/Auth_Service';
import { Account_Invitations, Invite_Channel } from './Account_Invitations';
import { expectedVersion } from './Versioning';

/** Roles a manager may give from the worker screens (owners are made in the roles screen, by an owner). */
export const STAFF_ROLES = ['worker', 'cashier', 'branch_manager', 'accountant'] as const;
/** Who may see national ID and pay (column-level rule, spec 7.5). */
const CONFIDENTIAL_ROLES = ['owner', 'accountant'];

export interface Schedule_Entry { weekday: number; start: string; end: string }
export interface Worker_Input {
  fullNameEn: string; fullNameAr?: string; phone: string; whatsapp?: string;
  emergencyContact?: { name: string; phone: string; relation?: string };
  nationalId?: string; birthDate?: string; gender?: 'm' | 'f'; nationality?: string;
  jobTitle?: string; skills?: string[]; employmentType?: 'full_time' | 'part_time' | 'contract'; hireDate?: string;
  assignedHoursPerDay?: number; payBase?: number; payHourly?: number; commissionPct?: number;
  branchIds: string[]; primaryBranchId: string; role?: typeof STAFF_ROLES[number]; roleId?: string; username?: string;
  schedule?: Schedule_Entry[];
  email?: string;
  /** how the activation link is sent (the person then chooses their own password) */
  inviteBy?: Invite_Channel;
}

interface Worker_Row {
  user_id: string; username: string; status: string; must_change_password: boolean; last_login_at: Date | null; locale: string;
  employee_code: string; full_name_en: string; full_name_ar: string | null; photo_uri: string | null; national_id: Buffer | null;
  birth_date: string | null; gender: string | null; nationality: string | null; mobile: Buffer | null; whatsapp: Buffer | null;
  emergency_contact: Buffer | null; job_title: string | null; skills: string[]; employment_type: string; hire_date: string | null;
  end_date: string | null; primary_branch_id: string | null; primary_branch_name: string | null; assigned_hours_per_day: string;
  pay_base: string | null; pay_hourly: string | null; commission_pct: string | null; deactivation_reason: string | null;
  version: number; roles: string[]; face_enrolled: boolean; email: string | null;
}

const WORKER_SELECT = `
  SELECT wp.*, u.id AS user_id, u.username::text AS username, u.status::text AS status, u.must_change_password, u.last_login_at, u.locale, u.email::text AS email,
         b.name AS primary_branch_name, to_char(wp.birth_date, 'YYYY-MM-DD') AS birth_date, to_char(wp.hire_date, 'YYYY-MM-DD') AS hire_date,
         to_char(wp.end_date, 'YYYY-MM-DD') AS end_date,
         ARRAY(SELECT r.name FROM app.user_roles ur JOIN app.roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
                WHERE ur.tenant_id = wp.tenant_id AND ur.user_id = wp.user_id ORDER BY r.name) AS roles,
         EXISTS (SELECT 1 FROM app.face_templates f WHERE f.tenant_id = wp.tenant_id AND f.user_id = wp.user_id AND f.revoked_at IS NULL) AS face_enrolled
    FROM app.worker_profiles wp
    JOIN app.users u ON u.tenant_id = wp.tenant_id AND u.id = wp.user_id
    LEFT JOIN app.branches b ON b.tenant_id = wp.tenant_id AND b.id = wp.primary_branch_id`;

/** 12 characters, every character class, no look-alikes. Shown once on the manager's screen, never stored. */
export function temporaryPassword(): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%*-_'];
  const all = sets.join('');
  const pick = (s: string) => s[randomBytes(1)[0] % s.length];
  const chars = sets.map(pick);
  while (chars.length < 12) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomBytes(1)[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/**
 * Worker lifecycle (W1-W7, spec section 7). Every method runs in the caller's station (RLS) and writes the audit
 * log in the same transaction. People without a worker profile (owners) are not reachable here: 404.
 */
@Injectable()
export class Workers_Service {
  constructor(
    private readonly crypto: Crypto_Service,
    private readonly limits: Plan_Limits,
    private readonly audit: Station_Audit,
    private readonly outbox: Outbox,
    private readonly auth: Auth_Service,
    private readonly invitations: Account_Invitations,
  ) {}

  /* ===================================================================================== read */

  async list(db: PoolClient, f: { q?: string; status?: string; branchId?: string; role?: string; cursor?: string; limit: number }) {
    const ctx = currentTenant();
    const params: unknown[] = [ctx.tenantId];
    const where = ['wp.tenant_id = $1'];
    if (f.status) { params.push(f.status); where.push(`u.status::text = $${params.length}`); }
    else where.push(`u.status::text <> 'anonymized'`);
    if (f.branchId) { params.push(f.branchId); where.push(`EXISTS (SELECT 1 FROM app.worker_branches wb WHERE wb.tenant_id = wp.tenant_id AND wb.user_id = wp.user_id AND wb.branch_id = $${params.length})`); }
    if (f.role) { params.push(f.role); where.push(`EXISTS (SELECT 1 FROM app.user_roles ur JOIN app.roles r ON r.id = ur.role_id WHERE ur.tenant_id = wp.tenant_id AND ur.user_id = wp.user_id AND r.name = $${params.length})`); }
    if (f.q) {
      const digits = f.q.replace(/[^\d+]/g, '');
      const phoneHash = digits.length >= 8 ? await this.crypto.blindIndex(db, ctx.tenantId, 'phone', normalPhone(digits.startsWith('+') ? digits : `+965${digits.slice(-8)}`)) : null;
      params.push(`%${f.q.replace(/[%_]/g, '')}%`, phoneHash);
      where.push(`(wp.full_name_en ILIKE $${params.length - 1} OR wp.full_name_ar ILIKE $${params.length - 1} OR u.username::text ILIKE $${params.length - 1}
                   OR wp.employee_code ILIKE $${params.length - 1} OR wp.mobile_hash = $${params.length})`);
    }
    if (f.cursor) {
      const [name, id] = Buffer.from(f.cursor, 'base64url').toString('utf8').split('\u0000');
      params.push(name, id);
      where.push(`(wp.full_name_en, wp.user_id) > ($${params.length - 1}, $${params.length}::uuid)`);
    }
    params.push(f.limit + 1);
    const { rows } = await db.query<Worker_Row>(`${WORKER_SELECT} WHERE ${where.join(' AND ')} ORDER BY wp.full_name_en, wp.user_id LIMIT $${params.length}`, params);
    const page = rows.slice(0, f.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => this.summary(r)),
      nextCursor: rows.length > f.limit && last ? Buffer.from(`${last.full_name_en}\u0000${last.user_id}`).toString('base64url') : null,
      seats: await this.limits.usage(db, ctx.tenantId, 'workers'),
    };
  }

  async get(db: PoolClient, userId: string) {
    const ctx = currentTenant();
    return this.detail(db, ctx, await this.row(db, userId));
  }

  async suggestUsername(db: PoolClient, fullName: string): Promise<string> {
    const base = fullName.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase().trim()
      .split(/\s+/).filter(Boolean).slice(0, 2).join('.').replace(/[^a-z0-9.]/g, '') || 'worker';
    const { rows } = await db.query<{ username: string }>(
      `SELECT username::text AS username FROM app.users WHERE username::text ~ ('^' || $1 || '([0-9]+)?$')`, [base.replace(/\./g, '\\.')]);
    const taken = new Set(rows.map((r) => r.username));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
  }

  /* ==================================================================================== write */

  /**
   * W2: creates the account + profile + branches + schedule. The account starts 'invited' with no usable password:
   * a one-time link goes to the person by SMS or email (the manager chooses) and they choose their own password.
   */
  async create(db: PoolClient, input: Worker_Input) {
    const ctx = currentTenant();
    this.assertConfidentialAllowed(ctx, input);
    const seats = await this.limits.assert(db, ctx.tenantId, 'workers');
    const roleId = await this.grantableRoleId(db, ctx, input.role, input.roleId);
    await this.assertBranches(db, input.branchIds, input.primaryBranchId);

    const username = (input.username ?? await this.suggestUsername(db, input.fullNameEn)).toLowerCase();
    const taken = await db.query(`SELECT 1 FROM app.users WHERE username = $1`, [username]);
    if (taken.rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'USERNAME_TAKEN', 'This username is already used in your station',
      [{ suggestion: await this.suggestUsername(db, input.fullNameEn) }]);

    const inviteBy: Invite_Channel = input.inviteBy ?? (input.email ? 'email' : 'sms');
    if (inviteBy === 'email' && !input.email) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'EMAIL_MISSING', 'Add an email address to send the invitation by email');
    }
    // nobody knows this password (random, never stored or shown): the account works only after the person chooses one
    const { rows: [user] } = await db.query<{ id: string }>(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status, must_change_password, locale, created_by, email)
       VALUES ($1,$2,$3,$4,'invited',false,$5,$6,$7) RETURNING id`,
      [ctx.tenantId, username, input.fullNameEn, await argon2.hash(randomBytes(32).toString('base64url'), { type: argon2.argon2id }), 'ar', ctx.userId,
        input.email ?? null]);
    const phone = await phoneColumns(this.crypto, db, ctx.tenantId, user.id, input.phone);
    await db.query(`UPDATE app.users SET phone_e164 = $2, phone_hash = $3 WHERE id = $1`, [user.id, phone.phone_e164, phone.phone_hash]);
    await db.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) VALUES ($1,$2,$3)`, [ctx.tenantId, user.id, roleId]);

    const code = await this.nextEmployeeCode(db, ctx.tenantId);
    const enc = await this.encryptFields(db, ctx.tenantId, user.id, input);
    await db.query(
      `INSERT INTO app.worker_profiles (tenant_id, user_id, employee_code, full_name_en, full_name_ar, national_id, birth_date, gender, nationality,
              mobile, mobile_hash, whatsapp, emergency_contact, job_title, skills, employment_type, hire_date, primary_branch_id,
              assigned_hours_per_day, pay_base, pay_hourly, commission_pct)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [ctx.tenantId, user.id, code, input.fullNameEn, input.fullNameAr ?? null, enc.nationalId, input.birthDate ?? null, input.gender ?? null,
        input.nationality ?? null, enc.mobile, phone.phone_hash, enc.whatsapp, enc.emergencyContact, input.jobTitle ?? null, input.skills ?? [],
        input.employmentType ?? 'full_time', input.hireDate ?? null, input.primaryBranchId, input.assignedHoursPerDay ?? 8,
        input.payBase ?? null, input.payHourly ?? null, input.commissionPct ?? null]);
    await this.writeBranches(db, ctx.tenantId, user.id, input.branchIds, input.primaryBranchId);
    if (input.schedule?.length) await this.writeSchedule(db, ctx.tenantId, user.id, input.schedule, true);

    const invitation = await this.invitations.send(db, ctx.tenantId, { userId: user.id, purpose: 'activate', channel: inviteBy, createdBy: ctx.userId });
    await this.audit.record(db, ctx.tenantId, { action: 'worker.create', targetType: 'user', targetId: user.id,
      details: { employeeCode: code, roleId, branches: input.branchIds.length, invitedBy: inviteBy } });
    return {
      worker: await this.get(db, user.id),
      invitation,                                 // { sentBy, expiresAt } - no password: the person chooses it from the link
      seats: { used: seats.used + 1, limit: seats.limit },
    };
  }

  /** W2 edit. Fields not sent are kept. Confidential fields only from owner / accountant. */
  async update(db: PoolClient, userId: string, input: Partial<Worker_Input>, ifMatch?: string) {
    const ctx = currentTenant();
    this.assertConfidentialAllowed(ctx, input);
    const current = await this.row(db, userId, true);
    expectedVersion(ifMatch, current.version);
    const enc = await this.encryptFields(db, ctx.tenantId, userId, input);
    if (input.phone) {
      const phone = await phoneColumns(this.crypto, db, ctx.tenantId, userId, input.phone);
      await db.query(`UPDATE app.users SET phone_e164 = $2, phone_hash = $3 WHERE id = $1`, [userId, phone.phone_e164, phone.phone_hash]);
      await db.query(`UPDATE app.worker_profiles SET mobile_hash = $2 WHERE user_id = $1`, [userId, phone.phone_hash]);
    }
    if (input.fullNameEn) await db.query(`UPDATE app.users SET display_name = $2, updated_at = now() WHERE id = $1`, [userId, input.fullNameEn]);
    if (input.email) await db.query(`UPDATE app.users SET email = $2, updated_at = now() WHERE id = $1`, [userId, input.email]);
    const set = (v: unknown) => v === undefined ? null : v;
    await db.query(
      `UPDATE app.worker_profiles SET
          full_name_en = coalesce($2, full_name_en), full_name_ar = coalesce($3, full_name_ar),
          national_id = coalesce($4, national_id), birth_date = coalesce($5::date, birth_date), gender = coalesce($6, gender),
          nationality = coalesce($7, nationality), mobile = coalesce($8, mobile), whatsapp = coalesce($9, whatsapp),
          emergency_contact = coalesce($10, emergency_contact), job_title = coalesce($11, job_title), skills = coalesce($12, skills),
          employment_type = coalesce($13, employment_type), hire_date = coalesce($14::date, hire_date),
          assigned_hours_per_day = coalesce($15, assigned_hours_per_day), pay_base = coalesce($16, pay_base),
          pay_hourly = coalesce($17, pay_hourly), commission_pct = coalesce($18, commission_pct),
          version = version + 1, updated_at = now()
        WHERE user_id = $1`,
      [userId, set(input.fullNameEn), set(input.fullNameAr), enc.nationalId, set(input.birthDate), set(input.gender), set(input.nationality),
        enc.mobile, enc.whatsapp, enc.emergencyContact, set(input.jobTitle), set(input.skills), set(input.employmentType), set(input.hireDate),
        set(input.assignedHoursPerDay), set(input.payBase), set(input.payHourly), set(input.commissionPct)]);
    // before/after for plain fields; personal data is logged by NAME only (the audit log must not hold PII)
    const plain = ['jobTitle', 'employmentType', 'assignedHoursPerDay', 'skills'] as const;
    const before = Object.fromEntries(plain.filter((k) => input[k] !== undefined).map((k) => [k, this.summaryField(current, k)]));
    const after = Object.fromEntries(plain.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
    await this.audit.record(db, ctx.tenantId, { action: 'worker.update', targetType: 'user', targetId: userId,
      details: { changed: Object.keys(input).sort(), before, after } });
    return this.get(db, userId);
  }

  /** Branch transfer / extra branches. History is kept; the new check-in area applies from the next check-in. */
  async setBranches(db: PoolClient, userId: string, branchIds: string[], primaryBranchId: string) {
    const ctx = currentTenant();
    await this.row(db, userId, true);
    await this.assertBranches(db, branchIds, primaryBranchId);
    await db.query(`DELETE FROM app.worker_branches WHERE user_id = $1`, [userId]);
    await this.writeBranches(db, ctx.tenantId, userId, branchIds, primaryBranchId);
    await db.query(`UPDATE app.worker_profiles SET primary_branch_id = $2, version = version + 1, updated_at = now() WHERE user_id = $1`, [userId, primaryBranchId]);
    await this.audit.record(db, ctx.tenantId, { action: 'worker.branches_update', targetType: 'user', targetId: userId, details: { branchIds, primaryBranchId } });
    return this.get(db, userId);
  }

  /** Weekly schedule. Applies from tomorrow unless immediate (today's shift is not changed under someone's feet). */
  async setSchedule(db: PoolClient, userId: string, entries: Schedule_Entry[], immediate: boolean) {
    const ctx = currentTenant();
    await this.row(db, userId, true);
    await this.writeSchedule(db, ctx.tenantId, userId, entries, immediate);
    await db.query(`UPDATE app.worker_profiles SET version = version + 1, updated_at = now() WHERE user_id = $1`, [userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'worker.schedule_update', targetType: 'user', targetId: userId, details: { entries: entries.length, immediate } });
    return this.get(db, userId);
  }

  /**
   * W5: sends the person a one-time link to choose a NEW password (by SMS or email). The manager never sees or sets
   * it. The old password keeps working until the link is used; then every session ends.
   * For an account that was never activated, this sends a fresh activation link instead (the old one is revoked).
   */
  async resetPassword(db: PoolClient, userId: string, by?: Invite_Channel) {
    const ctx = currentTenant();
    const current = await this.row(db, userId, true);
    if (!['active', 'invited'].includes(current.status)) {
      throw new Api_Error(HttpStatus.CONFLICT, 'INVALID_STATUS_CHANGE', `Cannot send a password link to a ${current.status} account`);
    }
    const { rows: [u] } = await db.query<{ email: string | null }>(`SELECT email::text AS email FROM app.users WHERE id = $1`, [userId]);
    const channel: Invite_Channel = by ?? (u?.email ? 'email' : 'sms');
    const purpose = current.status === 'invited' ? 'activate' : 'reset';
    const sent = await this.invitations.send(db, ctx.tenantId, { userId, purpose, channel, createdBy: ctx.userId });
    await this.audit.record(db, ctx.tenantId, { action: purpose === 'reset' ? 'worker.password_link' : 'worker.invitation_resend',
      targetType: 'user', targetId: userId, details: { sentBy: channel } });
    return sent;
  }

  /** The newest account link of a worker (for the worker screen). */
  async invitationStatus(db: PoolClient, userId: string) {
    await this.row(db, userId);
    return { invitation: await this.invitations.latest(db, userId) };
  }

  async setStatus(db: PoolClient, userId: string, status: 'suspended' | 'active', reason?: string) {
    const ctx = currentTenant();
    const current = await this.row(db, userId, true);
    if (userId === ctx.userId) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_YOURSELF', 'You cannot change your own status');
    if (status === 'suspended' && current.status !== 'active') throw new Api_Error(HttpStatus.CONFLICT, 'INVALID_STATUS_CHANGE', `Cannot suspend a ${current.status} account`);
    if (status === 'active' && current.status !== 'suspended') throw new Api_Error(HttpStatus.CONFLICT, 'INVALID_STATUS_CHANGE', `Cannot reactivate a ${current.status} account`);
    await db.query(`UPDATE app.users SET status = $2::app.user_status, updated_at = now() WHERE id = $1`, [userId, status]);
    if (status === 'suspended') await this.auth.endAllSessions(db, userId);
    await db.query(`UPDATE app.worker_profiles SET version = version + 1, updated_at = now() WHERE user_id = $1`, [userId]);
    await this.audit.record(db, ctx.tenantId, { action: status === 'suspended' ? 'worker.suspend' : 'worker.reactivate', targetType: 'user',
      targetId: userId, details: { reason: reason ?? null } });
    return this.get(db, userId);
  }

  /**
   * W6: end of employment. Open order items must all be reassigned (orders arrive in phase 4 - the check is in place
   * for the request shape). Sessions and phones are revoked, the face template is deleted after 30 days, the seat is freed.
   */
  async deactivate(db: PoolClient, userId: string, input: { endDate: string; reason: string; reassign: Array<{ itemId: string; toWorkerId: string }> }) {
    const ctx = currentTenant();
    const current = await this.row(db, userId, true);
    if (userId === ctx.userId) throw new Api_Error(HttpStatus.CONFLICT, 'NOT_YOURSELF', 'You cannot deactivate yourself');
    if (current.status === 'deactivated' || current.status === 'anonymized') throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_DEACTIVATED', 'This worker is already deactivated');
    const openItems = await this.openOrderItems(db, userId);
    const left = openItems.filter((id) => !input.reassign.some((r) => r.itemId === id));
    if (left.length) throw new Api_Error(HttpStatus.CONFLICT, 'HAS_OPEN_ITEMS', 'Reassign every open job first', left.map((itemId) => ({ itemId })));
    await db.query(`UPDATE app.users SET status = 'deactivated', updated_at = now() WHERE id = $1`, [userId]);
    await this.auth.endAllSessions(db, userId);
    // the worker's own phones are unbound; a phone that other staff also use (shared counter phone) stays bound
    await db.query(`UPDATE app.devices d SET revoked_at = now() WHERE d.user_id IS NULL AND d.revoked_at IS NULL
                      AND d.id IN (SELECT device_id FROM app.refresh_tokens WHERE user_id = $1)
                      AND NOT EXISTS (SELECT 1 FROM app.refresh_tokens r WHERE r.device_id = d.id AND r.user_id <> $1)`, [userId]);
    await db.query(`UPDATE app.face_templates SET delete_after = now() + interval '30 days' WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    await db.query(`UPDATE app.worker_profiles SET end_date = $2::date, deactivation_reason = $3, version = version + 1, updated_at = now() WHERE user_id = $1`,
      [userId, input.endDate, input.reason]);
    await this.audit.record(db, ctx.tenantId, { action: 'worker.deactivate', targetType: 'user', targetId: userId,
      details: { endDate: input.endDate, reason: input.reason, reassigned: input.reassign.length } });
    return this.get(db, userId);
  }

  async devices(db: PoolClient, userId: string) {
    await this.row(db, userId);
    const { rows } = await db.query<{ id: string; platform: string; model: string | null; app_version: string | null; signed_in: boolean; revoked_at: Date | null; last_seen: Date | null }>(
      `SELECT d.id, d.platform, d.model, d.app_version, d.user_id = $1 AS signed_in, d.revoked_at,
              (SELECT max(r.created_at) FROM app.refresh_tokens r WHERE r.device_id = d.id AND r.user_id = $1) AS last_seen
         FROM app.devices d
        WHERE d.user_id = $1 OR d.id IN (SELECT device_id FROM app.refresh_tokens WHERE user_id = $1)
        ORDER BY last_seen DESC NULLS LAST LIMIT 20`, [userId]);
    return rows.map((r) => ({ deviceId: r.id, platform: r.platform, model: r.model, appVersion: r.app_version, signedIn: r.signed_in && !r.revoked_at,
      revoked: !!r.revoked_at, lastSeen: r.last_seen }));
  }

  /** Sign the worker out on one phone (lost / shared phone). */
  async revokeDevice(db: PoolClient, userId: string, deviceId: string) {
    const ctx = currentTenant();
    await this.row(db, userId);
    const { rowCount } = await db.query(
      `UPDATE app.devices SET user_id = NULL WHERE id = $2 AND (user_id = $1 OR id IN (SELECT device_id FROM app.refresh_tokens WHERE user_id = $1))`, [userId, deviceId]);
    if (!rowCount) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Device not found');
    await db.query(`UPDATE app.refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND device_id = $2 AND revoked_at IS NULL`, [userId, deviceId]);
    await db.query(`UPDATE app.users SET perm_version = perm_version + 1 WHERE id = $1`, [userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'worker.device_sign_out', targetType: 'user', targetId: userId, details: { deviceId } });
    return { signedOut: true };
  }

  /* ========================================================================= W7 my profile */

  async myProfile(db: PoolClient) {
    const ctx = currentTenant();
    const { rows } = await db.query<Worker_Row>(`${WORKER_SELECT} WHERE wp.user_id = $1`, [ctx.userId]);
    if (!rows[0]) {   // owners have no worker profile
      const { rows: [u] } = await db.query<{ username: string; display_name: string; locale: string }>(
        `SELECT username::text AS username, display_name, locale FROM app.users WHERE id = $1`, [ctx.userId]);
      return { id: ctx.userId, username: u.username, fullNameEn: u.display_name, locale: u.locale, roles: ctx.roles, hasWorkerProfile: false };
    }
    return { ...(await this.detail(db, ctx, rows[0])), hasWorkerProfile: true };
  }

  /** A worker may change only: phone, WhatsApp, emergency contact, language. */
  async updateMyProfile(db: PoolClient, input: { phone?: string; whatsapp?: string; emergencyContact?: Worker_Input['emergencyContact']; locale?: 'ar' | 'en'; email?: string }) {
    const ctx = currentTenant();
    if (input.locale) await db.query(`UPDATE app.users SET locale = $2, updated_at = now() WHERE id = $1`, [ctx.userId, input.locale]);
    if (input.email) {
      // the email that receives 2-step codes is changed only through 2-step set-up, never from the profile
      const { rows: [me] } = await db.query<{ mfa_type: string }>(`SELECT mfa_type FROM app.users WHERE id = $1`, [ctx.userId]);
      if (me?.mfa_type === 'email') {
        throw new Api_Error(HttpStatus.CONFLICT, 'EMAIL_USED_FOR_2FA', 'This email receives your 2-step codes. Change it from 2-step verification settings.');
      }
      await db.query(`UPDATE app.users SET email = $2, updated_at = now() WHERE id = $1`, [ctx.userId, input.email]);
    }
    const profile = await db.query(`SELECT 1 FROM app.worker_profiles WHERE user_id = $1`, [ctx.userId]);
    if (input.phone) {
      const phone = await phoneColumns(this.crypto, db, ctx.tenantId, ctx.userId, input.phone);
      await db.query(`UPDATE app.users SET phone_e164 = $2, phone_hash = $3 WHERE id = $1`, [ctx.userId, phone.phone_e164, phone.phone_hash]);
      if (profile.rowCount) await db.query(`UPDATE app.worker_profiles SET mobile_hash = $2 WHERE user_id = $1`, [ctx.userId, phone.phone_hash]);
    }
    if (profile.rowCount) {
      const enc = await this.encryptFields(db, ctx.tenantId, ctx.userId, input);
      await db.query(`UPDATE app.worker_profiles SET mobile = coalesce($2, mobile), whatsapp = coalesce($3, whatsapp),
                        emergency_contact = coalesce($4, emergency_contact), version = version + 1, updated_at = now() WHERE user_id = $1`,
        [ctx.userId, enc.mobile, enc.whatsapp, enc.emergencyContact]);
    }
    await this.audit.record(db, ctx.tenantId, { action: 'me.profile_update', targetType: 'user', targetId: ctx.userId, details: { changed: Object.keys(input).sort() } });
    return this.myProfile(db);
  }

  /* ================================================================================ internals */

  async row(db: PoolClient, userId: string, lock = false): Promise<Worker_Row> {
    const { rows } = await db.query<Worker_Row>(`${WORKER_SELECT} WHERE wp.user_id = $1${lock ? ' FOR UPDATE OF wp' : ''}`, [userId]);
    // another station's id, an owner, or nobody: always the same 404 (no IDOR oracle)
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Worker not found');
    return rows[0];
  }

  private summary(r: Worker_Row) {
    return {
      id: r.user_id, username: r.username, employeeCode: r.employee_code, fullNameEn: r.full_name_en, fullNameAr: r.full_name_ar,
      jobTitle: r.job_title, status: r.status, roles: r.roles, primaryBranch: r.primary_branch_id ? { id: r.primary_branch_id, name: r.primary_branch_name } : null,
      faceEnrolled: r.face_enrolled, lastLoginAt: r.last_login_at, photoUri: r.photo_uri,
    };
  }

  private summaryField(r: Worker_Row, key: 'jobTitle' | 'employmentType' | 'assignedHoursPerDay' | 'skills') {
    return { jobTitle: r.job_title, employmentType: r.employment_type, assignedHoursPerDay: Number(r.assigned_hours_per_day), skills: r.skills }[key];
  }

  private async detail(db: PoolClient, ctx: Tenant_Context, r: Worker_Row) {
    const open = async (blob: Buffer | null, field: string) => blob && blob.length
      ? this.crypto.decrypt(db, ctx.tenantId, blob, `worker.${field}:${r.user_id}`) : null;
    const branches = await db.query<{ id: string; name: string; is_primary: boolean }>(
      `SELECT b.id, b.name, wb.is_primary FROM app.worker_branches wb JOIN app.branches b ON b.tenant_id = wb.tenant_id AND b.id = wb.branch_id
        WHERE wb.user_id = $1 ORDER BY wb.is_primary DESC, b.name`, [r.user_id]);
    const schedule = await db.query<{ weekday: number; start: string; end: string; valid_from: string }>(
      `SELECT weekday, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end", to_char(valid_from, 'YYYY-MM-DD') AS valid_from
         FROM app.worker_schedules WHERE user_id = $1 AND (valid_to IS NULL OR valid_to >= current_date) ORDER BY valid_from DESC, weekday, start_time`, [r.user_id]);
    const emergency = await open(r.emergency_contact, 'emergency_contact');
    const base = {
      ...this.summary(r),
      version: r.version, mustChangePassword: r.must_change_password, locale: r.locale, email: r.email,
      phone: await open(r.mobile, 'mobile'), whatsapp: await open(r.whatsapp, 'whatsapp'), emergencyContact: emergency ? JSON.parse(emergency) : null,
      birthDate: r.birth_date, gender: r.gender, nationality: r.nationality, skills: r.skills, employmentType: r.employment_type,
      hireDate: r.hire_date, endDate: r.end_date, deactivationReason: r.deactivation_reason,
      assignedHoursPerDay: Number(r.assigned_hours_per_day),
      branches: branches.rows.map((b) => ({ id: b.id, name: b.name, isPrimary: b.is_primary })),
      schedule: schedule.rows.map((s) => ({ weekday: s.weekday, start: s.start, end: s.end, validFrom: s.valid_from })),
    };
    if (!ctx.roles.some((role) => CONFIDENTIAL_ROLES.includes(role))) return base;
    // a SEPARATE object, only for owner / accountant (never one DTO with nulls that leak which fields exist)
    return {
      ...base,
      confidential: {
        nationalId: await open(r.national_id, 'national_id'),
        payBase: r.pay_base === null ? null : Number(r.pay_base), payHourly: r.pay_hourly === null ? null : Number(r.pay_hourly),
        commissionPct: r.commission_pct === null ? null : Number(r.commission_pct),
      },
    };
  }

  private assertConfidentialAllowed(ctx: Tenant_Context, input: Partial<Worker_Input>) {
    const sent = ['nationalId', 'payBase', 'payHourly', 'commissionPct'].filter((k) => input[k as keyof Worker_Input] !== undefined);
    if (sent.length && !ctx.roles.some((r) => CONFIDENTIAL_ROLES.includes(r))) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'FIELD_NOT_ALLOWED', 'Only the owner or the accountant can set national ID and pay', sent);
    }
  }

  private async encryptFields(db: PoolClient, tenantId: string, userId: string, input: Partial<Worker_Input>) {
    const seal = (value: string | undefined, field: string) =>
      value === undefined ? Promise.resolve(null) : this.crypto.encrypt(db, tenantId, value, `worker.${field}:${userId}`);
    return {
      nationalId: await seal(input.nationalId, 'national_id'),
      mobile: await seal(input.phone ? normalPhone(input.phone) : undefined, 'mobile'),
      whatsapp: await seal(input.whatsapp ? normalPhone(input.whatsapp) : undefined, 'whatsapp'),
      emergencyContact: await seal(input.emergencyContact ? JSON.stringify(input.emergencyContact) : undefined, 'emergency_contact'),
    };
  }

  /** The caller may only give a role whose permissions they hold themselves (no escalation), never "owner". */
  private async grantableRoleId(db: PoolClient, ctx: Tenant_Context, role?: string, roleId?: string): Promise<string> {
    const { rows } = await db.query<{ id: string; name: string; is_system: boolean; permissions: string[] }>(
      `SELECT r.id, r.name, r.is_system, ARRAY(SELECT permission_code FROM app.role_permissions rp WHERE rp.role_id = r.id) AS permissions
         FROM app.roles r WHERE ($1::uuid IS NOT NULL AND r.id = $1) OR ($1::uuid IS NULL AND r.is_system AND r.name = $2)`,
      [roleId ?? null, role ?? 'worker']);
    const target = rows[0];
    if (!target) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'ROLE_UNKNOWN', 'This role does not exist');
    if (target.is_system && target.name === 'owner') throw new Api_Error(HttpStatus.FORBIDDEN, 'OWNER_ONLY', 'Owners are added from the roles screen');
    const held = new Set(ctx.permissions);
    if (target.permissions.some((p) => !held.has(p))) {
      throw new Api_Error(HttpStatus.FORBIDDEN, 'CANNOT_GRANT', 'You can only give a role whose permissions you have yourself');
    }
    return target.id;
  }

  private async assertBranches(db: PoolClient, branchIds: string[], primaryId: string) {
    const ids = [...new Set(branchIds)];
    if (!ids.includes(primaryId)) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PRIMARY_BRANCH_MISSING', 'The main branch must be one of the branches');
    const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.branches WHERE id = ANY($1::uuid[]) AND is_active`, [ids]);
    if (rows[0].n !== ids.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'BRANCH_UNKNOWN', 'One of the branches does not exist or is inactive');
  }

  private async writeBranches(db: PoolClient, tenantId: string, userId: string, branchIds: string[], primaryId: string) {
    await db.query(
      `INSERT INTO app.worker_branches (tenant_id, user_id, branch_id, is_primary) SELECT $1, $2, b, b = $4 FROM unnest($3::uuid[]) AS b`,
      [tenantId, userId, [...new Set(branchIds)], primaryId]);
  }

  private async writeSchedule(db: PoolClient, tenantId: string, userId: string, entries: Schedule_Entry[], immediate: boolean) {
    // no overlapping shifts on the same weekday
    const byDay = new Map<number, Schedule_Entry[]>();
    for (const e of entries) {
      if (e.end <= e.start) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SHIFT_INVALID', 'A shift must end after it starts', [e]);
      const day = byDay.get(e.weekday) ?? [];
      if (day.some((d) => e.start < d.end && d.start < e.end)) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'SHIFT_OVERLAP', 'Two shifts overlap on the same day', [e]);
      day.push(e);
      byDay.set(e.weekday, day);
    }
    const from = immediate ? 'current_date' : 'current_date + 1';
    await db.query(`DELETE FROM app.worker_schedules WHERE user_id = $1 AND valid_from >= ${from}`, [userId]);
    await db.query(`UPDATE app.worker_schedules SET valid_to = ${from} - 1 WHERE user_id = $1 AND (valid_to IS NULL OR valid_to >= ${from})`, [userId]);
    if (!entries.length) return;
    await db.query(
      `INSERT INTO app.worker_schedules (tenant_id, user_id, weekday, start_time, end_time, valid_from)
       SELECT $1, $2, e.weekday, e.start::time, e.finish::time, ${from}
         FROM jsonb_to_recordset($3::jsonb) AS e(weekday smallint, start text, finish text)`,
      [tenantId, userId, JSON.stringify(entries.map((e) => ({ weekday: e.weekday, start: e.start, finish: e.end })))]);
  }

  private async nextEmployeeCode(db: PoolClient, tenantId: string): Promise<string> {
    // the seat lock (Plan_Limits.assert) is already held, so codes cannot collide
    const { rows: [r] } = await db.query<{ n: number }>(
      `SELECT coalesce(max(substring(employee_code FROM '^E-(\\d+)$')::int), 0) + 1 AS n FROM app.worker_profiles WHERE tenant_id = $1`, [tenantId]);
    return `E-${String(r.n).padStart(4, '0')}`;
  }

  /** Open order items assigned to this worker. Orders arrive in phase 4; until then there are none. */
  private async openOrderItems(db: PoolClient, userId: string): Promise<string[]> {
    const exists = await db.query(`SELECT to_regclass('app.order_item_assignees') IS NOT NULL AS ok`);
    if (!exists.rows[0].ok) return [];
    const { rows } = await db.query<{ item_id: string }>(
      `SELECT a.item_id FROM app.order_item_assignees a JOIN app.order_items i ON i.tenant_id = a.tenant_id AND i.id = a.item_id
        WHERE a.user_id = $1 AND i.status IN ('pending','in_progress')`, [userId]);
    return rows.map((r) => r.item_id);
  }
}
