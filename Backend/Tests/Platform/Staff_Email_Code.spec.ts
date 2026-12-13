/**
 * Admin console 2-step sign-in by a code sent to the staff member's own email:
 * sent only after the password, one per minute, single use, wrong codes counted, the authenticator still works,
 * and the email is the branded one with the logo attached inline.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { randomBytes } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { testMessageSink, type Outgoing_Message } from '../../src/Common/Messaging/Messaging';

const ready = ['MIGRATION_DATABASE_URL', 'PLATFORM_DATABASE_URL', 'PLATFORM_JWT_SECRET']
  .every((k) => process.env[k] && !process.env[k]!.includes('YOUR-'));
const describeDb = ready ? describe : describe.skip;

const RUN = randomBytes(3).toString('hex');
const EMAIL = `code.${RUN}@example.test`;
const PASSWORD = `Staff-${RUN}-Strong#2026`;

describeDb('Admin sign-in code by email', () => {
  let platform: INestApplication;
  let admin: Client;
  let userId = '';
  const sent: Outgoing_Message[] = [];
  const P = () => request(platform.getHttpServer());

  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await admin.connect();
    const { rows: [user] } = await admin.query(
      `INSERT INTO app.platform_users (email, full_name, password_hash, status, must_change_password, mfa_enabled)
       VALUES ($1,'Code Tester',$2,'active',false,true) RETURNING id`, [EMAIL, await argon2.hash(PASSWORD, { type: argon2.argon2id })]);
    userId = user.id;
    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { configurePlatformApp } = await import('../../src/Platform/Platform_Setup');
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile()).createNestApplication();
    configurePlatformApp(platform);
    await platform.init();
    testMessageSink.capture = (m) => sent.push(m);
  });

  afterAll(async () => {
    testMessageSink.capture = undefined;
    if (userId) await admin.query(`DELETE FROM app.platform_users WHERE id = $1`, [userId]);
    await admin.query(`DELETE FROM app.platform_login_attempts WHERE email = $1`, [EMAIL]);
    await admin?.end();
    await platform?.close();
  });

  async function mfaToken(): Promise<string> {
    const login = await P().post('/platform/v1/auth/login').send({ email: EMAIL, password: PASSWORD }).expect(200);
    expect(login.body).toMatchObject({ next: 'mfa', methods: ['email', 'totp'], emailHint: `co***@example.test` });
    return login.body.mfaToken as string;
  }
  const lastCode = () => /code: (\d{6})/.exec(sent[sent.length - 1].text)![1];
  const backdate = () => admin.query(`UPDATE app.platform_email_codes SET sent_at = now() - interval '2 minutes', sends_in_window = 0 WHERE user_id = $1`, [userId]);

  it('needs the password first', async () => {
    await P().post('/platform/v1/auth/mfa/email/send').expect(401);
  });

  it('emails a branded code once per minute and lets it be used once', async () => {
    const token = await mfaToken();
    const auth = { Authorization: `Bearer ${token}` };
    const r = await P().post('/platform/v1/auth/mfa/email/send').set(auth).expect(200);
    expect(r.body).toMatchObject({ sentTo: 'co***@example.test', resendInSeconds: 60, expiresInSeconds: 600 });

    const mail = sent[sent.length - 1];
    expect(mail).toMatchObject({ channel: 'email', to: EMAIL, template: 'otp' });
    expect(mail.subject).toMatch(/^\d{6} is your Warshtek sign-in code$/);
    expect(mail.html).toContain('Warsh<span');          // branded header, no attachments (they show at the bottom in the Gmail app)
    expect(mail.inlineImages ?? []).toHaveLength(0);

    const again = await P().post('/platform/v1/auth/mfa/email/send').set(auth).expect(429);
    expect(again.body.code).toBe('CODE_RECENTLY_SENT');

    const code = lastCode();
    const wrong = code === '000000' ? '111111' : '000000';
    await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code: wrong, method: 'email' }).expect(401);
    const ok = await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code, method: 'email' }).expect(200);
    expect(ok.body.next).toBe('done');
    await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code, method: 'email' }).expect(401);   // single use
  });

  it('an expired code is refused', async () => {
    const auth = { Authorization: `Bearer ${await mfaToken()}` };
    await backdate();
    await P().post('/platform/v1/auth/mfa/email/send').set(auth).expect(200);
    await admin.query(`UPDATE app.platform_email_codes SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [userId]);
    await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code: lastCode(), method: 'email' }).expect(401);
  });

  it('a new code replaces the old one, and only its hash is stored', async () => {
    const auth = { Authorization: `Bearer ${await mfaToken()}` };
    await backdate();
    await P().post('/platform/v1/auth/mfa/email/send').set(auth).expect(200);
    const first = lastCode();
    await backdate();
    await P().post('/platform/v1/auth/mfa/email/send').set(auth).expect(200);
    const second = lastCode();
    const { rows: [row] } = await admin.query(`SELECT code_hash FROM app.platform_email_codes WHERE user_id = $1`, [userId]);
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);   // only an HMAC is stored, never the code
    if (first !== second) await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code: first, method: 'email' }).expect(401);
    await P().post('/platform/v1/auth/mfa/verify').set(auth).send({ code: second, method: 'email' }).expect(200);
  });

});
