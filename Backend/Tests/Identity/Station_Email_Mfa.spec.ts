/**
 * Station accounts: 2-step verification by a code sent to the account's email (instead of an authenticator app).
 * Set-up by email, sign-in by email, one code a minute, single use, wrong codes refused, recovery codes still work.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { Client } from 'pg';
import request from 'supertest';
import { testMessageSink, type Outgoing_Message } from '../../src/Common/Messaging/Messaging';

const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;

const RUN = Date.now().toString(36);
const USERNAME = `eml.${RUN}`;
const EMAIL = `owner.${RUN}@example.test`;
const PASSWORD = `Owner-${RUN}-Strong#26`;
const STATION = 'ALNOUR';

describeDb('Station 2-step verification by email', () => {
  let app: INestApplication;
  let admin: Client;
  let userId = '';
  let deviceId = '';
  let recovery: string[] = [];
  const sent: Outgoing_Message[] = [];
  const S = () => request(app.getHttpServer());
  const lastCode = () => /^(\d{6}) /.exec(sent[sent.length - 1].subject ?? '')![1];
  const backdate = () => admin.query(`UPDATE app.user_email_codes SET sent_at = now() - interval '2 minutes', sends_in_window = 0 WHERE user_id = $1`, [userId]);
  const login = () => S().post('/v1/auth/login').send({ stationCode: STATION, deviceId, username: USERNAME, password: PASSWORD });

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();

    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    const { rows: [t] } = await admin.query<{ id: string }>(`SELECT id FROM app.tenants WHERE station_code = $1`, [STATION]);
    const { rows: [u] } = await admin.query<{ id: string }>(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status, must_change_password, locale, email)
       VALUES ($1,$2,'Email Owner',$3,'active',false,'en',$4) RETURNING id`, [t.id, USERNAME, await argon2.hash(PASSWORD, { type: argon2.argon2id }), EMAIL]);
    userId = u.id;
    await admin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) SELECT $1, $2, id FROM app.roles WHERE tenant_id = $1 AND name = 'owner'`, [t.id, userId]);
    deviceId = (await S().post('/v1/devices/bind').send({ stationCode: STATION, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    testMessageSink.capture = (m) => sent.push(m);
  }, 60_000);

  afterAll(async () => {
    testMessageSink.capture = undefined;
    if (admin) {
      await (await import('../Helpers/Test_Station')).releaseSeedTestDevices(admin).catch(() => undefined);
      await admin.query(`DELETE FROM app.refresh_tokens WHERE user_id = $1`, [userId]);
      await admin.query(`UPDATE app.devices SET user_id = NULL, revoked_at = now() WHERE user_id = $1`, [userId]);
      await admin.query(`DELETE FROM app.users WHERE id = $1`, [userId]);
      await admin.end();
    }
    await app?.close();
  });

  it('set-up offers email: the code goes to the account email and turns 2-step on', async () => {
    const first = await login().expect(200);
    expect(first.body.setup).toMatchObject({ mfa: true, emailHint: 'ow***@example.test' });
    const auth = { Authorization: `Bearer ${first.body.accessToken}` };

    const start = await S().post('/v1/auth/mfa/email/start').set(auth).expect(200);
    expect(start.body).toMatchObject({ sent: true, sentTo: 'ow***@example.test', resendInSeconds: 60 });
    expect(sent[sent.length - 1]).toMatchObject({ channel: 'email', to: EMAIL, template: 'otp' });
    expect((await S().post('/v1/auth/mfa/email/start').set(auth).expect(429)).body.code).toBe('CODE_RECENTLY_SENT');

    const code = lastCode();
    await S().post('/v1/auth/mfa/email/enable').set(auth).send({ code: code === '000000' ? '111111' : '000000' }).expect(401);
    const on = await S().post('/v1/auth/mfa/email/enable').set(auth).send({ code }).expect(200);
    expect(on.body.recoveryCodes).toHaveLength(8);
    expect(on.body.refreshToken).toBeTruthy();
    recovery = on.body.recoveryCodes;
    const { rows: [u] } = await admin.query(`SELECT mfa_type FROM app.users WHERE id = $1`, [userId]);
    expect(u.mfa_type).toBe('email');
  });

  it('sign-in sends a code by email; it works once', async () => {
    await backdate();
    const r = await login().expect(200);
    expect(r.body).toMatchObject({ mfaRequired: true, mfaMethod: 'email', code: { sent: true, sentTo: 'ow***@example.test' } });
    const code = lastCode();
    await S().post('/v1/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, code }).expect(200);
    await S().post('/v1/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, code }).expect(401);   // single use
  });

  it('typing the password again within a minute keeps the code already sent', async () => {
    await backdate();
    const a = await login().expect(200);
    const b = await login().expect(200);
    expect(b.body.code).toMatchObject({ sent: false });
    expect(b.body.code.resendInSeconds).toBeGreaterThan(0);
    await S().post('/v1/auth/mfa/verify').send({ mfaToken: b.body.mfaToken, code: lastCode() }).expect(200);
    expect(a.body.code.sent).toBe(true);
  });

  it('"send again" replaces the code; the old one stops working', async () => {
    await backdate();
    const r = await login().expect(200);
    const old = lastCode();
    await S().post('/v1/auth/mfa/email/resend').send({ mfaToken: r.body.mfaToken }).expect(429);
    await backdate();
    await S().post('/v1/auth/mfa/email/resend').send({ mfaToken: r.body.mfaToken }).expect(200);
    const fresh = lastCode();
    if (old !== fresh) await S().post('/v1/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, code: old }).expect(401);
    await S().post('/v1/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, code: fresh }).expect(200);
  });

  it('a recovery code still works for an email account', async () => {
    await backdate();
    const r = await login().expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: r.body.mfaToken, code: recovery[0] }).expect(200);
    expect(ok.body.recoveryCodeUsed).toBe(true);
  });

  it('only a hash of the code is stored', async () => {
    const { rows } = await admin.query(`SELECT code_hash FROM app.user_email_codes WHERE user_id = $1`, [userId]);
    for (const row of rows) expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
