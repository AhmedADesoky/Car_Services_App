/**
 * Platform_Onboarding.spec.ts - the real onboarding chain, end to end, against the dev database:
 *   Super Admin (password change + 2FA) -> public station request -> create station -> owner activation link
 *   -> owner signs in on the station API. Plus company RBAC and token separation.
 * Skipped when Backend/.env is not configured. Cleans up everything it creates.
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
import { totpCode, currentStep } from '../../src/Common/Security/Totp';

const ready = ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'PLATFORM_DATABASE_URL', 'PLATFORM_JWT_SECRET']
  .every((k) => process.env[k] && !process.env[k]!.includes('YOUR-'));
const describeDb = ready ? describe : describe.skip;

const RUN = randomBytes(3).toString('hex').toUpperCase();
const SA_EMAIL = `sa.${RUN.toLowerCase()}@example.test`;
const SA_TEMP = `Temp-${RUN}-Pass!9x`;
const SA_NEW = `Admin-${RUN}-Strong#2026`;
const STATION_CODE = `T${RUN}`;
const OWNER_PASSWORD = `Owner-${RUN}-Secure#1`;

describeDb('Platform onboarding chain', () => {
  let platform: INestApplication;
  let station: INestApplication;
  let admin: Client;
  let saToken = '';
  let stationId = '';
  let requestId = '';
  let ownerToken = '';
  const staffIds: string[] = [];

  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL, ssl: { rejectUnauthorized: false } });
    await admin.connect();
    // Bootstrap a Super Admin exactly like Create_Super_Admin.ts does
    const { rows: [role] } = await admin.query(`SELECT id FROM app.platform_roles WHERE name = 'Super Admin'`);
    const { rows: [user] } = await admin.query(
      `INSERT INTO app.platform_users (email, full_name, password_hash, status, must_change_password) VALUES ($1,'Test SA',$2,'invited',true) RETURNING id`,
      [SA_EMAIL, await argon2.hash(SA_TEMP, { type: argon2.argon2id })]);
    staffIds.push(user.id);
    await admin.query(`INSERT INTO app.platform_user_roles (user_id, role_id) VALUES ($1,$2)`, [user.id, role.id]);

    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { configurePlatformApp } = await import('../../src/Platform/Platform_Setup');
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile()).createNestApplication();
    configurePlatformApp(platform);
    await platform.init();

    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    station = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(station);
    station.useGlobalFilters(new Problem_Json_Filter());
    await station.init();
  });

  afterAll(async () => {
    // Best-effort cleanup of everything this run created
    await (await import('../Helpers/Test_Station')).releaseSeedTestDevices(admin).catch(() => undefined);
    if (stationId) {
      await admin.query('BEGIN');
      await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [stationId]);
      await admin.query(`SELECT app.erase_station_security_rows($1)`, [stationId]);   // audit chain, station key, outbox
      for (const t of ['refresh_tokens', 'login_attempts', 'devices', 'owner_invitations', 'user_roles', 'role_permissions', 'roles', 'users']) {
        await admin.query(`DELETE FROM app.${t} WHERE tenant_id = $1`, [stationId]);
      }
      await admin.query(`UPDATE app.station_requests SET tenant_id = NULL WHERE tenant_id = $1`, [stationId]);
      await admin.query(`DELETE FROM app.tenants WHERE id = $1`, [stationId]);
      await admin.query('COMMIT');
    }
    if (requestId) await admin.query(`DELETE FROM app.station_requests WHERE id = $1`, [requestId]);
    for (const id of staffIds) await admin.query(`DELETE FROM app.platform_users WHERE id = $1`, [id]);
    await admin.query(`DELETE FROM app.platform_login_attempts WHERE email LIKE $1`, [`%.${RUN.toLowerCase()}@example.test`]);
    await admin?.end();
    await platform?.close();
    await station?.close();
  });

  const P = () => request(platform.getHttpServer());
  const S = () => request(station.getHttpServer());

  async function finishSetup(email: string, temp: string, newPassword: string): Promise<string> {
    const login = await P().post('/platform/v1/auth/login').send({ email, password: temp }).expect(200);
    expect(login.body.next).toBe('setup');
    // setup token must NOT open normal routes
    await P().get('/platform/v1/dashboard').set('Authorization', `Bearer ${login.body.setupToken}`).expect(403);
    const changed = await P().post('/platform/v1/auth/password/change').set('Authorization', `Bearer ${login.body.setupToken}`)
      .send({ currentPassword: temp, newPassword }).expect(200);
    const setup = await P().post('/platform/v1/auth/mfa/setup').set('Authorization', `Bearer ${changed.body.setupToken}`).expect(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const enabled = await P().post('/platform/v1/auth/mfa/enable').set('Authorization', `Bearer ${changed.body.setupToken}`)
      .send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200);
    expect(enabled.body.next).toBe('done');
    return enabled.body.accessToken as string;
  }

  it('Super Admin must change password and enable 2FA before getting a session', async () => {
    await P().post('/platform/v1/auth/login').send({ email: SA_EMAIL, password: 'wrong-password' }).expect(401);
    saToken = await finishSetup(SA_EMAIL, SA_TEMP, SA_NEW);
    const me = await P().get('/platform/v1/auth/me').set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['stations.create', 'roles.manage', 'audit.view']));
  });

  it('a station token can never be used on the Admin API', async () => {
    const bind = await S().post('/v1/devices/bind').send({ stationCode: 'ALNOUR', platform: 'android' }).expect(200);
    const login = await S().post('/v1/auth/login')
      .send({ stationCode: 'ALNOUR', deviceId: bind.body.deviceId, username: 'owner', password: process.env.SEED_USER_PASSWORD }).expect(200);
    await P().get('/platform/v1/dashboard').set('Authorization', `Bearer ${login.body.accessToken}`).expect(401);
    // ...and an admin token is useless on the station API
    await S().get('/v1/auth/me').set('Authorization', `Bearer ${saToken}`).expect(401);
  });

  it('public request -> Super Admin creates the station -> owner activates -> owner signs in', async () => {
    const base = { planCode: 'pro', businessName: `Test Garage ${RUN}`, contactName: 'Mona Test', contactPhone: '+20 100 000 0000',
      branchesCount: 2, workersCount: 12, locale: 'en' };
    // the email is required now (the activation link goes there) and features must exist in the catalogue
    await S().post('/v1/public/station-requests').send(base).expect(400);
    await S().post('/v1/public/station-requests').send({ ...base, contactEmail: `mona.${RUN.toLowerCase()}@example.test`, features: ['teleport'] }).expect(422);
    await S().post('/v1/public/station-requests')
      .send({ ...base, contactEmail: `mona.${RUN.toLowerCase()}@example.test`, features: ['plate_scan', 'whatsapp_receipts'] }).expect(202);
    const list = await P().get('/platform/v1/station-requests?status=new').set('Authorization', `Bearer ${saToken}`).expect(200);
    requestId = list.body.find((r: { business_name: string }) => r.business_name === `Test Garage ${RUN}`).id;
    const req = await P().get(`/platform/v1/station-requests/${requestId}`).set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(req.body.features).toEqual(['plate_scan', 'whatsapp_receipts']);

    const sent: Outgoing_Message[] = [];
    testMessageSink.capture = (m) => sent.push(m);
    const created = await P().post('/platform/v1/stations').set('Authorization', `Bearer ${saToken}`).send({
      stationCode: STATION_CODE, legalName: `Test Garage ${RUN} LLC`, displayName: `Test Garage ${RUN}`, planCode: 'pro', defaultLocale: 'en',
      features: ['plate_scan', 'whatsapp_receipts'],
      contact: { name: 'Mona Test', phone: '+20 100 000 0000', email: `mona.${RUN.toLowerCase()}@example.test` },
      owner: { fullName: 'Mona Test', username: 'mona', phone: '+20 100 000 0000' },
      requestId,
    }).expect(201);
    testMessageSink.capture = undefined;
    stationId = created.body.stationId;
    expect(created.body.invitationSentBy).toBe('email');
    expect(created.body.devActivationLink).toContain('/activate?token=');
    const token = new URL(created.body.devActivationLink).searchParams.get('token')!;
    // the owner got the link by EMAIL, automatically
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'email', to: `mona.${RUN.toLowerCase()}@example.test`, template: 'owner_invitation' });
    expect(sent[0].text).toContain(created.body.devActivationLink);
    expect(sent[0].html).toContain(STATION_CODE);

    // same request cannot be approved twice
    await P().post('/platform/v1/stations').set('Authorization', `Bearer ${saToken}`).send({
      stationCode: `${STATION_CODE}X`, legalName: 'x x', displayName: 'x x', planCode: 'basic',
      contact: { name: 'x x', phone: '+20 100 000 0000' }, owner: { fullName: 'x x', phone: '+20 100 000 0000' }, requestId,
    }).expect(409);

    const info = await S().get(`/v1/public/invitations/${token}`).expect(200);
    expect(info.body).toMatchObject({ stationCode: STATION_CODE, username: 'mona' });
    await S().post('/v1/public/invitations/activate').send({ token, password: 'password123' }).expect(422);
    await S().post('/v1/public/invitations/activate').send({ token, password: OWNER_PASSWORD }).expect(200);
    await S().post('/v1/public/invitations/activate').send({ token, password: OWNER_PASSWORD }).expect(410);

    const bind = await S().post('/v1/devices/bind').send({ stationCode: STATION_CODE, platform: 'ios' }).expect(200);
    const login = await S().post('/v1/auth/login')
      .send({ stationCode: STATION_CODE, deviceId: bind.body.deviceId, username: 'mona', password: OWNER_PASSWORD }).expect(200);
    expect(login.body.user.roles).toEqual(['owner']);

    const detail = await P().get(`/platform/v1/stations/${stationId}`).set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(detail.body.ownerInvitation.owner_status).toBe('active');
    // Regression: counts must be THIS station's only (SECURITY DEFINER functions bypass RLS on Supabase)
    expect(detail.body.counts).toMatchObject({ active_users: 1, invited_users: 0, devices: 1 });
    expect(detail.body.station.kms_key_ref).toBeUndefined();
    expect(detail.body.station.features).toEqual(['plate_scan', 'whatsapp_receipts']);

    // the station gets ONLY the features it subscribed to
    // owners must set up 2-step verification before anything else (restricted token until then)
    const setupAuth = { Authorization: `Bearer ${login.body.accessToken}` };
    const mfa = await S().post('/v1/auth/mfa/setup').set(setupAuth).expect(200);
    const full = (await S().post('/v1/auth/mfa/enable').set(setupAuth).send({ code: totpCode(mfa.body.secret, currentStep()) }).expect(200)).body.accessToken;
    ownerToken = full;
    const S_ = (path: string) => S().get(path).set('Authorization', `Bearer ${full}`);
    const me = await S_('/v1/auth/me').expect(200);
    expect(me.body.features).toEqual(['plate_scan', 'whatsapp_receipts']);
    expect(me.body.permissions).toEqual(expect.arrayContaining(['feature.plate_scan', 'feature.whatsapp_receipts', 'orders.create']));
    for (const gone of ['attendance.view', 'attendance.checkin', 'reports.finance', 'data.export', 'feature.face_attendance']) expect(me.body.permissions).not.toContain(gone);
    const off = await S_('/v1/attendance/board').expect(402);
    expect(off.body.code).toBe('FEATURE_NOT_IN_PLAN');
    await S_('/v1/dashboard/finance?from=2026-12-01&to=2026-12-07').expect(402);
    await S_('/v1/exports/customers?from=2026-12-01&to=2026-12-07').expect(402);
    const plan = await S_('/v1/station/plan').expect(200);
    expect(plan.body.features.map((f: { code: string }) => f.code)).toEqual(['plate_scan', 'whatsapp_receipts']);

    // the company adds a feature -> it works at once (no new sign-in)
    await P().patch(`/platform/v1/stations/${stationId}`).set('Authorization', `Bearer ${saToken}`)
      .send({ features: ['plate_scan', 'whatsapp_receipts', 'face_attendance'] }).expect(200);
    await S_('/v1/attendance/board').expect(200);
    await P().patch(`/platform/v1/stations/${stationId}`).set('Authorization', `Bearer ${saToken}`).send({ features: ['nope'] }).expect(422);
  });

  it('trial: the company sets length / grace / features; after the grace only Free features remain; the sweep moves the station; convert to paid', async () => {
    const SA = { Authorization: `Bearer ${saToken}` };
    const OWN = { Authorization: `Bearer ${ownerToken}` };
    const t0 = await P().get(`/platform/v1/stations/${stationId}/trial`).set(SA).expect(200);
    expect(t0.body).toMatchObject({ status: 'trial', phase: 'trial', graceDays: 7 });
    expect(t0.body.daysLeft).toBeGreaterThanOrEqual(29);                              // the plan's default trial (30 days)
    expect(t0.body.freeFeatures).toEqual(['plate_scan']);

    await P().post(`/platform/v1/stations/${stationId}/trial`).set(SA).send({ days: 0, reason: 'x' }).expect(400);
    await P().post(`/platform/v1/stations/${stationId}/trial`).set(SA).send({ days: 10, reason: 'no' }).expect(400);   // reason too short
    const t1 = await P().post(`/platform/v1/stations/${stationId}/trial`).set(SA)
      .send({ days: 10, graceDays: 2, features: ['plate_scan', 'whatsapp_receipts', 'face_attendance'], reason: 'pilot station, shorter trial' }).expect(200);
    expect(t1.body).toMatchObject({ phase: 'trial', daysLeft: 10, graceDays: 2, hiddenAfterTrial: ['face_attendance', 'whatsapp_receipts'] });
    const me = await S().get('/v1/auth/me').set(OWN).expect(200);
    expect(me.body.subscription.trial).toMatchObject({ phase: 'trial', daysLeft: 10 });
    await S().get('/v1/attendance/board').set(OWN).expect(200);

    // reminders: 2 days left -> the "3 days" reminder goes to the owner, once
    const trials = platform.get((await import('../../src/Platform/Modules/Trials_Service')).Trials_Service);
    const notes: Outgoing_Message[] = [];
    testMessageSink.capture = (m) => notes.push(m);
    await admin.query(`UPDATE app.tenants SET trial_ends_at = now() + interval '2 days' - interval '1 minute' WHERE id = $1`, [stationId]);
    await trials.sweep();
    await trials.sweep();
    const reminders = notes.filter((n) => n.template === 'trial_notice' && n.to === `mona.${RUN.toLowerCase()}@example.test`);
    expect(reminders).toHaveLength(1);
    expect(reminders[0].text).toContain('2 days');

    // trial + grace over: the station API hides non-Free features AT ONCE, before any job runs
    await admin.query(`UPDATE app.tenants SET trial_ends_at = now() - interval '3 days' WHERE id = $1`, [stationId]);
    const ended = await S().get('/v1/auth/me').set(OWN).expect(200);
    expect(ended.body.features).toEqual(['plate_scan']);
    expect(ended.body.subscription.trial.phase).toBe('ended');
    expect((await S().get('/v1/attendance/board').set(OWN).expect(402)).body.code).toBe('FEATURE_NOT_IN_PLAN');

    // the sweep moves it to the Free plan (data kept, features hidden) and tells the owner
    const moved = await trials.sweep();
    expect(moved.moved).toBeGreaterThanOrEqual(1);
    testMessageSink.capture = undefined;
    const t2 = await P().get(`/platform/v1/stations/${stationId}/trial`).set(SA).expect(200);
    expect(t2.body).toMatchObject({ status: 'active', plan: 'free', phase: 'none', outcome: 'free', features: ['plate_scan'] });
    expect(notes.some((n) => n.template === 'trial_notice' && /Free plan/.test(n.text))).toBe(true);
    expect((await S().get('/v1/auth/me').set(OWN).expect(200)).body.subscription).toMatchObject({ plan: { code: 'free' }, trial: null });

    // the owner subscribes: convert to a paid plan, features come back at once
    await P().post(`/platform/v1/stations/${stationId}/trial/end`).set(SA).send({ to: 'paid', planCode: 'free', reason: 'subscribed' }).expect(422);
    const paid = await P().post(`/platform/v1/stations/${stationId}/trial/end`).set(SA)
      .send({ to: 'paid', planCode: 'pro', features: ['plate_scan', 'whatsapp_receipts', 'face_attendance'], reason: 'owner subscribed by KNET' }).expect(200);
    expect(paid.body).toMatchObject({ status: 'active', plan: 'pro', outcome: 'paid' });
    await S().get('/v1/attendance/board').set(OWN).expect(200);
    // a paying station cannot be put back on trial by mistake
    expect((await P().post(`/platform/v1/stations/${stationId}/trial`).set(SA).send({ days: 5, reason: 'oops wrong one' }).expect(409)).body.code).toBe('ALREADY_SUBSCRIBED');
    const logs = await P().get('/platform/v1/audit-logs?action=station.trial').set(SA).expect(200);
    expect(logs.body.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['station.trial_change', 'station.trial_ended', 'station.trial_converted']));
  });

  it('forgot password by EMAIL works for the owner too (generic answer, code by email, new password, old one stops)', async () => {
    const relay = station.get((await import('../../src/Common/Outbox/Outbox')).Outbox_Relay);
    const mails: Outgoing_Message[] = [];
    testMessageSink.capture = (m) => mails.push(m);
    const device = (await S().post('/v1/devices/bind').send({ stationCode: STATION_CODE, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const unknown = await S().post('/v1/auth/password/forgot').send({ stationCode: STATION_CODE, deviceId: device, username: 'nobody', channel: 'email' }).expect(202);
    const known = await S().post('/v1/auth/password/forgot').send({ stationCode: STATION_CODE, deviceId: device, username: 'mona', channel: 'email' }).expect(202);
    expect(known.body).toEqual(unknown.body);                                      // no account discovery
    await relay.drainOnce(20, stationId);
    testMessageSink.capture = undefined;
    const mail = mails.find((m) => m.channel === 'email' && m.template === 'password_reset');
    expect(mail?.to).toBe(`mona.${RUN.toLowerCase()}@example.test`);
    const code = /\b(\d{6})\b/.exec(mail!.text)![1];
    const NEW = `Owner-${RUN}-Reset#2`;
    await S().post('/v1/auth/password/reset').send({ stationCode: STATION_CODE, deviceId: device, username: 'mona', code, newPassword: NEW }).expect(200);
    await S().post('/v1/auth/login').send({ stationCode: STATION_CODE, deviceId: device, username: 'mona', password: OWNER_PASSWORD }).expect(401);
    await S().post('/v1/auth/login').send({ stationCode: STATION_CODE, deviceId: device, username: 'mona', password: NEW }).expect(200);
  });

  it('plans and features edited in the Admin Console are what the public website shows', async () => {
    const before = await S().get('/v1/public/catalog').expect(200);
    const pro = before.body.plans.find((p: { code: string }) => p.code === 'pro');
    expect(pro).toMatchObject({ nameEn: expect.any(String), limits: { workers: expect.any(Number) } });
    expect(before.body.features.map((f: { code: string }) => f.code)).toEqual(expect.arrayContaining(['plate_scan', 'face_attendance', 'own_ai_model']));

    const tagline = `Edited ${RUN}`;
    const oldTagline = pro.taglineEn;
    try {
      await P().patch('/platform/v1/plans/pro').set('Authorization', `Bearer ${saToken}`).send({ taglineEn: tagline, limits: { workers: 51 } }).expect(200);
      const after = await S().get('/v1/public/catalog').expect(200);
      expect(after.body.plans.find((p: { code: string }) => p.code === 'pro')).toMatchObject({ taglineEn: tagline, limits: { workers: 51 } });
      // a hidden plan disappears from the website
      await P().patch('/platform/v1/plans/pro').set('Authorization', `Bearer ${saToken}`).send({ isPublic: false }).expect(200);
      const hidden = await S().get('/v1/public/catalog').expect(200);
      expect(hidden.body.plans.some((p: { code: string }) => p.code === 'pro')).toBe(false);
    } finally {
      await P().patch('/platform/v1/plans/pro').set('Authorization', `Bearer ${saToken}`)
        .send({ taglineEn: oldTagline, limits: { workers: pro.limits.workers }, isPublic: true }).expect(200);
    }
    const features = await P().get('/platform/v1/plan-features').set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(features.body.length).toBeGreaterThanOrEqual(6);
  });

  it('company RBAC: Support can view stations but cannot create them or manage the team', async () => {
    const roles = await P().get('/platform/v1/roles').set('Authorization', `Bearer ${saToken}`).expect(200);
    const supportRole = roles.body.find((r: { name: string }) => r.name === 'Support');
    const email = `support.${RUN.toLowerCase()}@example.test`;
    const created = await P().post('/platform/v1/team').set('Authorization', `Bearer ${saToken}`)
      .send({ email, fullName: 'Support Person', roleIds: [supportRole.id] }).expect(201);
    staffIds.push(created.body.id);
    const supportToken = await finishSetup(email, created.body.temporaryPassword, `Support-${RUN}-Strong#26`);

    await P().get('/platform/v1/stations').set('Authorization', `Bearer ${supportToken}`).expect(200);
    await P().post('/platform/v1/stations').set('Authorization', `Bearer ${supportToken}`).send({}).expect(403);
    await P().get('/platform/v1/team').set('Authorization', `Bearer ${supportToken}`).expect(403);
    await P().get('/platform/v1/audit-logs').set('Authorization', `Bearer ${supportToken}`).expect(403);
  });

  it('the company audit log is hash-chained and intact', async () => {
    const result = await P().get('/platform/v1/audit-logs/verify').set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(result.body.brokenAt).toBeNull();
    const logs = await P().get('/platform/v1/audit-logs').set('Authorization', `Bearer ${saToken}`).expect(200);
    expect(logs.body.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['station.create', 'staff.create']));
  });
});
