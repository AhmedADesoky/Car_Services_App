/**
 * Plate_Recognition.spec.ts - Phase 4 security + latency gate for the server plate fallback:
 *   uploads: 5 MB limit, JPEG / PNG checked by the file's first bytes (a renamed text file is refused), field required
 *   the Inference Service is private: it refuses calls without the shared key
 *   counting: a server read counts ONE scan; confirming it (ranOn "server") is not counted again; typed plates are free
 *   latency: server fallback p95 < 1 s (measured through the API when INFERENCE_URL runs and PLATE_TEST_IMAGE is set)
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync, existsSync } from 'fs';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const SAMPLE = process.env.PLATE_TEST_IMAGE;          // a photo whose file name ends with the plate, e.g. B1-14728.jpg

describeDb('Phase 4: server plate reading', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station;
  let owner: Record<string, string> = {};
  let serviceUp = false;
  const S = () => request(app.getHttpServer());
  const used = async () => (await admin.query<{ n: number }>(`SELECT coalesce(sum(plate_scans), 0)::int AS n FROM app.tenant_usage WHERE tenant_id = $1`, [A.id])).rows[0].n;

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `P4A${RUN}`);
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(A.secret, currentStep()) }).expect(200);
    owner = { Authorization: `Bearer ${ok.body.accessToken}` };
    if (process.env.INFERENCE_URL) {
      serviceUp = await fetch(`${process.env.INFERENCE_URL}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false);
    }
  }, 120_000);

  afterAll(async () => {
    if (admin) { await eraseTestStation(admin, A.id).catch(() => admin.query('ROLLBACK')); await admin.end(); }
    await app?.close();
  }, 120_000);

  it('uploads: image field required, 5 MB limit, JPEG / PNG by content (not by name or declared type)', async () => {
    expect((await S().post('/v1/plates/recognize').set(owner).expect(400)).body.code).toBe('IMAGE_REQUIRED');
    const big = Buffer.alloc(5 * 1024 * 1024 + 10, 0xff);
    big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
    expect((await S().post('/v1/plates/recognize').set(owner).attach('image', big, { filename: 'big.jpg', contentType: 'image/jpeg' })).status).toBe(413);
    const fake = Buffer.from('<?php echo "not a photo"; ?>');
    const res = await S().post('/v1/plates/recognize').set(owner).attach('image', fake, { filename: 'plate.jpg', contentType: 'image/jpeg' }).expect(415);
    expect(res.body.code).toBe('IMAGE_TYPE');
    expect(await used()).toBe(0);                                         // refused uploads are not counted
  });

  it('the Inference Service is private: no key or a wrong key -> 401', async () => {
    if (!serviceUp) return console.warn('Inference Service not running (INFERENCE_URL) - skipped');
    const tiny = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    for (const headers of [{} as Record<string, string>, { 'x-inference-key': 'x'.repeat(40) }]) {
      const r = await fetch(`${process.env.INFERENCE_URL}/plate/recognize`, { method: 'POST', headers, body: new Uint8Array(tiny) });
      expect(r.status).toBe(401);
    }
  });

  it('reads a real photo, counts one scan; confirming it is not counted again; p95 < 1 s through the API', async () => {
    if (!serviceUp || !SAMPLE || !existsSync(SAMPLE)) return console.warn('needs INFERENCE_URL running + PLATE_TEST_IMAGE - skipped');
    const truth = /(\d{1,2})-(\d{1,5})\.(jpe?g|png)$/i.exec(SAMPLE)!;
    const image = readFileSync(SAMPLE);
    const times: number[] = [];
    let last: { plateKey: string; confidence: number; modelVersion: string } | null = null;
    for (let i = 0; i < 6; i++) {
      const t0 = Date.now();
      const r = await S().post('/v1/plates/recognize').set(owner).attach('image', image, { filename: 'scan.jpg', contentType: 'image/jpeg' }).expect(200);
      times.push(Date.now() - t0);
      last = r.body;
    }
    expect(last).toMatchObject({ found: true, plateKey: `${truth[1]}-${truth[2]}`, modelVersion: expect.any(String) });
    expect(await used()).toBe(6);
    await S().post('/v1/plates/scans').set(owner).send({ finalText: last!.plateKey, predictedText: last!.plateKey, confidence: last!.confidence, modelVersion: last!.modelVersion, ranOn: 'server' }).expect(200);
    await S().post('/v1/plates/scans').set(owner).send({ finalText: last!.plateKey, ranOn: 'manual' }).expect(200);
    expect(await used()).toBe(6);
    await S().post('/v1/plates/scans').set(owner).send({ finalText: last!.plateKey, predictedText: last!.plateKey, confidence: 0.97, ranOn: 'device' }).expect(200);
    expect(await used()).toBe(7);
    const sorted = times.slice(1).sort((a, b) => a - b);                  // first call warms up
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
    console.log(`[gate] server plate fallback through the API: p95 ${p95} ms (${sorted.join(', ')})`);
    expect(p95).toBeLessThan(1000);
    const stored = await admin.query(`SELECT 1 FROM app.plate_scans WHERE tenant_id = $1 AND ran_on = 'server'`, [A.id]);
    expect(stored.rowCount).toBe(1);
  });
});
