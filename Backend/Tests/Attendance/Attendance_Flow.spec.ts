/**
 * Attendance_Flow.spec.ts - Phase 6 gate (screens 03-06 + 17):
 *   functional  enrol from camera frames -> challenge -> check-in (face + liveness + head turn + geofence) -> pings ->
 *               board -> check-out; corrections; manual fallback
 *   security    mock GPS, outside the fence, challenge reuse / expiry / other kind, spoof, wrong person, wrong head turn,
 *               rooted phone, self-correction, IDOR across stations (records, manual, board)
 * The Inference Service is replaced by a scripted FACE_ANALYZER: these tests check the server's decisions, not the models.
 */
import { activateLink } from '../Helpers/Account_Links';
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { randomBytes, randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

process.env.OUTBOX_RELAY = 'off';

const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;

const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const OWNER_PASSWORD = `Owner-${RUN}-Pass#26`;
const FENCE = { lat: 29.3417, lng: 47.9306 };
const HERE = { lat: 29.3418, lng: 47.9307, accuracyM: 12, mock: false };
const FAR = { lat: 29.3600, lng: 47.9700, accuracyM: 12, mock: false };

/* ---------------------------------------------------------------------- scripted analyzer */

function vec(seed: number, dims = 512): number[] {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  return Array.from({ length: dims }, rnd);
}
const jitter = (v: number[], n = 0.02) => v.map((x) => x + (Math.random() - 0.5) * n);
const KARIM = vec(11);
const STRANGER = vec(97);

interface Script { yaws: number[]; face?: number[]; liveness?: 'accept' | 'retry' | 'reject'; reason?: string | null }
const analyzer = {
  enabled: true,
  calls: 0,
  next: null as Script | null,
  async analyze(frames: Buffer[]) {
    this.calls++;
    const s = this.next ?? { yaws: frames.map(() => 0) };
    const face = s.face ?? KARIM;
    return {
      frames: s.yaws.map((yaw) => ({
        faces: 1, found: true, box: [100, 100, 200, 200], detector_score: 0.97, yaw, roll_deg: 1, eye_px: 95, quality_ok: true,
        quality_reasons: [], sharpness: 150, light: 120, live_luma: 110, live_sharpness: 140, live_gates_ok: true,
        spoof_score: 0.05, embedding: jitter(face),
      })),
      liveness: { outcome: s.liveness ?? 'accept', reason: s.reason ?? null, spoofScore: s.liveness === 'reject' ? 0.6 : 0.05, framesScored: 3 },
      versions: { face: '1.3.0-kw', liveness: '1.4.0-kw', livenessReleaseReady: false },
      thresholds: { faceMatch: 0.3347, livenessAcceptBelow: 0.1991, livenessRejectAt: 0.3475, frontalMax: 0.2, turnMin: 0.5 },
      ms: 5,
    };
  },
};
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(600)]);

describeDb('Phase 6: attendance', () => {
  let app: INestApplication;
  let admin: Client;
  let planId = '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  const stations: Array<{ id: string; code: string; ownerId: string; secret: string }> = [];
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  async function createStation(label: string) {
    const { ROLE_PERMS } = await import('../../src/Common/Rbac/Default_Roles');
    const { newTotpSecret } = await import('../../src/Common/Security/Totp');
    const code = `A${label}${RUN}`.slice(0, 12);
    const { rows: [t] } = await admin.query<{ id: string }>(
      `INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status, storage_prefix, currency, time_zone)
       VALUES ($1,$2,$2,$3,'active','', 'KWD', 'Asia/Kuwait') RETURNING id`, [code, `Attendance station ${label} ${RUN}`, planId]);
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
    const sealed = await crypto.encrypt(admin, t.id, secret, `mfa:${t.id}:${u.id}`);
    await admin.query(`UPDATE app.users SET mfa_type = 'totp', mfa_secret = $2 WHERE id = $1`, [u.id, sealed]);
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
    const { FACE_ANALYZER } = await import('../../src/Common/Face/Face_Analyzer');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    const { testMessageSink } = await import('../../src/Common/Messaging/Messaging');
    testMessageSink.capture = () => undefined;
    app = (await Test.createTestingModule({ imports: [App_Module] }).overrideProvider(FACE_ANALYZER).useValue(analyzer).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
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
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(station.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }
  async function setUp(owner: Record<string, string>, lat: number, lng: number) {
    await S().put('/v1/station/setup/profile').set(owner).send({ displayNameAr: 'محطة', phone: '+96522223333', governorate: 'capital' }).expect(200);
    await S().put('/v1/station/setup/tax').set(owner).send({ enabled: false, ratePct: 0 }).expect(200);
    const branch = await S().post('/v1/branches').set(owner).send({ name: 'Main', geofence: { lat, lng, radiusM: 120 } }).expect(201);
    await S().post('/v1/station/setup/complete').set(owner).expect(200);
    return branch.body.id as string;
  }
  async function addWorker(owner: Record<string, string>, code: string, branchId: string, name: string, phone: string) {
    const weekdays = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '00:00', end: '23:30' }));
    const res = await S().post('/v1/workers').set(owner).set(key()).send({
      fullNameEn: `${name} ${RUN}`, phone, jobTitle: 'Washer', branchIds: [branchId], primaryBranchId: branchId, role: 'worker', schedule: weekdays,
    }).expect(201);
    const id = res.body.worker.id as string;
    const username = (await S().get(`/v1/workers/${id}`).set(owner).expect(200)).body.username;
    const deviceId = await bind(code);
    const first = await S().post('/v1/auth/login').send({ stationCode: code, deviceId, username, password: (await activateLink(S, res.body)) }).expect(200);
    const changed = await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, res.body)), newPassword: `Worker-${RUN}-Own#7` }).expect(200);
    return { id, auth: { Authorization: `Bearer ${changed.body.accessToken}` } };
  }
  const consent = { accepted: true, textVersion: 'face-consent-2026-11', method: 'in_app_signature' };
  function enrolFrames(owner: Record<string, string>, workerId: string, n = 3) {
    let r = S().post(`/v1/workers/${workerId}/face/enrollments/frames`).set(owner).set(key()).field('meta', JSON.stringify({ consent }));
    for (let i = 0; i < n; i++) r = r.attach('frames', jpeg(), `f${i}.jpg`);
    return r;
  }
  async function challenge(auth: Record<string, string>, kind: 'in' | 'out' = 'in') {
    const c = await S().post('/v1/attendance/challenges').set(auth).send({ kind }).expect(201);
    return c.body as { challengeId: string; nonce: string; direction: 'left' | 'right' };
  }
  /** Yaws for frontal -> turned the asked way -> frontal (ATTENDANCE_YAW_SIGN = 1: a turn to the right is negative). */
  const turnYaws = (direction: 'left' | 'right', wrong = false) => {
    const s = (direction === 'right' ? -1 : 1) * (wrong ? -1 : 1);
    return [0.02, s * 0.65, 0.05];
  };
  function send(auth: Record<string, string>, kind: 'in' | 'out', c: { challengeId: string; nonce: string }, location = HERE, extra: Record<string, unknown> = {}) {
    let r = S().post(`/v1/attendance/check-${kind}`).set(auth).field('meta', JSON.stringify({ challengeId: c.challengeId, nonce: c.nonce, location, ...extra }));
    for (let i = 0; i < 3; i++) r = r.attach('frames', jpeg(), `f${i}.jpg`);
    return r;
  }

  let A: { id: string; code: string; ownerId: string; secret: string };
  let B: { id: string; code: string; ownerId: string; secret: string };
  let ownerA: Record<string, string> = {};
  let ownerB: Record<string, string> = {};
  let branchA = '';
  let karim = { id: '', auth: {} as Record<string, string> };
  let sami = { id: '', auth: {} as Record<string, string> };
  let recordId = '';

  it('two stations with a branch fence and a worker each', async () => {
    A = await createStation('A');
    B = await createStation('B');
    ownerA = await ownerSession(A);
    ownerB = await ownerSession(B);
    branchA = await setUp(ownerA, FENCE.lat, FENCE.lng);
    await setUp(ownerB, 29.30, 48.00);
    karim = await addWorker(ownerA, A.code, branchA, 'Karim', '+96551230001');
    sami = await addWorker(ownerA, A.code, branchA, 'Sami', '+96551230002');
  });

  it('enrolment from camera frames: liveness and one face required; template stored encrypted', async () => {
    const none = await S().post('/v1/attendance/challenges').set(karim.auth).send({ kind: 'in' }).expect(409);
    expect(none.body.code).toBe('FACE_NOT_ENROLLED');
    expect((await enrolFrames(ownerA, karim.id, 2).expect(422)).body.code).toBe('FACE_FRAMES');
    analyzer.next = { yaws: [0, 0, 0], liveness: 'reject', reason: 'spoof_suspected' };
    expect((await enrolFrames(ownerA, karim.id).expect(422)).body.code).toBe('LIVENESS_FAILED');
    analyzer.next = { yaws: [0, 0.7, 0] };
    expect((await enrolFrames(ownerA, karim.id).expect(422)).body.code).toBe('FACE_FRAMES_REJECTED');
    analyzer.next = { yaws: [0, 0.03, -0.02] };
    const ok = await enrolFrames(ownerA, karim.id).expect(201);
    expect(ok.body).toMatchObject({ enrolled: true, engine: 'mobilefacenet-1', modelVersion: '1.3.0-kw', frames: 3 });
    // same face for another worker = buddy punching
    analyzer.next = { yaws: [0, 0, 0] };
    expect((await enrolFrames(ownerA, sami.id).expect(409)).body.code).toBe('FACE_BELONGS_TO_OTHER_WORKER');
    analyzer.next = { yaws: [0, 0, 0], face: vec(55) };
    await enrolFrames(ownerA, sami.id).expect(201);
    // another station cannot enrol station A's worker
    await enrolFrames(ownerB, karim.id).expect(404);
  });

  it('cheap refusals come before any model time: rooted phone, mock GPS, inaccurate GPS, outside the fence', async () => {
    const before = analyzer.calls;
    let c = await challenge(karim.auth);
    let r = await send(karim.auth, 'in', c, HERE, { integrity: { rooted: true } }).expect(200);
    expect(r.body).toMatchObject({ result: 'rejected', reason: 'INTEGRITY_FAILED' });
    c = await challenge(karim.auth);
    r = await send(karim.auth, 'in', c, { ...HERE, mock: true }).expect(200);
    expect(r.body).toMatchObject({ result: 'rejected', reason: 'MOCK_LOCATION' });
    c = await challenge(karim.auth);
    r = await send(karim.auth, 'in', c, { ...HERE, accuracyM: 400 }).expect(200);
    expect(r.body).toMatchObject({ result: 'retry', reason: 'GPS_INACCURATE' });
    c = await challenge(karim.auth);
    r = await send(karim.auth, 'in', c, FAR).expect(200);
    expect(r.body).toMatchObject({ result: 'rejected', reason: 'OUTSIDE_GEOFENCE' });
    expect(r.body.checks.location.distanceM).toBeGreaterThan(1000);
    expect(analyzer.calls).toBe(before);
    // the attempt keeps the place only encrypted
    const { rows } = await admin.query<{ location: Buffer }>(`SELECT location FROM app.attendance_attempts WHERE user_id = $1 AND reason = 'OUTSIDE_GEOFENCE'`, [karim.id]);
    expect(rows[0].location.toString('utf8')).not.toContain('29.36');
  });

  it('challenge: single use, expires, bound to kind', async () => {
    const c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction), face: STRANGER };
    await send(karim.auth, 'in', c).expect(200);
    expect((await send(karim.auth, 'in', c).expect(422)).body.code).toBe('CHALLENGE_USED');
    const wrongNonce = await challenge(karim.auth);
    expect((await send(karim.auth, 'in', { ...wrongNonce, nonce: 'x'.repeat(32) }).expect(422)).body.code).toBe('CHALLENGE_INVALID');
    expect((await send(karim.auth, 'out', await challenge(karim.auth)).expect(422)).body.code).toBe('CHALLENGE_INVALID');
    const old = await challenge(karim.auth);
    await admin.query(`UPDATE app.attendance_challenges SET expires_at = now() - interval '1 second' WHERE id = $1`, [old.challengeId]);
    expect((await send(karim.auth, 'in', old).expect(422)).body.code).toBe('CHALLENGE_EXPIRED');
    expect((await S().post('/v1/attendance/challenges').set(karim.auth).send({ kind: 'out' }).expect(409)).body.code).toBe('NOT_CHECKED_IN');
  });

  it('face decisions: wrong head turn, spoof, too dark, someone else', async () => {
    let c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction, true) };
    expect((await send(karim.auth, 'in', c).expect(200)).body).toMatchObject({ result: 'retry', reason: 'CHALLENGE_FAILED' });
    c = await challenge(karim.auth);
    analyzer.next = { yaws: [0, 0, 0] };
    expect((await send(karim.auth, 'in', c).expect(200)).body).toMatchObject({ result: 'retry', reason: 'CHALLENGE_FAILED' });
    c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction), liveness: 'reject', reason: 'spoof_suspected' };
    const spoof = await send(karim.auth, 'in', c).expect(200);
    expect(spoof.body).toMatchObject({ result: 'rejected', reason: 'SPOOF_SUSPECTED', checks: { liveness: 'reject' } });
    expect(JSON.stringify(spoof.body)).not.toContain('spoofScore');
    c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction), liveness: 'retry', reason: 'too_dark' };
    expect((await send(karim.auth, 'in', c).expect(200)).body).toMatchObject({ result: 'retry', reason: 'TOO_DARK' });
    c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction), face: STRANGER };
    expect((await send(karim.auth, 'in', c).expect(200)).body).toMatchObject({ result: 'rejected', reason: 'FACE_MISMATCH', checks: { faceMatched: false } });
    const audit = await admin.query(`SELECT action FROM app.audit_logs WHERE tenant_id = $1 AND action = 'attendance.refused'`, [A.id]);
    expect(audit.rowCount).toBeGreaterThanOrEqual(3);
  });

  it('screens 03-04: accepted check-in opens one record; pings only while in; board shows the worker in', async () => {
    const c = await challenge(karim.auth);
    analyzer.next = { yaws: turnYaws(c.direction) };
    const ok = await send(karim.auth, 'in', c).expect(200);
    expect(ok.body).toMatchObject({ result: 'accepted', reason: null, checks: { liveness: 'accept', faceMatched: true, challenge: true, integrity: 'unverified' },
      models: { face: '1.3.0-kw', liveness: '1.4.0-kw', livenessReleaseReady: false } });
    expect(ok.body.record).toMatchObject({ status: 'open', methodIn: 'face', branchId: branchA });
    recordId = ok.body.record.id;
    expect((await S().post('/v1/attendance/challenges').set(karim.auth).send({ kind: 'in' }).expect(409)).body.code).toBe('ALREADY_CHECKED_IN');

    const at = new Date().toISOString();
    const p = await S().post('/v1/attendance/pings').set(karim.auth).send({ pings: [{ at, lat: HERE.lat, lng: HERE.lng, accuracyM: 10 }] }).expect(200);
    expect(p.body).toMatchObject({ insideNow: true, recordId });
    expect((await S().post('/v1/attendance/pings').set(sami.auth).send({ pings: [{ at, ...FENCE, accuracyM: 10 }] }).expect(409)).body.code).toBe('NOT_CHECKED_IN');

    const me = await S().get('/v1/attendance/me').set(karim.auth).expect(200);
    expect(JSON.stringify(me.body)).toContain(recordId);
    await S().get('/v1/attendance/board').set(karim.auth).expect(403);
    const board = await S().get('/v1/attendance/board').set(ownerA).expect(200);
    const row = board.body.workers.find((w: { userId: string }) => w.userId === karim.id);
    expect(['in', 'in_late']).toContain(row.state);
    expect(board.body.totals.in).toBeGreaterThanOrEqual(1);
    const boardB = await S().get('/v1/attendance/board').set(ownerB).expect(200);
    expect(boardB.body.workers.find((w: { userId: string }) => w.userId === karim.id)).toBeUndefined();
  });

  it('screen 06: check-out needs the fence too and closes the record', async () => {
    let c = await challenge(karim.auth, 'out');
    expect((await send(karim.auth, 'out', c, FAR).expect(200)).body.reason).toBe('OUTSIDE_GEOFENCE');
    c = await challenge(karim.auth, 'out');
    analyzer.next = { yaws: turnYaws(c.direction) };
    const out = await send(karim.auth, 'out', c).expect(200);
    expect(out.body).toMatchObject({ result: 'accepted', record: { id: recordId, status: 'closed', methodOut: 'face' } });
  });

  it('records: own only for a worker; corrections by a manager with a reason, never on yourself', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const own = await S().get(`/v1/attendance/records?from=${from}&to=${day}`).set(karim.auth).expect(200);
    expect(JSON.stringify(own.body)).toContain(recordId);
    await S().get(`/v1/attendance/records?from=${from}&to=${day}&userId=${sami.id}`).set(karim.auth).expect(403);
    await S().post(`/v1/attendance/records/${recordId}/corrections`).set(karim.auth).set(key())
      .send({ field: 'check_in_at', value: new Date(Date.now() - 3_600_000).toISOString(), reason: 'forgot' }).expect(403);

    const earlier = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const fixed = await S().post(`/v1/attendance/records/${recordId}/corrections`).set(ownerA).set(key())
      .send({ field: 'check_in_at', value: earlier, reason: 'Phone battery died at the gate' }).expect(201);
    expect(JSON.stringify(fixed.body)).toContain(recordId);
    const future = await S().post(`/v1/attendance/records/${recordId}/corrections`).set(ownerA).set(key())
      .send({ field: 'check_out_at', value: new Date(Date.now() + 3_600_000).toISOString(), reason: 'typo test' }).expect(422);
    expect(future.body.code).toBe('TIME_IN_FUTURE');
    const { rows } = await admin.query(`SELECT field, reason FROM app.attendance_corrections WHERE record_id = $1`, [recordId]);
    expect(rows).toHaveLength(1);
    // the times cannot be changed behind the API's back
    await expect(admin.query(`UPDATE app.attendance_records SET check_in_at = now() WHERE id = $1`, [recordId])).rejects.toThrow();
    // another station: not found
    await S().post(`/v1/attendance/records/${recordId}/corrections`).set(ownerB).set(key())
      .send({ field: 'check_in_at', value: earlier, reason: 'cross station' }).expect(404);
  });

  it('manual fallback: a manager checks a worker in and out, with a reason; audited; not for yourself or another station', async () => {
    const inn = await S().post('/v1/attendance/manual').set(ownerA).set(key()).send({ userId: sami.id, kind: 'in', branchId: branchA, reason: 'Face check down' }).expect(201);
    expect(JSON.stringify(inn.body)).toContain('manual');
    await S().post('/v1/attendance/manual').set(ownerA).set(key()).send({ userId: sami.id, kind: 'in', branchId: branchA, reason: 'twice' }).expect(409);
    await S().post('/v1/attendance/manual').set(ownerA).set(key()).send({ userId: sami.id, kind: 'out', reason: 'Face check down' }).expect(201);
    await S().post('/v1/attendance/manual').set(ownerA).set(key()).send({ userId: A.ownerId, kind: 'in', branchId: branchA, reason: 'self' }).expect(403);
    await S().post('/v1/attendance/manual').set(ownerB).set(key()).send({ userId: sami.id, kind: 'in', reason: 'cross station' }).expect(404);
    await S().post('/v1/attendance/manual').set(karim.auth).set(key()).send({ userId: sami.id, kind: 'in', reason: 'buddy' }).expect(403);
    const audit = await admin.query(`SELECT action FROM app.audit_logs WHERE tenant_id = $1 AND action LIKE 'attendance.manual%'`, [A.id]);
    expect(audit.rowCount).toBeGreaterThanOrEqual(2);
  });
});
