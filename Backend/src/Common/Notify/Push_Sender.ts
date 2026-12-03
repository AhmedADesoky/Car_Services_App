import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createPrivateKey, createSign, sign as signRaw } from 'crypto';
import { readFileSync } from 'fs';
import { connect } from 'http2';
import { Db_Client } from '../Database/Db_Client';
import { Outbox_Relay } from '../Outbox/Outbox';

export interface Push_Payload { tenantId: string; userIds: string[]; kind: string; titleEn: string; titleAr: string; data: Record<string, string>; outboxId?: string }
export interface Push_Message { platform: 'android' | 'ios'; token: string; title: string; kind: string; data: Record<string, string> }

/** Tests only: receives every push instead of FCM / APNs. */
export const testPushSink: { capture?: (m: Push_Message) => void } = {};

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/**
 * Push delivery (S5): FCM HTTP v1 for Android, APNs (token auth, HTTP/2) for iPhone. Runs from the outbox, after the
 * business transaction committed. The push carries a short title and ids only - the app opens the notification list
 * for details. A token the provider reports as dead is deleted. Not configured -> pushes are skipped (in-app list only).
 *   FCM:  FCM_PROJECT_ID, FCM_SERVICE_ACCOUNT_FILE (service-account JSON)
 *   APNs: APNS_KEY_FILE (.p8), APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID, APNS_PRODUCTION=true|false
 */
@Injectable()
export class Push_Sender implements OnModuleInit {
  private readonly logger = new Logger('Push');
  private fcmToken?: { value: string; until: number };
  private apnsJwt?: { value: string; until: number };

  constructor(private readonly db: Db_Client, private readonly relay: Outbox_Relay) {}

  onModuleInit(): void {
    this.relay.register('push.send', (p: Push_Payload) => this.deliver(p));
  }

  async deliver(p: Push_Payload): Promise<void> {
    const tokens = await this.db.withTenant(p.tenantId, async (db) => (await db.query<{ device_id: string; platform: 'android' | 'ios'; token: string; locale: string }>(
      `SELECT t.device_id, t.platform, t.token, u.locale FROM app.push_tokens t JOIN app.users u ON u.tenant_id = t.tenant_id AND u.id = t.user_id
        WHERE t.user_id = ANY($1::uuid[]) AND u.status = 'active'`, [p.userIds])).rows);
    const dead: string[] = [];
    for (const t of tokens) {
      const m: Push_Message = { platform: t.platform, token: t.token, title: t.locale === 'ar' ? p.titleAr : p.titleEn, kind: p.kind, data: p.data };
      const ok = await this.send(m).catch((e: Error) => { this.logger.warn(`push ${t.platform} failed: ${e.message}`); return true; });
      if (!ok) dead.push(t.device_id);
    }
    if (dead.length) await this.db.withTenant(p.tenantId, (db) => db.query(`DELETE FROM app.push_tokens WHERE device_id = ANY($1::uuid[])`, [dead]));
  }

  /** false = the token is dead (uninstalled app / expired). */
  async send(m: Push_Message): Promise<boolean> {
    if (testPushSink.capture && process.env.NODE_ENV !== 'production') { testPushSink.capture(m); return true; }
    if (m.platform === 'android') return process.env.FCM_PROJECT_ID ? this.fcm(m) : true;
    return process.env.APNS_KEY_FILE ? this.apns(m) : true;
  }

  /* ---------------------------------------------------------------------------------------------- FCM */

  private async fcm(m: Push_Message): Promise<boolean> {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${process.env.FCM_PROJECT_ID}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.fcmAccess()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: m.token, notification: { title: m.title }, data: { kind: m.kind, ...m.data },
        android: { priority: 'HIGH' } } }),
    });
    if (res.ok) return true;
    const text = await res.text();
    if (res.status === 404 || text.includes('UNREGISTERED')) return false;
    throw new Error(`FCM ${res.status}`);
  }

  private async fcmAccess(): Promise<string> {
    if (this.fcmToken && this.fcmToken.until > Date.now()) return this.fcmToken.value;
    const sa = JSON.parse(readFileSync(process.env.FCM_SERVICE_ACCOUNT_FILE!, 'utf8')) as { client_email: string; private_key: string };
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key).toString('base64url');
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
    });
    if (!res.ok) throw new Error(`FCM auth ${res.status}`);
    const j = await res.json() as { access_token: string; expires_in: number };
    this.fcmToken = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
    return j.access_token;
  }

  /* --------------------------------------------------------------------------------------------- APNs */

  private apnsAuth(): string {
    if (this.apnsJwt && this.apnsJwt.until > Date.now()) return this.apnsJwt.value;
    const key = createPrivateKey(readFileSync(process.env.APNS_KEY_FILE!, 'utf8'));
    const head = b64url(JSON.stringify({ alg: 'ES256', kid: process.env.APNS_KEY_ID }));
    const body = b64url(JSON.stringify({ iss: process.env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) }));
    const sig = signRaw('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    this.apnsJwt = { value: `${head}.${body}.${sig}`, until: Date.now() + 40 * 60_000 };   // Apple: refresh within 20-60 min
    return this.apnsJwt.value;
  }

  private apns(m: Push_Message): Promise<boolean> {
    const host = process.env.APNS_PRODUCTION === 'true' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
    return new Promise((resolve, reject) => {
      const session = connect(host);
      session.on('error', reject);
      const req = session.request({
        ':method': 'POST', ':path': `/3/device/${m.token}`, authorization: `bearer ${this.apnsAuth()}`,
        'apns-topic': process.env.APNS_BUNDLE_ID ?? '', 'apns-push-type': 'alert', 'content-type': 'application/json',
      });
      let status = 0;
      req.on('response', (h) => { status = Number(h[':status']); });
      req.on('data', () => undefined);
      req.on('end', () => {
        session.close();
        if (status === 200) resolve(true);
        else if (status === 410 || status === 400) resolve(false);
        else reject(new Error(`APNs ${status}`));
      });
      req.on('error', (e) => { session.close(); reject(e); });
      req.end(JSON.stringify({ aps: { alert: { title: m.title }, sound: 'default' }, kind: m.kind, ...m.data }));
    });
  }
}
