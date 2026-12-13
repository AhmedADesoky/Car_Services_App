/**
 * Station_Ai.spec.ts - Phase 9 gate (per-station plate model, server reader only):
 *   request      consent + plan + 300 new photos + interval + one open job; snapshot with a fixed 80/10/10 split
 *   company side ai.training only; jobs list has no plates; the bundle holds ONE station's photos + labels; package
 *                checks (files, station/job match, ONNX, metrics); eligibility computed by the server; owner notified
 *   owner        "Use it" only for an eligible candidate; "Not now"; one-tap rollback (previous, then platform)
 *   routing      the server reader sends X-Model-Version = the station's active model; the internal package endpoint
 *                needs the inference key and never serves another station's model
 *   monitoring   accuracy per model version; a 5-point weekly drop notifies the owner
 *   isolation    station B never sees or touches station A's jobs / models; consent off cancels and withdraws
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, releaseSeedTestDevices, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-')
  && !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY;
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7), Buffer.from([0xff, 0xd9])]);

describeDb('Phase 9: the station\'s own plate model', () => {
  let station: INestApplication; let platform: INestApplication; let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let relay: any; let storage: any; let ai: any; let db: any; let zip: any; let totp: (s: string, n: number) => string; let step: () => number;
  let A: Test_Station; let B: Test_Station; let C: Test_Station;
  let ownerA: Record<string, string> = {}; let ownerB: Record<string, string> = {}; let ownerC: Record<string, string> = {};
  let eng: Record<string, string> = {}; let sales: Record<string, string> = {};
  const staffIds: string[] = [];
  const photoPaths: string[] = []; const modelPaths: string[] = [];
  let job1 = ''; let job2 = ''; let modelT1 = ''; let modelT2 = '';
  const S = () => request(station.getHttpServer());
  const P = () => request(platform.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  const consentText = 'plate-training-v1';
  let plateNo = 10000;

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

  /** n confirmed scans + training samples straight into the tables (the phone upload flow is tested in phase 4). */
  async function addSamples(st: Test_Station, n: number, uploadPhotos = 0) {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [st.id]);
    const { rows } = await admin.query<{ id: string; storage_path: string }>(
      `WITH s AS (INSERT INTO app.plate_scans (tenant_id, user_id, final_key, ran_on, model_version)
                  SELECT $1, $2, '1-' || (g + $4), 'device', '2.1.0-kw' FROM generate_series(1, $3) g RETURNING id, final_key)
       INSERT INTO app.plate_training_samples (tenant_id, scan_id, plate_key, ran_on, storage_path, consent_version)
       SELECT $1, s.id, s.final_key, 'device', 'tenants/' || $1 || '/plate_training/' || s.id || '.jpg', 'plate-training-v1' FROM s
       RETURNING id, storage_path`, [st.id, st.ownerId, n, plateNo]);
    await admin.query('COMMIT');
    plateNo += n;
    for (const r of rows.slice(0, uploadPhotos)) {
      await storage.upload(r.storage_path, JPEG, 'image/jpeg');
      photoPaths.push(r.storage_path);
    }
    return rows;
  }

  function pkg(st: Test_Station, jobId: string, version: string, baseVersion: string, metrics: object, extra: Record<string, Buffer> = {}, card: object = {}) {
    const onnx = Buffer.concat([Buffer.from([0x08, 0x08]), Buffer.alloc(150_000, version.length)]);
    const files = {
      'plate_line_reader.onnx': onnx,
      'vocab.json': Buffer.from(JSON.stringify({ blank: 0, vocab: ['<blank>', ...'0123456789-'] })),
      'model_card.json': Buffer.from(JSON.stringify({ kind: 'plate', tenantId: st.id, jobId, version, baseVersion, ...card })),
      'metrics.json': Buffer.from(JSON.stringify(metrics)),
      ...extra,
    };
    return zip.zipFiles(Object.entries(files).map(([name, data]) => ({ name, data })));
  }
  const good = { station_test: { n: 40, base_exact: 0.7, new_exact: 0.85 }, platform_test: { n: 50, base_exact: 0.66, new_exact: 0.664 } };
  const worse = { station_test: { n: 40, base_exact: 0.85, new_exact: 0.9 }, platform_test: { n: 50, base_exact: 0.66, new_exact: 0.6 } };

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { configurePlatformApp } = await import('../../src/Platform/Platform_Setup');
    ({ totpCode: totp, currentStep: step } = await import('../../src/Common/Security/Totp'));
    zip = await import('../../src/Common/Export/Zip');
    station = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(station);
    station.useGlobalFilters(new Problem_Json_Filter());
    await station.init();
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile()).createNestApplication();
    configurePlatformApp(platform);
    await platform.init();
    crypto = station.get((await import('../../src/Common/Security/Crypto_Service')).Crypto_Service);
    relay = station.get((await import('../../src/Common/Outbox/Outbox')).Outbox_Relay);
    storage = station.get((await import('../../src/Common/Storage/Storage_Service')).Storage_Service);
    ai = station.get((await import('../../src/Modules/Ai/Station_Ai')).Station_Ai);
    db = station.get((await import('../../src/Common/Database/Db_Client')).Db_Client);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `P9A${RUN}`, 'pro');
    B = await createTestStation(admin, crypto, `P9B${RUN}`, 'pro');
    C = await createTestStation(admin, crypto, `P9C${RUN}`, 'basic');
    [ownerA, ownerB, ownerC] = [await ownerSession(A), await ownerSession(B), await ownerSession(C)];
    eng = await staffSession('Engineering', 'eng');
    sales = await staffSession('Sales', 'sales');
  }, 180_000);

  afterAll(async () => {
    await storage?.remove(photoPaths).catch(() => undefined);
    await storage?.removeModelFiles(modelPaths).catch(() => undefined);
    for (const st of [A, B, C]) if (st) await eraseTestStation(admin, st.id).catch((e) => console.warn('erase', e.message));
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

  it('refuses training without consent, without the plan, with too few photos, and without an Idempotency-Key', async () => {
    let s = (await S().get('/v1/station/ai').set(ownerA).expect(200)).body;
    expect(s.canRequest).toBe(false);
    expect(s.blockers).toEqual(expect.arrayContaining(['CONSENT_OFF', 'NOT_ENOUGH_SAMPLES']));
    expect(s.activeVersion).toBeNull();
    await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(409).expect((r) => expect(r.body.code).toBe('CONSENT_OFF'));
    await S().put('/v1/station/ai-consent').set(ownerA).send({ plateTraining: true, acceptText: consentText }).expect(200);
    await addSamples(A, 120);
    await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(409).expect((r) => expect(r.body.code).toBe('NOT_ENOUGH_SAMPLES'));
    // basic plan: no own model, whatever the photo count
    await S().put('/v1/station/ai-consent').set(ownerC).send({ plateTraining: true, acceptText: consentText }).expect(200);
    await addSamples(C, 300);
    s = (await S().get('/v1/station/ai').set(ownerC).expect(200)).body;
    expect(s.fineTune).toBeNull();
    await S().post('/v1/station/ai/training').set(ownerC).set(key()).expect(402).expect((r) => expect(r.body.code).toBe('PLAN_NO_FINE_TUNE'));
    await S().post('/v1/station/ai/training').set(ownerA).expect(400).expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED'));
  });

  it('snapshots the new photos into one job with a fixed 80/10/10 split; one open job at a time', async () => {
    await addSamples(A, 200, 6);
    const r = await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(201);
    const job = r.body.openJob;
    job1 = job.id;
    expect(job.status).toBe('queued');
    expect(job.samples).toBe(320);
    expect(job.split.train + job.split.val + job.split.test).toBe(320);
    expect(job.split.train).toBeGreaterThan(220);                         // ~80 %
    expect(job.split.test).toBeGreaterThan(10);
    expect(job.baseVersion).toBe('2.1.0-kw');
    expect(r.body.samples.new).toBe(0);
    await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(409).expect((x) => expect(x.body.code).toBe('JOB_OPEN'));
    // the split of a photo never changes
    const { rows } = await admin.query(`SELECT id, split FROM app.plate_training_samples WHERE tenant_id = $1 LIMIT 5`, [A.id]);
    const again = await admin.query(`SELECT id, split FROM app.plate_training_samples WHERE id = ANY($1::uuid[])`, [rows.map((x) => x.id)]);
    expect(new Map(again.rows.map((x) => [x.id, x.split]))).toEqual(new Map(rows.map((x) => [x.id, x.split])));
    // station B sees nothing of it
    const b = (await S().get('/v1/station/ai').set(ownerB).expect(200)).body;
    expect(b.jobs).toHaveLength(0);
    await S().post(`/v1/station/ai/training/${job1}/cancel`).set(ownerB).expect(404);
  });

  it('company side: ai.training only, metadata-only list, one station\'s bundle', async () => {
    await P().get('/platform/v1/training/jobs').set(sales).expect(403);
    const list = await P().get('/platform/v1/training/jobs').set(eng).expect(200);
    const mine = list.body.find((j: { id: string }) => j.id === job1);
    expect(mine).toMatchObject({ tenant_id: A.id, status: 'queued', samples: 320 });
    expect(JSON.stringify(list.body)).not.toMatch(/"1-1\d{4}"/);         // no plate numbers in the list
    await P().get(`/platform/v1/training/jobs/${B.id}/${job1}/bundle`).set(eng).expect(404);   // wrong station for the job
    await P().get(`/platform/v1/training/jobs/${A.id}/${job1}/bundle`).set(sales).expect(403);

    const res = await P().get(`/platform/v1/training/jobs/${A.id}/${job1}/bundle`).set(eng)
      .buffer(true).parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); })
      .expect(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const files: Map<string, Buffer> = zip.unzip(res.body, { maxEntries: 1000, maxEntryBytes: 10_000_000, maxTotalBytes: 100_000_000, subfolders: true });
    // a single "images/" top folder is NOT stripped here because labels.csv / job.json sit at the root
    const job = JSON.parse(files.get('job.json')!.toString());
    expect(job).toMatchObject({ format: 'garageos-plate-bundle-1', tenantId: A.id, jobId: job1, baseVersion: '2.1.0-kw' });
    const labels = files.get('labels.csv')!.toString().trim().split('\n');
    expect(labels[0]).toBe('file,plate_key,split');
    expect(labels).toHaveLength(7);                                       // the 6 uploaded photos (missing uploads skipped)
    for (const line of labels.slice(1)) expect(line).toMatch(/^images\/[0-9a-f-]{36}\.jpg,1-\d+,(train|val|test)$/);
  });

  it('marks the job exported and the shipped photos exported (they are no longer deleted on consent off)', async () => {
    const { rows: [j] } = await admin.query(`SELECT status, exported_at, exported_by FROM app.ai_training_jobs WHERE id = $1`, [job1]);
    expect(j.status).toBe('exported');
    expect(j.exported_by).toBe(staffIds[0]);
    const { rows: [c] } = await admin.query(`SELECT count(*) FILTER (WHERE exported_at IS NOT NULL)::int AS n FROM app.plate_training_samples WHERE job_id = $1`, [job1]);
    expect(c.n).toBe(6);
    const { rows: audit } = await admin.query(`SELECT action FROM app.platform_audit_logs WHERE target_id = $1`, [job1]);
    expect(audit.map((a) => a.action)).toContain('ai.training.bundle');
    // the owner cannot cancel a job that has started
    await S().post(`/v1/station/ai/training/${job1}/cancel`).set(ownerA).expect(409).expect((r) => expect(r.body.code).toBe('JOB_STARTED'));
  });

  it('checks the package: files, station + job, ONNX, size', async () => {
    const up = (body: Buffer) => P().post(`/platform/v1/training/jobs/${A.id}/${job1}/package`).set(eng).set('Content-Type', 'application/zip').send(body);
    await up(Buffer.from('not a zip')).expect(422).expect((r) => expect(r.body.code).toBe('PACKAGE_INVALID'));
    await up(pkg(B, job1, 'T1', '2.1.0-kw', good)).expect(422).expect((r) => expect(r.body.code).toBe('PACKAGE_MISMATCH'));
    await up(pkg(A, job1, 'T1', '2.1.0-kw', good, { 'evil.sh': Buffer.from('x') })).expect(422).expect((r) => expect(r.body.code).toBe('PACKAGE_FILES'));
    await up(pkg(A, job1, 'T1', '9.9.9', good)).expect(422).expect((r) => expect(r.body.code).toBe('PACKAGE_BASE'));
    const bad = zip.zipFiles([{ name: 'plate_line_reader.onnx', data: Buffer.from('tiny') }, { name: 'vocab.json', data: Buffer.from('{}') },
      { name: 'model_card.json', data: Buffer.from(JSON.stringify({ kind: 'plate', tenantId: A.id, jobId: job1, version: 'T1', baseVersion: '2.1.0-kw' })) },
      { name: 'metrics.json', data: Buffer.from(JSON.stringify(good)) }]);
    await up(bad).expect(422).expect((r) => expect(r.body.code).toBe('PACKAGE_ONNX'));
    await P().post(`/platform/v1/training/jobs/${A.id}/${job1}/package`).set(sales).set('Content-Type', 'application/zip').send(pkg(A, job1, 'T1', '2.1.0-kw', good)).expect(403);
  });

  it('registers an eligible candidate, notifies the owner, and the owner switches to it', async () => {
    const r = await P().post(`/platform/v1/training/jobs/${A.id}/${job1}/package`).set(eng).set('Content-Type', 'application/zip')
      .send(pkg(A, job1, 'T1', '2.1.0-kw', good, { 'plate_line_reader.pt': Buffer.alloc(2000, 1) })).expect(201);
    expect(r.body).toMatchObject({ version: 'T1', eligible: true, reasons: [] });
    modelT1 = r.body.modelId;
    modelPaths.push(...r.body.files.map((f: { name: string }) => `tenants/${A.id}/models/plate/T1/${f.name}`));
    // the station API delivers the notification (outbox from the company side)
    await relay.drainOnce(20, A.id);
    const inbox = (await S().get('/v1/notifications').set(ownerA).expect(200)).body;
    expect((inbox.items ?? inbox).some((n: { kind: string }) => n.kind === 'ai.model_ready')).toBe(true);

    let s = (await S().get('/v1/station/ai').set(ownerA).expect(200)).body;
    const cand = s.models.find((m: { id: string }) => m.id === modelT1);
    expect(cand).toMatchObject({ status: 'candidate', eligible: true, version: 'T1' });
    expect(cand.metrics.station_test.new_exact).toBe(0.85);
    expect(s.jobs.find((j: { id: string }) => j.id === job1).status).toBe('succeeded');
    await S().post(`/v1/station/ai/models/${modelT1}/promote`).set(ownerB).expect(404);           // another station
    s = (await S().post(`/v1/station/ai/models/${modelT1}/promote`).set(ownerA).expect(200)).body;
    expect(s.activeVersion).toBe('T1');
    await S().post(`/v1/station/ai/models/${modelT1}/promote`).set(ownerA).expect(409);
  });

  it('routes the server reader to the station model and serves its package only with the inference key', async () => {
    const config = station.get((await import('../../src/Common/Config/App_Config')).APP_CONFIG);
    if (config.INFERENCE_URL && config.INFERENCE_KEY) {
      const real = global.fetch;
      let sent: Record<string, string> = {};
      const spy = jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        if (String(url).startsWith(config.INFERENCE_URL)) {
          sent = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
          return new Response(JSON.stringify({ found: true, plateKey: '1-12345', confidence: 0.97, modelVersion: 'T1', ms: 5 }), { status: 200 });
        }
        return real(url, init);
      });
      try {
        await S().post('/v1/plates/recognize').set(ownerA).attach('image', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(200);
        expect(sent['x-model-version']).toBe('T1');
        expect(sent['x-tenant-id']).toBe(A.id);
        await S().post('/v1/plates/recognize').set(ownerB).attach('image', JPEG, { filename: 'p.jpg', contentType: 'image/jpeg' }).expect(200);
        expect(sent['x-model-version']).toBeUndefined();                    // B has no model of its own
      } finally {
        spy.mockRestore();
      }
    }
    await S().get(`/v1/internal/ai/plate/${A.id}/T1`).expect(401);
    await S().get(`/v1/internal/ai/plate/${A.id}/T1`).set('x-inference-key', 'x'.repeat(40)).expect(401);
    if (!config.INFERENCE_KEY) return;
    await S().get(`/v1/internal/ai/plate/${B.id}/T1`).set('x-inference-key', config.INFERENCE_KEY).expect(404);
    const m = await S().get(`/v1/internal/ai/plate/${A.id}/T1`).set('x-inference-key', config.INFERENCE_KEY).expect(200);
    expect(m.body.files.map((f: { name: string }) => f.name).sort()).toEqual(['metrics.json', 'model_card.json', 'plate_line_reader.onnx', 'vocab.json']);
    const onnx = m.body.files.find((f: { name: string }) => f.name === 'plate_line_reader.onnx');
    const bytes = Buffer.from(await (await fetch(onnx.url)).arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(onnx.sha256);
  });

  it('a second job starts from the station model; a worse model cannot be used; previous + rollback', async () => {
    await addSamples(A, 300, 2);
    await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(409).expect((r) => expect(r.body.code).toBe('TOO_SOON'));
    await admin.query(`UPDATE app.ai_training_jobs SET created_at = now() - interval '91 days' WHERE id = $1`, [job1]);
    const r = await S().post('/v1/station/ai/training').set(ownerA).set(key()).expect(201);
    job2 = r.body.openJob.id;
    expect(r.body.openJob.baseVersion).toBe('T1');
    await P().get(`/platform/v1/training/jobs/${A.id}/${job2}/bundle`).set(eng).expect(200);
    const up = await P().post(`/platform/v1/training/jobs/${A.id}/${job2}/package`).set(eng).set('Content-Type', 'application/zip')
      .send(pkg(A, job2, 'T2', 'T1', worse)).expect(201);
    expect(up.body.eligible).toBe(false);
    expect(up.body.reasons).toContain('PLATFORM_REGRESSION');
    modelT2 = up.body.modelId;
    modelPaths.push(...up.body.files.map((f: { name: string }) => `tenants/${A.id}/models/plate/T2/${f.name}`));
    await S().post(`/v1/station/ai/models/${modelT2}/promote`).set(ownerA).expect(409).expect((x) => expect(x.body.code).toBe('NOT_ELIGIBLE'));
    await S().post(`/v1/station/ai/models/${modelT2}/reject`).set(ownerA).expect(200);

    // an eligible T3 (registered directly) -> T3 active, T1 previous; rollback -> T1; rollback -> platform
    await admin.query(
      `INSERT INTO app.tenant_ai_models (tenant_id, version, base_version, job_id, status, eligible, metrics, files, storage_prefix)
       VALUES ($1,'T3','T1',$2,'candidate',true,$3,'[]',$4)`, [A.id, job2, JSON.stringify(good), `tenants/${A.id}/models/plate/T3/`]);
    const t3 = (await S().get('/v1/station/ai').set(ownerA).expect(200)).body.models.find((m: { version: string }) => m.version === 'T3');
    let s = (await S().post(`/v1/station/ai/models/${t3.id}/promote`).set(ownerA).expect(200)).body;
    expect(s.activeVersion).toBe('T3');
    expect(s.models.find((m: { version: string }) => m.version === 'T1').status).toBe('previous');
    s = (await S().post('/v1/station/ai/rollback').set(ownerA).expect(200)).body;
    expect(s.activeVersion).toBe('T1');
    s = (await S().post('/v1/station/ai/rollback').set(ownerA).expect(200)).body;
    expect(s.activeVersion).toBeNull();
    await S().post('/v1/station/ai/rollback').set(ownerA).expect(409).expect((x) => expect(x.body.code).toBe('NOTHING_TO_ROLL_BACK'));
    const { rows } = await admin.query(`SELECT action FROM app.audit_logs WHERE tenant_id = $1 AND action LIKE 'ai.%'`, [A.id]);
    expect(rows.map((x) => x.action)).toEqual(expect.arrayContaining(['ai.training.requested', 'ai.model.promoted', 'ai.model.rejected', 'ai.model.rolled_back']));
  });

  it('accuracy per model version, and a 5-point weekly drop notifies the owner', async () => {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [A.id]);
    await admin.query(
      `INSERT INTO app.plate_scans (tenant_id, user_id, final_key, ran_on, model_version, was_corrected, created_at)
       SELECT $1, $2, '2-' || g, 'server', 'MON1', g <= 2, now() - interval '15 days' FROM generate_series(1, 50) g`, [A.id, A.ownerId]);
    await admin.query(
      `INSERT INTO app.plate_scans (tenant_id, user_id, final_key, ran_on, model_version, was_corrected, created_at)
       SELECT $1, $2, '3-' || g, 'server', 'MON1', g <= 12, now() - interval '2 days' FROM generate_series(1, 50) g`, [A.id, A.ownerId]);
    await admin.query('COMMIT');
    const out = await db.withTenant(A.id, (c: unknown) => ai.monitor(c, A.id, 'MON1', true));
    expect(out.before).toBeCloseTo(0.96, 2);
    expect(out.recent).toBeCloseTo(0.76, 2);
    const inbox = (await S().get('/v1/notifications').set(ownerA).expect(200)).body;
    expect((inbox.items ?? inbox).some((n: { kind: string }) => n.kind === 'ai.accuracy_drop')).toBe(true);
    // once a day: a second check does not notify again
    await db.withTenant(A.id, (c: unknown) => ai.monitor(c, A.id, 'MON1', true));
    const { rows: [n] } = await admin.query(`SELECT count(*)::int AS n FROM app.notifications WHERE tenant_id = $1 AND kind = 'ai.accuracy_drop'`, [A.id]);
    expect(n.n).toBe(1);
    const s = (await S().get('/v1/station/ai').set(ownerA).expect(200)).body;
    expect(s.accuracy.byVersion.find((v: { version: string }) => v.version === 'MON1')).toMatchObject({ scans: 100, accuracy: 0.86 });
  });

  it('consent off cancels a queued job and withdraws the photos not shipped yet', async () => {
    await S().put('/v1/station/ai-consent').set(ownerB).send({ plateTraining: true, acceptText: consentText }).expect(200);
    await addSamples(B, 300);
    const j = (await S().post('/v1/station/ai/training').set(ownerB).set(key()).expect(201)).body.openJob;
    await S().put('/v1/station/ai-consent').set(ownerB).send({ plateTraining: false }).expect(200);
    const { rows: [job] } = await admin.query(`SELECT status FROM app.ai_training_jobs WHERE id = $1`, [j.id]);
    expect(job.status).toBe('cancelled');
    const { rows: [c] } = await admin.query(`SELECT count(*) FILTER (WHERE withdrawn_at IS NULL)::int AS live FROM app.plate_training_samples WHERE tenant_id = $1`, [B.id]);
    expect(c.live).toBe(0);
    await P().get(`/platform/v1/training/jobs/${B.id}/${j.id}/bundle`).set(eng).expect(409);
    // the owner of B never sees A's models, and the server never serves them to B
    const s = (await S().get('/v1/station/ai').set(ownerB).expect(200)).body;
    expect(s.models).toHaveLength(0);
    expect(s.blockers).toContain('CONSENT_OFF');
  });
});
