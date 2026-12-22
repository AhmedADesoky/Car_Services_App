/**
 * Workers_Lifecycle.spec.ts - Phase 2 gate (Docs/Team_Plan/Sources/11_Implementation_Phases_Plan.md):
 *   functional  owner finishes set-up (S3), adds a branch with a check-in area (S4), adds a worker (W2) who signs in
 *               on a SECOND phone; edit / schedule / reset / suspend / deactivate (W3-W6); face enrolment (W4); W7
 *   security    IDOR: every /workers/{id} (and /branches/{id}) with another station's id -> 404; confidential fields
 *               only for the owner; seat limits; optimistic locking; face duplicate check inside the station
 *   performance worker list with 1,000 workers (measured; p95 < 300 ms is the budget next to the database)
 * Builds two throwaway stations on the Basic plan (10 worker seats, 1 branch); station A starts with 8 seats taken.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { activateLink } from '../Helpers/Account_Links';

process.env.OUTBOX_RELAY = 'off';

const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;

const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const OWNER_PASSWORD = `Owner-${RUN}-Pass#26`;

describeDb('Phase 2: owner set-up, branches and workers', () => {
  let app: INestApplication;
  let admin: Client;
  let planId = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  const stations: Array<{ id: string; code: string; ownerId: string; secret: string }> = [];
  const S = () => request(app.getHttpServer());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sent: any[] = []; let relay: any;
  const relayOutbox = () => relay.drainOnce(20, A.id);

  async function createStation(label: string) {
    const { ROLE_PERMS } = await import('../../src/Common/Rbac/Default_Roles');
    const { newTotpSecret } = await import('../../src/Common/Security/Totp');
    const code = `T${label}${RUN}`.slice(0, 12);
    const { rows: [t] } = await admin.query<{ id: string }>(
      `INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status, storage_prefix, currency, time_zone)
       VALUES ($1,$2,$2,$3,'active','', 'KWD', 'Asia/Kuwait') RETURNING id`, [code, `Test station ${label} ${RUN}`, planId]);
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [t.id]);
    let ownerRole = '';
    for (const [name, perms] of Object.entries(ROLE_PERMS)) {
      const { rows: [r] } = await admin.query<{ id: string }>(`INSERT INTO app.roles (tenant_id, name, is_system) VALUES ($1,$2,true) RETURNING id`, [t.id, name]);
      await admin.query(`INSERT INTO app.role_permissions (tenant_id, role_id, permission_code) SELECT $1, $2, unnest($3::text[])`, [t.id, r.id, perms]);
      if (name === 'owner') ownerRole = r.id;
    }
    const { rows: [u] } = await admin.query<{ id: string }>(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status, locale) VALUES ($1,'owner.test','Test Owner',$2,'active','en') RETURNING id`,
      [t.id, await argon2.hash(OWNER_PASSWORD, { type: argon2.argon2id })]);
    await admin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) VALUES ($1,$2,$3)`, [t.id, u.id, ownerRole]);
    const secret = newTotpSecret();
    const sealed = await crypto.encrypt(admin, t.id, secret, `mfa:${t.id}:${u.id}`);   // owners must use 2FA
    await admin.query(`UPDATE app.users SET mfa_type = 'totp', mfa_secret = $2 WHERE id = $1`, [u.id, sealed]);
    if (label === 'A') {   // 8 of the 10 Basic seats already taken
      await admin.query(
        `WITH u AS (INSERT INTO app.users (tenant_id, username, display_name, password_hash, status)
                    SELECT $1, 'filler.' || g, 'Filler ' || g, 'x', 'active' FROM generate_series(1, 8) g RETURNING id, display_name)
         INSERT INTO app.worker_profiles (tenant_id, user_id, employee_code, full_name_en) SELECT $1, id, 'F-' || substr(display_name, 8), display_name FROM u`, [t.id]);
    }
    await admin.query('COMMIT');
    const station = { id: t.id, code, ownerId: u.id, secret };
    stations.push(station);
    return station;
  }

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    const { testMessageSink } = await import('../../src/Common/Messaging/Messaging');
    testMessageSink.capture = (m) => { sent.push(m); };
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    relay = app.get((await import('../../src/Common/Outbox/Outbox')).Outbox_Relay);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    planId = (await admin.query<{ id: string }>(`SELECT id FROM app.plans WHERE code = 'basic'`)).rows[0].id;
  }, 90_000);

  afterAll(async () => {
    if (admin) {
      for (const s of stations) {
        await admin.query('BEGIN');
        await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [s.id]);
        await admin.query(`SELECT app.erase_station_security_rows($1)`, [s.id]);
        for (const t of ['refresh_tokens', 'login_attempts', 'devices', 'user_recovery_codes', 'owner_invitations', 'user_roles', 'role_permissions', 'roles', 'users']) {
          await admin.query(`DELETE FROM app.${t} WHERE tenant_id = $1`, [s.id]);
        }
        await admin.query(`DELETE FROM app.tenants WHERE id = $1`, [s.id]);
        await admin.query('COMMIT');
      }
      await admin.end();
    }
    await app?.close();
  }, 120_000);

  const bind = async (code: string) => (await S().post('/v1/devices/bind').send({ stationCode: code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId as string;
  async function ownerSession(station: { code: string; secret: string }) {
    const deviceId = await bind(station.code);
    const first = await S().post('/v1/auth/login').send({ stationCode: station.code, deviceId, username: 'owner.test', password: OWNER_PASSWORD }).expect(200);
    expect(first.body.mfaRequired).toBe(true);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(station.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  let A: { id: string; code: string; ownerId: string; secret: string };
  let B: { id: string; code: string; ownerId: string; secret: string };
  let owner: Record<string, string> = {};
  let branchId = '';
  let workerId = '';
  let workerTemp = '';

  it('two stations exist; the owner of A signs in with 2FA', async () => {
    A = await createStation('A');
    B = await createStation('B');
    owner = await ownerSession(A);
  });

  /* ----------------------------------------------------------------------------- S3 + S4 */

  it('S3 set-up: details -> tax -> needs a branch -> done', async () => {
    const start = await S().get('/v1/station/setup').set(owner).expect(200);
    expect(start.body.nextStep).toBe('details');
    expect(start.body.tax).toMatchObject({ enabled: false });          // Kuwait: no VAT by default
    await S().put('/v1/station/setup/profile').set(owner).send({ displayNameAr: 'محطة الاختبار', phone: '+96522223333', governorate: 'capital' }).expect(200);
    const tax = await S().put('/v1/station/setup/tax').set(owner).send({ enabled: false, ratePct: 0 }).expect(200);
    expect(tax.body.nextStep).toBe('branch');
    const early = await S().post('/v1/station/setup/complete').set(owner).expect(409);
    expect(early.body.code).toBe('SETUP_INCOMPLETE');
  });

  it('S4 branches: polygon rules, GPS warning, seat limit, optimistic locking', async () => {
    const bowTie = [[29.3400, 47.9300], [29.3410, 47.9310], [29.3400, 47.9310], [29.3410, 47.9300]];
    const bad = await S().post('/v1/branches').set(owner).send({ name: 'Bad', geofence: { lat: 29.34, lng: 47.93, radiusM: 100, polygon: bowTie } }).expect(422);
    expect(bad.body.errors).toContain('POLYGON_SELF_INTERSECTS');
    const created = await S().post('/v1/branches').set(owner)
      .send({ name: 'Shuwaikh', receiptPrefix: 'SHW', geofence: { lat: 29.3417, lng: 47.9306, radiusM: 40 } }).expect(201);
    expect(created.body.warnings).toContain('RADIUS_BELOW_GPS_ACCURACY');
    branchId = created.body.id;
    const limit = await S().post('/v1/branches').set(owner).send({ name: 'Salmiya' }).expect(402);
    expect(limit.body.code).toBe('PLAN_LIMIT_REACHED');
    const v = created.body.version;
    await S().put(`/v1/branches/${branchId}/geofence`).set(owner).set('If-Match', String(v)).send({ lat: 29.3417, lng: 47.9306, radiusM: 120 }).expect(200);
    const stale = await S().put(`/v1/branches/${branchId}/geofence`).set(owner).set('If-Match', String(v)).send({ lat: 29.3417, lng: 47.9306, radiusM: 150 }).expect(412);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const done = await S().post('/v1/station/setup/complete').set(owner).expect(200);
    expect(done.body.completedAt).toBeTruthy();
  });

  /* ----------------------------------------------------------------------------- W2 + gate */

  const workerBody = () => ({
    fullNameEn: `Karim Adel ${RUN}`, fullNameAr: 'كريم عادل', phone: '+96551234567', nationalId: '289010112345',
    jobTitle: 'Mechanic', branchIds: [branchId], primaryBranchId: branchId, role: 'worker', payBase: 350.5,
    schedule: [{ weekday: 0, start: '08:00', end: '16:00' }, { weekday: 1, start: '08:00', end: '16:00' }],
  });

  it('W2: adding a worker needs an Idempotency-Key; an SMS activation link is sent, no password is shown', async () => {
    const noKey = await S().post('/v1/workers').set(owner).send(workerBody()).expect(400);
    expect(noKey.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const k = key();
    sent.length = 0;
    const res = await S().post('/v1/workers').set(owner).set(k).send(workerBody()).expect(201);
    expect(res.body.temporaryPassword).toBeUndefined();
    expect(res.body.invitation).toMatchObject({ sentBy: 'sms', purpose: 'activate' });
    expect(res.body.worker).toMatchObject({ employeeCode: 'E-0001', status: 'invited', mustChangePassword: false, roles: ['worker'] });
    expect(res.body.worker.confidential).toEqual({ nationalId: '289010112345', payBase: 350.5, payHourly: null, commissionPct: null });
    expect(res.body.seats).toEqual({ used: 9, limit: 10 });
    workerId = res.body.worker.id;
    await relayOutbox();
    const sms = sent.find((m) => m.channel === 'sms' && m.template === 'account_invitation');
    expect(sms?.to).toBe('+96551234567');
    expect(sms?.text).toContain(A.code);
    expect(sms?.text).toContain(res.body.worker.username);
    expect(sms?.text).toContain('/activate?token=');                          // the link, never a password
    // before activation the account cannot sign in at all
    const early = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: await bind(A.code), username: res.body.worker.username, password: 'Anything-123!' });
    expect(early.status).toBe(401);
    workerTemp = await activateLink(S, res.body);
    expect((await S().get(`/v1/workers/${workerId}`).set(owner).expect(200)).body.status).toBe('active');
    // the link works once
    const token = new URL(res.body.invitation.devLink).searchParams.get('token');
    await S().post('/v1/public/invitations/activate').send({ token, password: `Again-${RUN}-Pass#9` }).expect(410);
    const replay = await S().post('/v1/workers').set(owner).set(k).send(workerBody()).expect(201);   // double tap: same person
    expect(replay.body.worker.id).toBe(workerId);
    const stored = await admin.query<{ national_id: Buffer; mobile: Buffer }>(`SELECT national_id, mobile FROM app.worker_profiles WHERE user_id = $1`, [workerId]);
    expect(stored.rows[0].national_id.toString('latin1')).not.toContain('289010112345');   // encrypted at rest
  });

  let workerAuth: Record<string, string> = {};
  let workerDevice = '';

  it('GATE: the worker signs in on a second phone with the password they chose and gets a full session', async () => {
    workerDevice = await bind(A.code);
    const username = (await S().get(`/v1/workers/${workerId}`).set(owner).expect(200)).body.username;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: workerDevice, username, password: workerTemp }).expect(200);
    expect(first.body.setup ?? null).toBeNull();                       // no forced password change: they chose it themselves
    expect(first.body.refreshToken).toBeTruthy();
    workerAuth = { Authorization: `Bearer ${first.body.accessToken}` };
    const me = await S().get('/v1/me/profile').set(workerAuth).expect(200);
    expect(me.body).toMatchObject({ id: workerId, hasWorkerProfile: true, phone: '+96551234567' });
    expect(me.body.confidential).toBeUndefined();                       // a worker never sees national ID / pay
    await S().get('/v1/workers').set(workerAuth).expect(403);           // and cannot list colleagues
    await S().patch('/v1/me/profile').set(workerAuth).send({ locale: 'en', emergencyContact: { name: 'Sara', phone: '+96599887766' } }).expect(200);
  });

  /* --------------------------------------------------------------------------------- W1 / W3 */

  it('W1 list: search by name and by exact phone; seats in the header', async () => {
    const byName = await S().get('/v1/workers?q=karim').set(owner).expect(200);
    expect(byName.body.items.map((w: { id: string }) => w.id)).toContain(workerId);
    expect(byName.body.seats).toEqual({ used: 9, limit: 10 });
    const byPhone = await S().get('/v1/workers?q=51234567').set(owner).expect(200);
    expect(byPhone.body.items[0].id).toBe(workerId);
  });

  it('edit with If-Match; schedule overlap refused; seat limit; manager cannot see confidential fields', async () => {
    const w = (await S().get(`/v1/workers/${workerId}`).set(owner).expect(200)).body;
    await S().patch(`/v1/workers/${workerId}`).set(owner).set('If-Match', String(w.version)).send({ jobTitle: 'Senior mechanic' }).expect(200);
    expect((await S().patch(`/v1/workers/${workerId}`).set(owner).set('If-Match', String(w.version)).send({ jobTitle: 'X' }).expect(412)).body.code).toBe('VERSION_CONFLICT');
    const overlap = await S().put(`/v1/workers/${workerId}/schedule`).set(owner)
      .send({ entries: [{ weekday: 2, start: '08:00', end: '14:00' }, { weekday: 2, start: '13:00', end: '18:00' }] }).expect(422);
    expect(overlap.body.code).toBe('SHIFT_OVERLAP');

    const manager = await S().post('/v1/workers').set(owner).set(key())
      .send({ ...workerBody(), fullNameEn: `Huda Manager ${RUN}`, phone: '+96560001111', nationalId: undefined, payBase: undefined, role: 'branch_manager', schedule: [] }).expect(201);
    expect(manager.body.seats).toEqual({ used: 10, limit: 10 });
    const third = await S().post('/v1/workers').set(owner).set(key()).send({ ...workerBody(), fullNameEn: `Third ${RUN}`, phone: '+96560002222' }).expect(402);
    expect(third.body.code).toBe('PLAN_LIMIT_REACHED');

    const mDevice = await bind(A.code);
    const m1 = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: mDevice, username: manager.body.worker.username,
      password: await activateLink(S, manager.body) }).expect(200);
    const mAuth = { Authorization: `Bearer ${m1.body.accessToken}` };
    const seen = await S().get(`/v1/workers/${workerId}`).set(mAuth).expect(200);
    expect(seen.body.confidential).toBeUndefined();
    expect((await S().patch(`/v1/workers/${workerId}`).set(mAuth).send({ payBase: 999 }).expect(403)).body.code).toBe('FIELD_NOT_ALLOWED');
  });

  /* -------------------------------------------------------------------------------------- IDOR */

  it('IDOR: another station\'s worker and branch are simply not found (404) on every route', async () => {
    const ownerB = await ownerSession(B);
    const branchB = (await S().post('/v1/branches').set(ownerB).send({ name: 'B main', geofence: { lat: 29.3, lng: 48.0, radiusM: 100 } }).expect(201)).body.id;
    const id = workerId;                                   // station A's worker, asked by station B's owner
    const calls = [
      S().get(`/v1/workers/${id}`).set(ownerB),
      S().patch(`/v1/workers/${id}`).set(ownerB).send({ jobTitle: 'hacked' }),
      S().put(`/v1/workers/${id}/branches`).set(ownerB).send({ branchIds: [branchB], primaryBranchId: branchB }),
      S().put(`/v1/workers/${id}/schedule`).set(ownerB).send({ entries: [] }),
      S().post(`/v1/workers/${id}/reset-password`).set(ownerB),
      S().post(`/v1/workers/${id}/suspend`).set(ownerB).send({}),
      S().post(`/v1/workers/${id}/reactivate`).set(ownerB),
      S().post(`/v1/workers/${id}/deactivate`).set(ownerB).set(key()).send({ endDate: '2026-12-31', reason: 'test idor' }),
      S().get(`/v1/workers/${id}/devices`).set(ownerB),
      S().delete(`/v1/workers/${id}/devices/${workerDevice}`).set(ownerB),
      S().get(`/v1/workers/${id}/face`).set(ownerB),
      S().delete(`/v1/workers/${id}/face`).set(ownerB).send({}),
      S().post(`/v1/workers/${id}/face/enrollments`).set(ownerB).set(key()).send(faceBody(vec(1))),
      S().get(`/v1/branches/${branchId}`).set(ownerB),
      S().patch(`/v1/branches/${branchId}`).set(ownerB).send({ name: 'hacked' }),
      S().put(`/v1/branches/${branchId}/geofence`).set(ownerB).send({ lat: 29, lng: 48, radiusM: 100 }),
    ];
    const results = await Promise.all(calls);
    expect(results.map((r) => r.status)).toEqual(Array(results.length).fill(404));
    expect((await S().get(`/v1/workers/${workerId}`).set(owner).expect(200)).body.jobTitle).toBe('Senior mechanic');   // untouched
  });

  /* ---------------------------------------------------------------------------------- face W4 */

  function vec(seed: number, noise = 0): number[] {
    let s = seed;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
    const base = Array.from({ length: 128 }, rnd);
    return base.map((x) => x + (noise ? (Math.random() - 0.5) * noise : 0));
  }
  function faceBody(v: number[]) {
    return {
      engine: 'fake-1',
      frames: [0.02, 0.03, 0.04].map((n) => ({ embedding: v.map((x) => x + (Math.random() - 0.5) * n), quality: 0.9, liveness: 0.95 })),
      consent: { accepted: true, textVersion: 'face-consent-2026-11', method: 'in_app_signature' },
    };
  }

  it('W4 face: consent + frames -> encrypted template; inconsistent frames and duplicates refused; reset', async () => {
    const before = await S().get(`/v1/workers/${workerId}/face`).set(owner).expect(200);
    expect(before.body.enrolled).toBe(false);
    const mixed = faceBody(vec(7));
    mixed.frames[2].embedding = vec(99);
    expect((await S().post(`/v1/workers/${workerId}/face/enrollments`).set(owner).set(key()).send(mixed).expect(422)).body.code).toBe('FACE_FRAMES_INCONSISTENT');
    const ok = await S().post(`/v1/workers/${workerId}/face/enrollments`).set(owner).set(key()).send(faceBody(vec(7))).expect(201);
    expect(ok.body).toMatchObject({ enrolled: true, engine: 'fake-1', frames: 3 });
    const stored = await admin.query<{ embedding: Buffer }>(`SELECT embedding FROM app.face_templates WHERE user_id = $1 AND revoked_at IS NULL`, [workerId]);
    expect(stored.rows[0].embedding.subarray(0, 2).toString()).toBe('K1');

    const managerId = (await S().get('/v1/workers?q=huda').set(owner).expect(200)).body.items[0].id;
    const dup = await S().post(`/v1/workers/${managerId}/face/enrollments`).set(owner).set(key()).send(faceBody(vec(7))).expect(409);
    expect(dup.body.code).toBe('FACE_BELONGS_TO_OTHER_WORKER');
    await S().post(`/v1/workers/${managerId}/face/enrollments`).set(owner).set(key()).send(faceBody(vec(8))).expect(201);

    await S().delete(`/v1/workers/${managerId}/face`).set(owner).send({ reason: 'new photo needed' }).expect(200);
    const gone = await admin.query<{ n: number }>(`SELECT length(embedding) AS n FROM app.face_templates WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [managerId]);
    expect(Number(gone.rows[0].n)).toBe(0);                                       // bytes deleted, row kept as history
  });

  /* ------------------------------------------------------------------------------- W5 / W6 */

  it('W5: a new-password link (manager never sees the password); using it ends the sessions; suspend; reactivate', async () => {
    // email needs an address on the account first
    expect((await S().post(`/v1/workers/${workerId}/reset-password`).set(owner).send({ by: 'email' }).expect(422)).body.code).toBe('EMAIL_MISSING');
    const w = (await S().get(`/v1/workers/${workerId}`).set(owner).expect(200)).body;
    await S().patch(`/v1/workers/${workerId}`).set(owner).set('If-Match', String(w.version)).send({ email: `karim.${RUN}@example.com` }).expect(200);
    sent.length = 0;
    const reset = await S().post(`/v1/workers/${workerId}/reset-password`).set(owner).send({ by: 'email' }).expect(200);
    expect(reset.body).toMatchObject({ sentBy: 'email', purpose: 'reset' });
    expect(reset.body.temporaryPassword).toBeUndefined();
    await relayOutbox();
    const mail = sent.find((m) => m.channel === 'email' && m.template === 'password_link');
    expect(mail?.to).toBe(`karim.${RUN}@example.com`.toLowerCase());
    expect(mail?.html).toContain('/activate?token=');
    await S().get('/v1/me/profile').set(workerAuth).expect(200);                // the old password works until the link is used
    const newPassword = await activateLink(S, reset.body);
    await S().get('/v1/me/profile').set(workerAuth).expect(401);                // ...then every session ends
    await S().post(`/v1/workers/${workerId}/suspend`).set(owner).send({ reason: 'investigation' }).expect(200);
    const username = w.username;
    await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: workerDevice, username, password: newPassword }).expect(401);
    await S().post(`/v1/workers/${workerId}/reactivate`).set(owner).expect(200);
    await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: workerDevice, username, password: workerTemp }).expect(401);
    await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: workerDevice, username, password: newPassword }).expect(200);
  });

  it('W6: deactivate frees the seat, schedules face deletion and is audited', async () => {
    await S().post(`/v1/workers/${workerId}/deactivate`).set(owner).set(key()).send({ endDate: '2026-12-31', reason: 'contract ended' }).expect(200);
    const list = await S().get('/v1/workers').set(owner).expect(200);
    expect(list.body.seats).toEqual({ used: 9, limit: 10 });
    const face = await admin.query<{ delete_after: Date | null }>(`SELECT delete_after FROM app.face_templates WHERE user_id = $1 AND revoked_at IS NULL`, [workerId]);
    expect(face.rows[0].delete_after).toBeTruthy();
    const audit = await S().get('/v1/audit?limit=200').set(owner).expect(200);
    const actions = audit.body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['worker.create', 'worker.update', 'worker.face_enrolled', 'worker.password_link',
      'worker.suspend', 'worker.deactivate', 'branch.create', 'station.setup_complete']));
    expect((await S().get('/v1/audit/verify').set(owner).expect(200)).body.brokenAt).toBeNull();
  });

  /* ------------------------------------------------------------------------------- performance */

  it('worker list with 1,000 workers (measured)', async () => {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.id]);
    await admin.query(
      `WITH u AS (
         INSERT INTO app.users (tenant_id, username, display_name, password_hash, status)
         SELECT $1, 'bulk.' || g, 'Bulk Worker ' || lpad(g::text, 4, '0'), 'x', 'active' FROM generate_series(1, 1000) g RETURNING id, display_name)
       INSERT INTO app.worker_profiles (tenant_id, user_id, employee_code, full_name_en, primary_branch_id)
       SELECT $1, id, 'B-' || substr(display_name, 13), display_name, $2 FROM u`, [A.id, branchId]);
    await admin.query('COMMIT');
    const times: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 12; i++) {
      const t0 = Date.now();
      const res: request.Response = await S().get(`/v1/workers?limit=30${cursor ? `&cursor=${cursor}` : ''}`).set(owner).expect(200);
      times.push(Date.now() - t0);
      cursor = res.body.nextCursor;
      expect(res.body.items).toHaveLength(30);
    }
    const search = await S().get('/v1/workers?q=Bulk%20Worker%200999').set(owner).expect(200);
    expect(search.body.items).toHaveLength(1);
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.id]);
    const plan = await admin.query(`EXPLAIN (ANALYZE, FORMAT JSON)
      SELECT wp.user_id FROM app.worker_profiles wp JOIN app.users u ON u.tenant_id = wp.tenant_id AND u.id = wp.user_id
       WHERE wp.tenant_id = $1 AND u.status::text <> 'anonymized' ORDER BY wp.full_name_en, wp.user_id LIMIT 31`, [A.id]);
    await admin.query('COMMIT');
    times.sort((a, b) => a - b);
    const dbMs = (plan.rows[0]['QUERY PLAN'][0] as { 'Execution Time': number })['Execution Time'];
    console.log(`worker list, 1,000 workers: HTTP median ${times[6]} ms, p95 ${times[11]} ms (includes network to the DB); list query execution ${dbMs.toFixed(2)} ms`);
    expect(dbMs).toBeLessThan(50);
  }, 120_000);
});
