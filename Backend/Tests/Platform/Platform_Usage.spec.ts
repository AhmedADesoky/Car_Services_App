import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { runMigrations } from '../../Database/Scripts/Run_Migrations';
import { createDisposableScenario, disposableFixture } from '../../Database/Testing/Disposable_Db';
import { MAX_PLATE_SCAN_COUNT } from '../../src/Common/Plans/Plate_Scan_Quota';
import {
  loadPlatformConfig, PLATFORM_AUDIENCE, PLATFORM_CONFIG, PLATFORM_ISSUER,
} from '../../src/Platform/Common/Platform_Config';
import { Platform_App_Module } from '../../src/Platform/Platform_App_Module';
import { configurePlatformApp } from '../../src/Platform/Platform_Setup';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

const scenario = 'data_api_usage';

describe('Platform aggregate usage API', () => {
  let app: INestApplication | undefined;
  let connect: Awaited<ReturnType<typeof createDisposableScenario>>;
  let allowed: string;
  let denied: string;

  beforeAll(async () => {
    connect = await createDisposableScenario(scenario);
    const migrator = await connect('migration');
    try {
      await runMigrations(migrator, { connectionMode: 'direct' });
    } finally {
      await migrator.end();
    }

    const fixture = disposableFixture();
    const platformUrl = new URL(fixture.platformUrl);
    platformUrl.pathname = `/${fixture.database}_${scenario}`;
    const config = { ...loadPlatformConfig(), PLATFORM_DATABASE_URL: platformUrl.href };
    const admin = await connect('bootstrap');
    try {
      await admin.query(
        `INSERT INTO app.plans (code, name, limits) VALUES ('pro', 'Pro', '{"plate_scans_month":100}')`,
      );
      const { rows: [writer, reader] } = await admin.query<{ id: string }>(`
        INSERT INTO app.platform_users (email, full_name, password_hash, status, mfa_enabled, must_change_password)
        VALUES ('with-access@example.test', 'Usage reader', 'fixture', 'active', true, false),
               ('without-access@example.test', 'Staff member', 'fixture', 'active', true, false)
        RETURNING id`);
      await admin.query(`
        INSERT INTO app.platform_user_roles (user_id, role_id)
        SELECT $1, id FROM app.platform_roles WHERE name = 'Finance'`, [writer.id]);
      const jwt = new JwtService({ secret: config.PLATFORM_JWT_SECRET });
      const fullSession = async (id: string) => {
        const sid = randomUUID();
        const hash = createHash('sha256').update(randomBytes(32)).digest('hex');
        await admin.query(`
          INSERT INTO app.platform_refresh_tokens (user_id, family_id, token_hash, expires_at)
          VALUES ($1, $2, $3, now() + interval '15 minutes')`, [id, sid, hash]);
        return jwt.sign({ sub: id, scp: 'full', pv: 1, sid }, {
          issuer: PLATFORM_ISSUER, audience: PLATFORM_AUDIENCE, expiresIn: 600,
        });
      };
      allowed = await fullSession(writer.id);
      denied = await fullSession(reader.id);
    } finally {
      await admin.end();
    }

    const module = await Test.createTestingModule({ imports: [Platform_App_Module] })
      .overrideProvider(PLATFORM_CONFIG).useValue(config).compile();
    app = module.createNestApplication({ logger: false });
    configurePlatformApp(app);
    await app.init();
  });

  afterAll(async () => { await app?.close(); });

  it('requires a full Platform login and the existing station read permission', async () => {
    const api = request(app!.getHttpServer());
    const missing = await api
      .get('/platform/v1/usage')
      .expect(401)
      .expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('get', '/usage', missing);
    const response = await api.get('/platform/v1/usage').auth(denied, { type: 'bearer' }).expect(403);
    assertApiResponse('get', '/usage', response);
    expect(response.body.code).toBe('PERMISSION_DENIED');
  });

  it('returns exactly the current UTC month and total, excluding prior and deleted station usage', async () => {
    const usage = async () => {
      const response = await request(app!.getHttpServer()).get('/platform/v1/usage').auth(allowed, { type: 'bearer' }).expect(200);
      assertApiResponse('get', '/usage', response);
      return response;
    };
    const empty = await usage();
    expect(empty.body).toEqual({ period: expect.stringMatching(/^\d{4}-\d{2}-01$/), plateScans: '0' });

    const admin = await connect('bootstrap');
    try {
      const { rows: [{ period }] } = await admin.query<{ period: string }>(`
        WITH month AS (SELECT date_trunc('month', current_timestamp AT TIME ZONE 'UTC')::date AS period),
        plan AS (INSERT INTO app.plans (code, name) VALUES ('basic', 'Basic') RETURNING id),
        stations AS (
          INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status)
          SELECT data.station_code, data.station_code, data.station_code, plan.id, data.status::app.tenant_status
          FROM plan CROSS JOIN (VALUES ('LIVE1', 'active'), ('LIVE2', 'active'), ('DONE1', 'deleted')) AS data(station_code, status)
          RETURNING id, station_code
        ),
        counts AS (
          INSERT INTO app.tenant_usage (tenant_id, period, plate_scans)
          SELECT id, month.period, CASE station_code WHEN 'LIVE1' THEN 2147483647 WHEN 'LIVE2' THEN 3 ELSE 99 END
          FROM stations CROSS JOIN month
          UNION ALL
          SELECT id, (month.period - interval '1 month')::date, 399 FROM stations CROSS JOIN month
        )
        SELECT to_char(period, 'YYYY-MM-DD') AS period FROM month`);
      expect((await usage()).body).toEqual({ period, plateScans: '2147483650' });
    } finally {
      await admin.end();
    }
  });

  it('rejects an unsupported plate quota and saves a supported plan quota', async () => {
    const admin = await connect('bootstrap');
    try {
      const patch = (plateScanLimit: number) =>
        request(app!.getHttpServer())
          .patch('/platform/v1/plans/pro')
          .auth(allowed, { type: 'bearer' })
          .send({ limits: { plate_scans_month: plateScanLimit } });
      const rejected = await patch(MAX_PLATE_SCAN_COUNT + 1)
        .expect(400)
        .expect('Content-Type', /application\/problem\+json/);
      expect(rejected.body.code).toBe('VALIDATION_FAILED');
      const limitValue = () =>
        admin.query<{ limit: number }>(
          `SELECT (limits->>'plate_scans_month')::int AS limit FROM app.plans WHERE code = 'pro'`,
        );
      await expect(limitValue()).resolves.toMatchObject({ rows: [{ limit: 100 }] });

      await patch(150).expect(200);
      await expect(limitValue()).resolves.toMatchObject({ rows: [{ limit: 150 }] });
    } finally {
      await admin.end();
    }
  });

  it.each(['workers', 'branches'] as const)(
    'keeps the %s plan quota within the same bounds used by enforcement',
    async (quota) => {
      const patch = (value: number | null) =>
        request(app!.getHttpServer())
          .patch('/platform/v1/plans/pro')
          .auth(allowed, { type: 'bearer' })
          .send({ limits: { [quota]: value } });
      const rejected = await patch(MAX_PLATE_SCAN_COUNT + 1)
        .expect(400)
        .expect('Content-Type', /application\/problem\+json/);
      expect(rejected.body.code).toBe('VALIDATION_FAILED');
      await patch(MAX_PLATE_SCAN_COUNT).expect(200);
      await patch(null).expect(200);
    },
  );
});
