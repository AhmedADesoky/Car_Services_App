/**
 * Order_Files.spec.ts - Phase 4 completion:
 *   uploads: signed URLs only (one path, no overwrite), 5 MB + type allow-list enforced by the API AND by storage, the
 *            stored object is checked again on confirm, downloads are short-lived signed URLs, another station: 404
 *   pilot plate photos: only with the owner's consent (text version), only workers' confirmed scans, consent off deletes
 *            the photos not exported yet
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY;
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 7)]);

describeDb('Phase 4: order photos / voice notes + consented plate photos', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let storage: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  let orderId = '';
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  const put = (url: string, body: Buffer, type: string) => fetch(url, { method: 'PUT', headers: { 'content-type': type }, body: new Uint8Array(body) });

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    const { Storage_Service } = await import('../../src/Common/Storage/Storage_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    storage = app.get(Storage_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `F4A${RUN}`);
    B = await createTestStation(admin, crypto, `F4B${RUN}`);
    owner = await sessionFor(A);
    ownerB = await sessionFor(B);
    await S().post('/v1/branches').set(owner).send({ name: 'Shuwaikh', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201);
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '12-34567' }).expect(201);
    orderId = (await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, items: [] }).expect(201)).body.id;
  }, 120_000);

  afterAll(async () => {
    if (admin) {
      for (const s of [A, B].filter(Boolean)) {
        const files = await admin.query<{ p: string }>(
          `SELECT storage_path AS p FROM app.order_attachments WHERE tenant_id = $1 UNION SELECT storage_path FROM app.plate_training_samples WHERE tenant_id = $1`, [s.id]);
        await storage.remove(files.rows.map((r) => r.p)).catch(() => undefined);
        await eraseTestStation(admin, s.id).catch(() => admin.query('ROLLBACK'));
      }
      await admin.end();
    }
    await app?.close();
  }, 120_000);

  async function sessionFor(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  let photoId = '';

  it('photo: reserve -> PUT to the signed URL -> confirm -> listed with a short-lived download URL', async () => {
    const start = await S().post(`/v1/orders/${orderId}/attachments`).set(owner).send({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: JPEG.length }).expect(201);
    photoId = start.body.id;
    expect(start.body.uploadUrl).toMatch(/\/storage\/v1\/object\/upload\/sign\/station-files\/tenants\//);
    expect(start.body.uploadUrl).toContain(`tenants/${A.id}/orders/${orderId}/`);       // the path comes from the server, never the phone
    expect((await S().post(`/v1/orders/${orderId}/attachments/${photoId}/confirm`).set(owner).expect(409)).body.code).toBe('FILE_NOT_UPLOADED');
    expect((await put(start.body.uploadUrl, JPEG, 'image/jpeg')).status).toBe(200);
    expect((await put(start.body.uploadUrl, JPEG, 'image/jpeg')).status).toBe(400);     // a signed URL cannot overwrite
    const ok = await S().post(`/v1/orders/${orderId}/attachments/${photoId}/confirm`).set(owner).expect(200);
    expect(ok.body).toMatchObject({ kind: 'photo', status: 'ready', sizeBytes: JPEG.length });
    const list = (await S().get(`/v1/orders/${orderId}/attachments`).set(owner).expect(200)).body;
    expect(list).toHaveLength(1);
    const dl = await fetch(list[0].url);
    expect(dl.status).toBe(200);
    expect(Buffer.from(await dl.arrayBuffer()).equals(JPEG)).toBe(true);
    expect(list[0].url).toMatch(/token=/);
  });

  it('refused: wrong type, > 5 MB (API and storage), a different file than announced; voice notes allowed', async () => {
    const start = (body: object) => S().post(`/v1/orders/${orderId}/attachments`).set(owner).send(body);
    expect((await start({ kind: 'photo', contentType: 'application/pdf', sizeBytes: 100 }).expect(415)).body.code).toBe('FILE_TYPE');
    expect((await start({ kind: 'voice', contentType: 'image/jpeg', sizeBytes: 100 }).expect(415)).body.code).toBe('FILE_TYPE');
    expect((await start({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 6 * 1024 * 1024 }).expect(413)).body.code).toBe('FILE_TOO_LARGE');
    const lie = await start({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 100 }).expect(201);
    expect((await put(lie.body.uploadUrl, Buffer.alloc(6 * 1024 * 1024), 'image/jpeg')).status).toBe(400);   // storage refuses > 5 MB
    expect((await put(lie.body.uploadUrl, Buffer.from('<script>alert(1)</script>'), 'text/html')).status).toBe(400);
    expect((await put(lie.body.uploadUrl, Buffer.alloc(1000), 'image/png')).status).toBe(200);           // allowed type, but not what was announced
    expect((await S().post(`/v1/orders/${orderId}/attachments/${lie.body.id}/confirm`).set(owner).expect(422)).body.code).toBe('FILE_REJECTED');
    const voice = await start({ kind: 'voice', contentType: 'audio/mp4', sizeBytes: 3000, durationMs: 4200 }).expect(201);
    expect((await put(voice.body.uploadUrl, Buffer.alloc(3000, 1), 'audio/mp4')).status).toBe(200);
    expect((await S().post(`/v1/orders/${orderId}/attachments/${voice.body.id}/confirm`).set(owner).expect(200)).body).toMatchObject({ kind: 'voice', durationMs: 4200 });
    expect((await S().get(`/v1/orders/${orderId}/attachments`).set(owner).expect(200)).body).toHaveLength(2);
  });

  it('IDOR: another station gets 404; delete removes the file from storage', async () => {
    expect((await S().post(`/v1/orders/${orderId}/attachments`).set(ownerB).send({ kind: 'photo', contentType: 'image/jpeg', sizeBytes: 10 })).status).toBe(404);
    expect((await S().get(`/v1/orders/${orderId}/attachments`).set(ownerB)).status).toBe(404);
    expect((await S().post(`/v1/orders/${orderId}/attachments/${photoId}/confirm`).set(ownerB)).status).toBe(404);
    expect((await S().delete(`/v1/orders/${orderId}/attachments/${photoId}`).set(ownerB)).status).toBe(404);
    const path = (await admin.query<{ p: string }>(`SELECT storage_path AS p FROM app.order_attachments WHERE id = $1`, [photoId])).rows[0].p;
    await S().delete(`/v1/orders/${orderId}/attachments/${photoId}`).set(owner).expect(200);
    expect(await storage.info(path)).toBeNull();
    expect((await S().get(`/v1/orders/${orderId}/attachments`).set(owner).expect(200)).body).toHaveLength(1);
  });

  it('plate photos for training: only with the owner\'s consent; consent off deletes what was not exported', async () => {
    const scan = () => S().post('/v1/plates/scans').set(owner).send({ finalText: '12-34567', predictedText: '12-34567', confidence: 0.97, ranOn: 'device', hasPhoto: true }).expect(200);
    expect((await scan()).body.trainingUpload).toBeNull();                               // no consent yet
    expect((await S().put('/v1/station/ai-consent').set(owner).send({ plateTraining: true }).expect(400)).body.code).toBe('CONSENT_TEXT_REQUIRED');
    expect((await S().put('/v1/station/ai-consent').set(owner).send({ plateTraining: true, acceptText: 'plate-training-v1' }).expect(200)).body.plateTraining).toBe(true);
    const offered = (await scan()).body.trainingUpload;
    expect(offered.uploadUrl).toContain(`tenants/${A.id}/plate_training/`);
    expect((await put(offered.uploadUrl, JPEG, 'image/jpeg')).status).toBe(200);
    const sample = (await admin.query<{ plate_key: string; storage_path: string }>(`SELECT plate_key, storage_path FROM app.plate_training_samples WHERE id = $1`, [offered.sampleId])).rows[0];
    expect(sample.plate_key).toBe('12-34567');
    expect(await storage.info(sample.storage_path)).toMatchObject({ mimetype: 'image/jpeg' });
    expect((await S().post('/v1/plates/scans').set(owner).send({ finalText: '12-34567', ranOn: 'manual' }).expect(200)).body.trainingUpload).toBeNull();   // no photo, no offer
    await S().put('/v1/station/ai-consent').set(owner).send({ plateTraining: false }).expect(200);
    expect(await storage.info(sample.storage_path)).toBeNull();
    expect((await scan()).body.trainingUpload).toBeNull();
    const audit = await admin.query(`SELECT 1 FROM app.audit_logs WHERE tenant_id = $1 AND action LIKE 'ai.plate_training.%'`, [A.id]);
    expect(audit.rowCount).toBe(2);
  });
});
