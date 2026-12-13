/**
 * Ai_Data_Pool.spec.ts - the company's anonymised training-data pool (admin console "Data" page):
 *   consent      the owner's donation switch needs its text; a worker's face switch is their own and needs the
 *                station to donate; switching off deletes what was not exported yet
 *   collection   only donating stations; plate photos lose EXIF; the pool row holds no station / worker / place
 *   review       ai.data only; real / fake + attack type; a face must be labelled before it is accepted
 *   export       zips in the layout the Kaggle notebooks read; exported rows survive a withdrawal
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, releaseSeedTestDevices, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-')
  && !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY;
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

/** A JPEG with an EXIF segment carrying a fake GPS marker: the pool copy must not have it. */
function jpegWithExif(fill: number) {
  const exifBody = Buffer.concat([Buffer.from('Exif\0\0GPSLatitude=29.37', 'latin1'), Buffer.alloc(40, 1)]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, exifBody.length + 2]), exifBody]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const dqt = Buffer.concat([Buffer.from([0xff, 0xdb, 0x00, 0x43, 0x00]), Buffer.alloc(64, 1)]);
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, app1, dqt, sos, Buffer.alloc(800, fill), Buffer.from([0xff, 0xd9])]);
}

describeDb('AI data pool: donation, collection, review, export', () => {
  let station: INestApplication; let platform: INestApplication; let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let storage: any; let donation: any; let db: any; let zip: any; let tenantStore: any; let totp: (s: string, n: number) => string; let step: () => number;
  let A: Test_Station; let B: Test_Station;
  let ownerA: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  let eng: Record<string, string> = {}; let sales: Record<string, string> = {};
  const staffIds: string[] = []; const stationPaths: string[] = [];
  let donorA = '';
  const S = () => request(station.getHttpServer());
  const P = () => request(platform.getHttpServer());

  async function ownerSession(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totp(st.secret, step()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  async function staffSession(roleName: string, tag: string) {
    const email = `${tag}.${RUN.toLowerCase()}@example.test`;
    const temp = `Temp-${RUN}-${tag}!9x`;
    const { rows: [role] } = await admin.query(`SELECT id FROM app.platform_roles WHERE name = $1`, [roleName]);
    const { rows: [user] } = await admin.query(
      `INSERT INTO app.platform_users (email, full_name, password_hash, status, must_change_password) VALUES ($1,$2,$3,'invited',true) RETURNING id`,
      [email, `Test ${tag}`, await argon2.hash(temp, { type: argon2.argon2id })]);
    staffIds.push(user.id);
    await admin.query(`INSERT INTO app.platform_user_roles (user_id, role_id) VALUES ($1,$2)`, [user.id, role.id]);
    const login = await P().post('/platform/v1/auth/login').send({ email, password: temp }).expect(200);
    const changed = await P().post('/platform/v1/auth/password/change').set('Authorization', `Bearer ${login.body.setupToken}`)
      .send({ currentPassword: temp, newPassword: `Staff-${RUN}-${tag}#2026x` }).expect(200);
    const setup = await P().post('/platform/v1/auth/mfa/setup').set('Authorization', `Bearer ${changed.body.setupToken}`).expect(200);
    const enabled = await P().post('/platform/v1/auth/mfa/enable').set('Authorization', `Bearer ${changed.body.setupToken}`)
      .send({ code: totp(setup.body.secret, step()) }).expect(200);
    return { Authorization: `Bearer ${enabled.body.accessToken}` };
  }

  /** Confirmed plate scans + uploaded photos, 20 minutes old (the collection waits 10 minutes for uploads). */
  async function addPlates(st: Test_Station, keys: string[]) {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [st.id]);
    const { rows } = await admin.query<{ id: string; storage_path: string }>(
      `WITH s AS (INSERT INTO app.plate_scans (tenant_id, user_id, final_key, ran_on, model_version)
                  SELECT $1, $2, k, 'device', '2.0.0-kw' FROM unnest($3::text[]) k RETURNING id, final_key)
       INSERT INTO app.plate_training_samples (tenant_id, scan_id, plate_key, predicted, ran_on, storage_path, consent_version, created_at)
       SELECT $1, s.id, s.final_key, '4-0199', 'device', 'tenants/' || $1 || '/plate_training/' || s.id || '.jpg', 'plate-training-v1', now() - interval '20 minutes' FROM s
       RETURNING id, storage_path`, [st.id, st.ownerId, keys]);
    await admin.query('COMMIT');
    for (const [i, r] of rows.entries()) { await storage.upload(r.storage_path, jpegWithExif(i + 3), 'image/jpeg'); stationPaths.push(r.storage_path); }
    return rows;
  }

  /** One check-in's face crops through the real staging code (as Attendance_Service does after a check-in). */
  async function stageFace(st: Test_Station, result: string) {
    const crop = jpegWithExif(9).toString('base64');
    const frame = { found: true, crop, yaw: 0, live_sharpness: 80, live_luma: 40, spoof_score: 0.7 };
    const analysis = { frames: [frame, { ...frame, live_sharpness: 60 }, { ...frame, yaw: 0.9 }], liveness: { outcome: 'reject', reason: null },
      versions: { face: '1.3.0-kw', liveness: '1.4.0-kw' }, thresholds: { frontalMax: 0.12 } };
    await new Promise<void>((resolve, reject) => tenantStore.run({ context: { tenantId: st.id, userId: st.ownerId, deviceId: '', roles: [], permissions: [], features: [], permVersion: 0, restricted: false } },
      () => donation.stageFaces(st.id, st.ownerId, analysis, { result, reason: 'SPOOF_SUSPECTED', faceMatched: true }, db).then(resolve, reject)));
  }

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { configurePlatformApp } = await import('../../src/Platform/Platform_Setup');
    ({ totpCode: totp, currentStep: step } = await import('../../src/Common/Security/Totp'));
    ({ tenantStore } = await import('../../src/Common/Tenant_Context/Tenant_Store'));
    zip = await import('../../src/Common/Export/Zip');
    station = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(station);
    station.useGlobalFilters(new Problem_Json_Filter());
    await station.init();
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile()).createNestApplication();
    configurePlatformApp(platform);
    await platform.init();
    crypto = station.get((await import('../../src/Common/Security/Crypto_Service')).Crypto_Service);
    storage = station.get((await import('../../src/Common/Storage/Storage_Service')).Storage_Service);
    donation = station.get((await import('../../src/Modules/Ai/Ai_Data_Donation')).Ai_Data_Donation);
    db = station.get((await import('../../src/Common/Database/Db_Client')).Db_Client);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    await storage.ensureDataBucket();
    A = await createTestStation(admin, crypto, `DPA${RUN}`, 'pro');
    B = await createTestStation(admin, crypto, `DPB${RUN}`, 'pro');
    [ownerA, ownerB] = [await ownerSession(A), await ownerSession(B)];
    eng = await staffSession('Engineering', 'deng');
    sales = await staffSession('Sales', 'dsales');
    donorA = (await admin.query(`SELECT app.ai_data_donor($1) AS d`, [A.id])).rows[0].d;
  }, 180_000);

  afterAll(async () => {
    const { rows } = await admin.query<{ storage_path: string }>(`DELETE FROM app.ai_data_samples WHERE donor = ANY($1) RETURNING storage_path`,
      [[donorA, (await admin.query(`SELECT app.ai_data_donor($1) AS d`, [B.id])).rows[0].d]]).catch(() => ({ rows: [] as { storage_path: string }[] }));
    await storage?.removeData(rows.map((r) => r.storage_path)).catch(() => undefined);
    await storage?.remove(stationPaths).catch(() => undefined);
    for (const st of [A, B]) if (st) await eraseTestStation(admin, st.id).catch((e) => console.warn('erase', e.message));
    for (const id of staffIds) {
      await admin.query(`DELETE FROM app.platform_refresh_tokens WHERE user_id = $1`, [id]).catch(() => undefined);
      await admin.query(`DELETE FROM app.platform_users WHERE id = $1`, [id]).catch(() => undefined);
    }
    await admin.query(`DELETE FROM app.platform_login_attempts WHERE email LIKE $1`, [`%.${RUN.toLowerCase()}@example.test`]).catch(() => undefined);
    await releaseSeedTestDevices(admin).catch(() => undefined);
    await admin?.end();
    await station?.close();
    await platform?.close();
  });

  it('donation and the worker\'s face switch each need their own text; a worker cannot opt in when the station does not donate', async () => {
    await S().put('/v1/station/ai-consent').set(ownerA).send({ plateTraining: true, acceptText: 'plate-training-v1', dataDonation: true }).expect(400)
      .expect((r) => expect(r.body.code).toBe('CONSENT_TEXT_REQUIRED'));
    const c = await S().put('/v1/station/ai-consent').set(ownerA)
      .send({ plateTraining: true, acceptText: 'plate-training-v1', dataDonation: true, acceptDonationText: 'ai-data-v1' }).expect(200);
    expect(c.body).toMatchObject({ plateTraining: true, dataDonation: true, donationTextVersion: 'ai-data-v1' });
    await S().put('/v1/attendance/face-data-consent').set(ownerA).send({ granted: true }).expect(400);
    const f = await S().put('/v1/attendance/face-data-consent').set(ownerA).send({ granted: true, acceptText: 'face-data-v1' }).expect(200);
    expect(f.body).toMatchObject({ granted: true, stationDonates: true });
    await S().put('/v1/attendance/face-data-consent').set(ownerB).send({ granted: true, acceptText: 'face-data-v1' }).expect(409)
      .expect((r) => expect(r.body.code).toBe('STATION_NOT_DONATING'));
    // station B shares plates for its own model but does NOT donate: its photos must never reach the pool
    await S().put('/v1/station/ai-consent').set(ownerB).send({ plateTraining: true, acceptText: 'plate-training-v1' }).expect(200);
  });

  it('collects only donated data, strips photo metadata and keeps no station, worker or place', async () => {
    await addPlates(A, ['1-99', '15-4567']);
    await addPlates(B, ['7-30562']);
    await stageFace(A, 'rejected');
    await P().post('/platform/v1/data/collect').set(sales).expect(403);
    const r = await P().post('/platform/v1/data/collect').set(eng).expect(200);
    expect(r.body.plates).toBeGreaterThanOrEqual(2);
    expect(r.body.faces).toBeGreaterThanOrEqual(2);         // two sharpest frontal crops, the turned one is skipped

    const { rows } = await admin.query(`SELECT * FROM app.ai_data_samples WHERE donor = $1 ORDER BY kind, created_at`, [donorA]);
    expect(rows.filter((x) => x.kind === 'plate').map((x) => x.label.plateKey).sort()).toEqual(['1-99', '15-4567']);
    expect(rows.filter((x) => x.kind === 'liveness')).toHaveLength(2);
    const flat = JSON.stringify(rows);
    for (const secret of [A.id, A.ownerId, A.code]) expect(flat).not.toContain(secret);
    expect(rows.every((x) => !x.storage_path.includes(A.id))).toBe(true);
    const plate = rows.find((x) => x.kind === 'plate');
    expect(plate.label).toMatchObject({ predicted: '4-0199', corrected: true, ranOn: 'device' });
    expect(['day', 'night']).toContain(plate.conditions.time);
    const face = rows.find((x) => x.kind === 'liveness');
    expect(face.label).toMatchObject({ live: 'unknown', result: 'rejected' });
    expect(face.conditions.light).toBe('dark');
    expect(face.subject).toMatch(/^s_[0-9a-f]{24}$/);
    const pic: Buffer = (await P().get(`/platform/v1/data/samples/${plate.id}/image`).set(eng).buffer(true).expect(200)).body;
    expect(pic.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(pic.toString('latin1')).not.toContain('GPSLatitude');
    // B shares plates but does not donate: nothing of B in the pool; staging and donated marks are consumed
    const donorB = (await admin.query(`SELECT app.ai_data_donor($1) AS d`, [B.id])).rows[0].d;
    expect((await admin.query(`SELECT count(*)::int AS n FROM app.ai_data_samples WHERE donor = $1`, [donorB])).rows[0].n).toBe(0);
    await P().post('/platform/v1/data/collect').set(eng).expect(200)
      .expect(() => undefined);
    expect((await admin.query(`SELECT count(*)::int AS n FROM app.ai_data_samples WHERE donor = $1`, [donorA])).rows[0].n).toBe(4);
  });

  it('staff label faces as real or fake, fix plates, and only labelled faces can be accepted', async () => {
    const list = (await P().get('/platform/v1/data/samples?kind=liveness&status=new').set(eng).expect(200)).body;
    const mine = list.filter((s: { person: string }) => s.person?.startsWith('s_'));
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(mine[0]).sort()).toEqual(['conditions', 'createdAt', 'exported', 'id', 'kind', 'label', 'month', 'person', 'status']);
    await P().patch(`/platform/v1/data/samples/${mine[0].id}`).set(eng).send({ status: 'accepted' }).expect(422)
      .expect((r) => expect(r.body.code).toBe('LABEL_REQUIRED'));
    const spoof = await P().patch(`/platform/v1/data/samples/${mine[0].id}`).set(eng).send({ live: 'spoof', attack: 'screen', status: 'accepted' }).expect(200);
    expect(spoof.body.label).toMatchObject({ live: 'spoof', attack: 'screen' });
    await P().patch(`/platform/v1/data/samples/${mine[1].id}`).set(eng).send({ live: 'live', status: 'accepted' }).expect(200);
    await P().patch(`/platform/v1/data/samples/${mine[1].id}`).set(sales).send({ status: 'rejected' }).expect(403);

    const plates = (await admin.query(`SELECT id, label FROM app.ai_data_samples WHERE donor = $1 AND kind = 'plate' ORDER BY created_at`, [donorA])).rows;
    await P().patch(`/platform/v1/data/samples/${plates[0].id}`).set(eng).send({ plateKey: 'bad key' }).expect(400);
    await P().patch(`/platform/v1/data/samples/${plates[0].id}`).set(eng).send({ live: 'live' }).expect(400);
    const fixed = await P().patch(`/platform/v1/data/samples/${plates[0].id}`).set(eng).send({ plateKey: '1-99', status: 'accepted' }).expect(200);
    expect(fixed.body.label.plateKey).toBe('1-99');
    const s = (await P().get('/platform/v1/data/summary').set(eng).expect(200)).body;
    expect(s.liveness.spoof).toBeGreaterThanOrEqual(1);
    expect(s.plate.accepted).toBeGreaterThanOrEqual(1);
  });

  it('downloads accepted data in the notebook layouts; a withdrawal keeps exported rows and deletes the rest', async () => {
    const binary = (res: request.Response, cb: (e: Error | null, b: Buffer) => void) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    };
    const limits = { maxEntries: 20000, maxEntryBytes: 5_000_000, maxTotalBytes: 200_000_000, subfolders: true };
    const pz = await P().get('/platform/v1/data/export?kind=plate&scope=all').set(eng).buffer(true).parse(binary).expect(200);
    const pf: Map<string, Buffer> = zip.unzip(pz.body, limits);
    expect([...pf.keys()].some((n) => /^images\/1-99__[0-9a-f-]{36}\.jpg$/.test(n))).toBe(true);
    expect(pf.get('index.csv')!.toString()).toContain('image,key,station,ran_on,predicted,time');
    expect(JSON.parse(pf.get('DATASHEET.json')!.toString()).notebook).toContain('KUWAIT_REAL_DIR');
    const lz = await P().get('/platform/v1/data/export?kind=liveness&scope=all').set(eng).buffer(true).parse(binary).expect(200);
    // file names straight from the zip's central directory (the app's unzip allows only one folder level)
    const names: string[] = [];
    for (let i = 0; i + 46 <= lz.body.length; i++) {
      if (lz.body.readUInt32LE(i) !== 0x02014b50) continue;
      const len = lz.body.readUInt16LE(i + 28);
      names.push(lz.body.subarray(i + 46, i + 46 + len).toString('utf8'));
      i += 45 + len;
    }
    expect(names.some((n: string) => /^s_[0-9a-f]{24}\/spoof\/screen\/[0-9a-f-]{36}\.jpg$/.test(n))).toBe(true);
    expect(names.some((n: string) => /^s_[0-9a-f]{24}\/live\/[0-9a-f-]{36}\.jpg$/.test(n))).toBe(true);

    // the worker withdraws: their not-exported crops go; then the owner stops donating: the rest goes too
    await stageFace(A, 'accepted');
    expect((await admin.query(`SELECT count(*)::int AS n FROM app.face_data_staging WHERE tenant_id = $1`, [A.id])).rows[0].n).toBe(2);
    await S().put('/v1/attendance/face-data-consent').set(ownerA).send({ granted: false }).expect(200);
    expect((await admin.query(`SELECT count(*)::int AS n FROM app.face_data_staging WHERE tenant_id = $1`, [A.id])).rows[0].n).toBe(0);
    const before = (await admin.query(`SELECT count(*)::int AS n FROM app.ai_data_samples WHERE donor = $1 AND exported_at IS NOT NULL`, [donorA])).rows[0].n;
    expect(before).toBeGreaterThanOrEqual(3);
    await S().put('/v1/station/ai-consent').set(ownerA).send({ plateTraining: true, dataDonation: false }).expect(200)
      .expect((r) => expect(r.body.dataDonation).toBe(false));
    const left = (await admin.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE exported_at IS NULL)::int AS open FROM app.ai_data_samples WHERE donor = $1`, [donorA])).rows[0];
    expect(left).toEqual({ n: before, open: 0 });
    // the station's own audit log has the switches, the company's has the collection and the download
    const audit = await admin.query(`SELECT action FROM app.platform_audit_logs WHERE action LIKE 'ai.data.%' AND at > now() - interval '10 minutes'`);
    expect(audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['ai.data.collect', 'ai.data.review', 'ai.data.export']));
  });
});
