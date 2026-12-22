import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PoolClient } from 'pg';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { accountLinkEmail, accountLinkSms } from '../../Common/Messaging/Account_Emails';
import { Outbox } from '../../Common/Outbox/Outbox';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { openPhone } from '../../Common/Security/Phone_Crypto';

export type Invite_Channel = 'sms' | 'email';
export type Invite_Purpose = 'activate' | 'reset';

/**
 * One-time account links for every station account (workers, cashiers, managers, accountants, owners):
 *  - 'activate': a new account (status 'invited', unusable password) - the person opens the link and chooses a password.
 *  - 'reset'   : a manager asked for a new password - the person chooses it the same way; nobody else ever sees it.
 * The link goes by SMS or by email (the sender chooses). Only a SHA-256 of the token is stored; a new link revokes the
 * older open ones of that person; links work once and expire (ACCOUNT_LINK_TTL_HOURS, default 48 h). Delivery is
 * through the transactional outbox, so a rolled-back change never sends anything.
 * The public activation page (website /activate) uses the same table as the owner invitation the company sends.
 */
@Injectable()
export class Account_Invitations {
  constructor(
    @Inject(APP_CONFIG) private readonly config: App_Config,
    private readonly crypto: Crypto_Service,
    private readonly outbox: Outbox,
  ) {}

  async send(db: PoolClient, tenantId: string, input: { userId: string; purpose: Invite_Purpose; channel: Invite_Channel; createdBy: string }) {
    const { rows: [u] } = await db.query<{ username: string; display_name: string; locale: string; email: string | null; phone_e164: Buffer | null;
      station_name: string; station_code: string }>(
      `SELECT u.username::text AS username, u.display_name, u.locale, u.email::text AS email, u.phone_e164,
              t.display_name AS station_name, t.station_code::text AS station_code
         FROM app.users u JOIN app.tenants t ON t.id = u.tenant_id WHERE u.id = $1`, [input.userId]);
    if (!u) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Account not found');
    if (input.channel === 'email' && !u.email) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'EMAIL_MISSING', 'This person has no email address. Add one or send the link by SMS.');
    }
    if (input.channel === 'sms' && !u.phone_e164) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PHONE_MISSING', 'This person has no mobile number. Add one or send the link by email.');
    }

    await db.query(`UPDATE app.owner_invitations SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [input.userId]);
    // same format as the owner invitation: base64url(station id) + '.' + 32 random bytes (the page finds the station from it)
    const token = `${Buffer.from(tenantId).toString('base64url')}.${randomBytes(32).toString('base64url')}`;
    const hours = this.config.ACCOUNT_LINK_TTL_HOURS;
    const { rows: [inv] } = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO app.owner_invitations (tenant_id, user_id, token_hash, expires_at, purpose, channel, created_by_user)
       VALUES ($1,$2,$3, now() + make_interval(hours => $4), $5, $6, $7) RETURNING id, expires_at`,
      [tenantId, input.userId, createHash('sha256').update(token).digest('hex'), hours, input.purpose, input.channel, input.createdBy]);
    const link = `${this.config.PUBLIC_SITE_URL.replace(/\/$/, '')}/${u.locale === 'en' ? 'en' : 'ar'}/activate?token=${token}`;
    const locale = (u.locale === 'en' ? 'en' : 'ar') as 'ar' | 'en';
    const template = input.purpose === 'activate' ? 'account_invitation' : 'password_link';

    if (input.channel === 'email') {
      const mail = accountLinkEmail({ locale, name: u.display_name, stationName: u.station_name, stationCode: u.station_code, username: u.username,
        link, expiresAt: inv.expires_at, purpose: input.purpose });
      await this.outbox.enqueue(db, tenantId, 'message.send', { channel: 'email', to: u.email, template, locale,
        subject: mail.subject, text: mail.text, html: mail.html }, `account_link:${inv.id}`);
    } else {
      const phone = await openPhone(this.crypto, db, tenantId, input.userId, u.phone_e164!);
      await this.outbox.enqueue(db, tenantId, 'message.send', { channel: 'sms', to: phone, template, locale,
        text: accountLinkSms({ locale, stationName: u.station_name, stationCode: u.station_code, username: u.username, link, purpose: input.purpose, hours }),
      }, `account_link:${inv.id}`);
    }
    return {
      sentBy: input.channel, expiresAt: inv.expires_at, purpose: input.purpose,
      // development / tests only, so the flow can be finished without a real SMS or email; never in production
      devLink: this.config.NODE_ENV === 'production' ? undefined : link,
    };
  }

  /** The newest link of a person (for the worker screen: sent, used, expired). Never the token. */
  async latest(db: PoolClient, userId: string) {
    const { rows: [r] } = await db.query<{ purpose: string; channel: string | null; created_at: Date; expires_at: Date; used_at: Date | null; revoked_at: Date | null }>(
      `SELECT purpose, channel, created_at, expires_at, used_at, revoked_at FROM app.owner_invitations WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [userId]);
    if (!r) return null;
    const state = r.used_at ? 'used' : r.revoked_at ? 'replaced' : r.expires_at.getTime() < Date.now() ? 'expired' : 'pending';
    return { purpose: r.purpose, sentBy: r.channel, sentAt: r.created_at, expiresAt: r.expires_at, state };
  }
}
