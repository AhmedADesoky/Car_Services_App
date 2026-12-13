/**
 * Station_Logo_Flow.spec.ts - the station logo end to end:
 *   owner uploads (raw PNG) -> stored in the private bucket under the station's own branding folder
 *   the public branding lookup (before sign-in) returns a short-lived link to exactly those bytes
 *   another station never sees it; the DB function refuses a path outside the station; fake images are refused
 *   remove -> link gone, file gone
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { crc32, deflateSync } from 'zlib';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-')
  && !!process.env.SUPABASE_URL && !!process.env.SUPABASE_SECRET_KEY;
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

/** A real 8x8 teal PNG. */
function tinyPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(8, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.concat([Buffer.from([0]), Buffer.from(Array(8).fill([25, 195, 181]).flat())])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

describeDb('Station logo', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  const S = () => request(app.getHttpServer());
  const png = tinyPng();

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
    A = await createTestStation(admin, crypto, `LGA${RUN}`);
    B = await createTestStation(admin, crypto, `LGB${RUN}`);
    owner = await ownerSession(A);
    ownerB = await ownerSession(B);
  }, 180_000);

  afterAll(async () => {
    if (admin) {
      for (const s of [A, B].filter(Boolean)) await eraseTestStation(admin, s.id).catch(() => admin.query('ROLLBACK'));
      await admin.end();
    }
    await app?.close();
  }, 120_000);

  async function ownerSession(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  it('starts without a logo', async () => {
    expect((await S().get('/v1/station/logo').set(owner).expect(200)).body.logoUrl).toBeNull();
    expect((await S().get(`/v1/devices/branding?stationCode=${A.code}`).expect(200)).body).toMatchObject({ logoUrl: null });
  });

  it('refuses files that are not PNG/JPEG, and JSON bodies', async () => {
    await S().put('/v1/station/logo').set(owner).set('Content-Type', 'image/png').send(Buffer.from('<svg onload="x()"/>')).expect(415);
    await S().put('/v1/station/logo').set(owner).send({ data: 'abc' }).expect(415);
    await S().put('/v1/station/logo').set(owner).set('Content-Type', 'image/png').send(Buffer.alloc(1100 * 1024)).expect(413);
  });

  it('owner uploads; sign-in branding links to exactly those bytes; another station does not see it', async () => {
    const up = await S().put('/v1/station/logo').set(owner).set('Content-Type', 'image/png').send(png).expect(200);
    expect(up.body.logoUrl).toMatch(/^https:\/\//);
    const { rows: [t] } = await admin.query(`SELECT logo_uri FROM app.tenants WHERE id = $1`, [A.id]);
    expect(t.logo_uri).toMatch(new RegExp(`^tenants/${A.id}/branding/logo-[0-9a-f-]+\\.png$`));

    const pub = await S().get(`/v1/devices/branding?stationCode=${A.code}`).expect(200);
    expect(pub.body.logoUpdatedAt).toBeTruthy();
    const bytes = Buffer.from(await (await fetch(pub.body.logoUrl)).arrayBuffer());
    expect(bytes.equals(png)).toBe(true);

    expect((await S().get('/v1/station/logo').set(ownerB).expect(200)).body.logoUrl).toBeNull();
    expect((await S().get(`/v1/devices/branding?stationCode=${B.code}`).expect(200)).body.logoUrl).toBeNull();
  });

  it('the database refuses a logo path outside the current station', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [B.id]);
      await expect(admin.query(`SELECT app.set_station_logo($1)`, [`tenants/${A.id}/branding/logo-x.png`])).rejects.toThrow(/outside this station/);
    } finally { await admin.query('ROLLBACK'); }
  });

  it('remove clears the link and deletes the file', async () => {
    const { rows: [t] } = await admin.query(`SELECT logo_uri FROM app.tenants WHERE id = $1`, [A.id]);
    const before = (await S().get('/v1/station/logo').set(owner).expect(200)).body.logoUrl as string;
    await S().delete('/v1/station/logo').set(owner).expect(200);
    expect((await S().get(`/v1/devices/branding?stationCode=${A.code}`).expect(200)).body.logoUrl).toBeNull();
    expect((await fetch(before)).ok).toBe(false);
    const { rows: [after] } = await admin.query(`SELECT logo_uri FROM app.tenants WHERE id = $1`, [A.id]);
    expect(after.logo_uri).toBeNull();
    expect(t.logo_uri).toBeTruthy();
  });
});
