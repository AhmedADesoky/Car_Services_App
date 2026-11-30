/**
 * Cross_Tenant_Isolation.spec.ts - spec section 3.8.
 * Requires a migrated, seeded, and verified disposable Phase 1A database.
 */
import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client, PoolConfig } from 'pg';
import request from 'supertest';
import { connectDisposable, disposableFixture, fixtureTlsOptions } from '../../Database/Testing/Disposable_Db';
import { totpCode, currentStep } from '../../src/Common/Security/Totp';
import type { Db_Client } from '../../src/Common/Database/Db_Client';
import { lockDeviceBinding } from '../../src/Modules/Devices/Devices_Controller';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

describe('Tenant isolation', () => {
  let app: INestApplication;
  let runtimeDb: Db_Client;
  let fixture: ReturnType<typeof disposableFixture>;

  beforeAll(async () => {
    fixture = disposableFixture();
    const fixtureConnection = await connectDisposable('app');
    await fixtureConnection.end();
  });

  beforeEach(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Db_Client } = await import('../../src/Common/Database/Db_Client');
    const ssl = await import('../../src/Common/Database/Db_Ssl');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const pg: typeof import('pg') = require('pg');
    const Pool = pg.Pool;
    const pinnedTls = fixtureTlsOptions(fixture.ca);
    const expectedUrls = new Set([fixture.databaseUrl, fixture.usageUrl]);
    // Let Core open the real pool for this fixture only, without reading an inherited DB_SSL_CA_PATH.
    const tls = jest.spyOn(ssl, 'verifiedDatabaseOptions').mockImplementation((connectionString) => ({ connectionString, ssl: pinnedTls }));
    const pool = jest.spyOn(pg, 'Pool').mockImplementation((options?: PoolConfig) => {
      if (!options?.connectionString || !expectedUrls.has(options.connectionString) || options.ssl !== pinnedTls) {
        throw new Error('Unexpected application fixture connection');
      }
      return new Pool(options);
    });
    try {
      // A fresh app keeps test cases from sharing per-IP throttle counters.
      const moduleRef = await Test.createTestingModule({ imports: [App_Module] }).compile();
      app = moduleRef.createNestApplication();
    } finally {
      pool.mockRestore();
      tls.mockRestore();
    }
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();

    runtimeDb = app.get(Db_Client);
    const [role] = await runtimeDb.platformQuery(
      `SELECT current_user::text AS current_role, session_user::text AS session_role,
              rolsuper AS is_superuser, rolbypassrls AS bypasses_rls,
              EXISTS (SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl) AS uses_tls,
              EXISTS (
                SELECT 1 FROM pg_catalog.pg_namespace n
                 WHERE n.nspname = 'app' AND pg_has_role(n.nspowner, 'USAGE')
              ) AS owns_app_schema,
              EXISTS (
                SELECT 1 FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'app' AND pg_has_role(c.relowner, 'USAGE')
              ) AS owns_app_relation
         FROM pg_catalog.pg_roles WHERE rolname = current_user`,
    );
    expect(role).toEqual({
      current_role: 'app_rw', session_role: 'app_rw', is_superuser: false, bypasses_rls: false, uses_tls: true,
      owns_app_schema: false, owns_app_relation: false,
    });
  });

  afterEach(async () => app?.close());

  function bindDevice(stationCode: string) {
    return request(app.getHttpServer()).post('/v1/devices/bind')
      .send({ stationCode, platform: 'android', model: 'jest' });
  }

  async function createBindQuotaStation(admin: Client, pendingDevices = 0) {
    const stationCode = `B${randomUUID().slice(0, 8).toUpperCase()}`;
    const {
      rows: [station],
    } = await admin.query<{ id: string }>(
      `
      INSERT INTO app.tenants (station_code, legal_name, display_name, plan_id, status)
      SELECT $1, 'Binding fixture station', 'Binding fixture station', p.id, 'active'::app.tenant_status
        FROM app.plans p WHERE p.code = 'basic'
      RETURNING id`,
      [stationCode],
    );
    await admin.query(
      `INSERT INTO app.devices (tenant_id, platform)
      SELECT $1::uuid, 'android' FROM generate_series(1, $2::int)`,
      [station.id, pendingDevices],
    );
    return { stationCode, id: station.id };
  }

  async function waitForBindRequests(observer: Client, count: number): Promise<void> {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const {
        rows: [activity],
      } = await observer.query<{ waiting: number }>(`
        SELECT count(*)::int AS waiting FROM pg_catalog.pg_stat_activity
         WHERE datname = current_database() AND usename = 'app_rw'
           AND wait_event_type = 'Lock' AND wait_event = 'advisory'
           AND query LIKE '%station-device-bind:%'`);
      if (activity.waiting === count) return;
      await delay(20);
    }
    throw new Error('Concurrent device binds did not reach the tenant quota lock');
  }

  function loginDevice(stationCode: string, deviceId: string, username: string, password = fixture.seedPassword) {
    return request(app.getHttpServer()).post('/v1/auth/login')
      .send({ stationCode, deviceId, username, password });
  }

  async function signIn(stationCode: string) {
    const bind = await bindDevice(stationCode).expect(200);
    assertApiResponse('post', '/devices/bind', bind);
    const login = await loginDevice(stationCode, bind.body.deviceId, 'karim.adel').expect(200);
    return {
      binding: bind.body,
      deviceId: bind.body.deviceId as string,
      token: login.body.accessToken as string,
      refreshToken: login.body.refreshToken as string,
      expiresIn: login.body.expiresIn as number,
      userId: login.body.user.id as string,
    };
  }

  it('preserves client health status while readiness fails when the runtime database is unavailable', async () => {
    const api = request(app.getHttpServer());
    const ready = await api.get('/v1/ready').expect(200);
    assertApiResponse('get', '/ready', ready);
    expect(ready.body).toMatchObject({ status: 'ok', db: 'up' });

    const query = jest.spyOn(runtimeDb, 'platformQuery').mockRejectedValue(new Error('Synthetic driver detail'));
    try {
      const health = await api.get('/v1/health').expect(200);
      assertApiResponse('get', '/health', health);
      expect(health.body).toMatchObject({ status: 'degraded', db: 'down' });
      const unavailable = await api
        .get('/v1/ready')
        .expect(503)
        .expect('Content-Type', /application\/problem\+json/);
      assertApiResponse('get', '/ready', unavailable);
      expect(unavailable.body).toMatchObject({
        code: 'DATABASE_UNAVAILABLE',
        detail: 'Database is temporarily unavailable',
      });
    } finally {
      query.mockRestore();
    }
  });

  it('same username in two stations are two different users', async () => {
    const a = await signIn('ALNOUR');
    const b = await signIn('SPEEDFIX');
    expect(a.userId !== b.userId).toBe(true);
    const meA = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${a.token}`).expect(200);
    const meB = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${b.token}`).expect(200);
    expect(meA.body.id === a.userId && meA.body.stationName === 'Al-Nour Auto Service').toBe(true);
    expect(meB.body.id === b.userId && meB.body.stationName === 'Speed Fix').toBe(true);
  });

  it('returns STATION_NOT_FOUND for an unknown station code', async () => {
    const response = await bindDevice('UNKNOWN1').expect(404).expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('post', '/devices/bind', response);
    expect(response.body.code === 'STATION_NOT_FOUND').toBe(true);
  });

  it('returns a documented problem for an invalid login body', async () => {
    const invalid = await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ stationCode: 'ALNOUR' })
      .expect(400);
    assertApiResponse('post', '/auth/login', invalid);
    expect(invalid.body.code).toBe('VALIDATION_FAILED');
    expect(invalid.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'deviceId' })]));
  });

  it('rate-limits station binding after five attempts from the same IP', async () => {
    for (let attempt = 0; attempt < 5; attempt++) await bindDevice('UNKNOWN1').expect(404);
    const response = await bindDevice('UNKNOWN1').expect(429).expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('post', '/devices/bind', response);
    expect(response.body.code === 'TOO_MANY_REQUESTS').toBe(true);
  });

  it('admits only one concurrent bind when the station has one pending-device slot left', async () => {
    const blocker = await connectDisposable('bootstrap');
    let observer: Client | undefined;
    try {
      observer = await connectDisposable('app');
      const station = await createBindQuotaStation(blocker, 29);
      await blocker.query('BEGIN');
      await lockDeviceBinding(blocker, station.id);
      const requests = Promise.all(
        [bindDevice(station.stationCode), bindDevice(station.stationCode)].map((bind) =>
          bind.timeout({ deadline: 5000 }),
        ),
      );
      void requests.catch(() => undefined);
      try {
        await waitForBindRequests(observer, 2);
      } finally {
        await blocker.query('ROLLBACK');
        await requests.catch(() => undefined);
      }
      const responses = await requests;
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 429]);
      const denied = responses.find(({ status }) => status === 429)!;
      expect(denied.body.code).toBe('TOO_MANY_DEVICES');
      assertApiResponse('post', '/devices/bind', denied);
      const {
        rows: [stored],
      } = await blocker.query<{ pending: number }>(
        'SELECT count(*)::int AS pending FROM app.devices WHERE tenant_id = $1 AND user_id IS NULL',
        [station.id],
      );
      expect(stored.pending).toBe(30);
    } finally {
      await Promise.all([blocker.end(), observer?.end()]);
    }
  });

  it('bounds quota lock waits without blocking binds for another station', async () => {
    const blocker = await connectDisposable('bootstrap');
    try {
      const locked = await createBindQuotaStation(blocker);
      const other = await createBindQuotaStation(blocker);
      await blocker.query('BEGIN');
      try {
        await lockDeviceBinding(blocker, locked.id);
        await bindDevice(other.stationCode).timeout({ deadline: 5000 }).expect(200);
        const denied = await bindDevice(locked.stationCode).timeout({ deadline: 5000 }).expect(503);
        expect(denied.body.code).toBe('DEVICE_BIND_UNAVAILABLE');
        assertApiResponse('post', '/devices/bind', denied);
      } finally {
        await blocker.query('ROLLBACK');
      }
      await bindDevice(locked.stationCode).expect(200);
      const {
        rows: [stored],
      } = await blocker.query<{ pending: number }>(
        'SELECT count(*)::int AS pending FROM app.devices WHERE tenant_id = $1 AND user_id IS NULL',
        [locked.id],
      );
      expect(stored.pending).toBe(1);
    } finally {
      await blocker.end();
    }
  });

  it('returns STATION_SUSPENDED for a suspended station', async () => {
    const fixture = await connectDisposable('migration');
    try {
      const suspended = await fixture.query(
        `UPDATE app.tenants SET status = 'suspended' WHERE station_code = 'DELTA1' AND status = 'active'`,
      );
      expect(suspended.rowCount).toBe(1);
      try {
        const response = await bindDevice('DELTA1').expect(403).expect('Content-Type', /application\/problem\+json/);
        assertApiResponse('post', '/devices/bind', response);
        expect(response.body.code === 'STATION_SUSPENDED').toBe(true);
      } finally {
        await fixture.query(`UPDATE app.tenants SET status = 'active' WHERE station_code = 'DELTA1'`);
      }
    } finally {
      await fixture.end();
    }
  });

  it('rejects a bad password for a registered device', async () => {
    const bind = await bindDevice('DELTA1').expect(200);
    const response = await loginDevice('DELTA1', bind.body.deviceId, 'accountant', `${fixture.seedPassword}-invalid`)
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('post', '/auth/login', response);
    expect(response.body.code === 'INVALID_CREDENTIALS').toBe(true);
  });

  it('rejects an unregistered device', async () => {
    const response = await loginDevice('ALNOUR', randomUUID(), 'karim.adel')
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    expect(response.body.code === 'DEVICE_NOT_BOUND').toBe(true);
  });

  it('a device bound to station A cannot log in to station B', async () => {
    const a = await signIn('ALNOUR');
    const response = await loginDevice('SPEEDFIX', a.deviceId, 'karim.adel')
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    expect(response.body.code === 'DEVICE_NOT_BOUND').toBe(true);
  });

  it('as app_rw, queries without app.tenant_id return zero rows', async () => {
    for (const table of ['users', 'roles', 'devices', 'refresh_tokens', 'login_attempts']) {
      const [count] = await runtimeDb.platformQuery<{ n: number }>(`SELECT count(*)::int AS n FROM app.${table}`);
      expect(count.n).toBe(0);
    }
  });

  it('a tenant id smuggled in a header is ignored', async () => {
    const a = await signIn('ALNOUR');
    const me = await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${a.token}`).set('X-Tenant-Id', '00000000-0000-0000-0000-000000000000').expect(200);
    expect(me.body.stationName === 'Al-Nour Auto Service' && me.body.id === a.userId).toBe(true);
  });

  it('requires a valid access token to identify the current user', async () => {
    const missing = await request(app.getHttpServer()).get('/v1/auth/me')
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    const invalid = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', 'Bearer invalid-fixture-token')
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('get', '/auth/me', missing);
    assertApiResponse('get', '/auth/me', invalid);
    expect(missing.body.code === 'TOKEN_MISSING').toBe(true);
    expect(invalid.body.code === 'TOKEN_INVALID').toBe(true);
  });

  it.each(['owner', 'accountant'])(
    'requires the seed %s to finish MFA enrollment before using a full session',
    async (username) => {
      const bound = await bindDevice('ALNOUR').expect(200);
      const login = await loginDevice('ALNOUR', bound.body.deviceId, username).expect(200);
      assertApiResponse('post', '/auth/login', login);
      expect(login.body.setup?.password === false && login.body.setup.mfa === true).toBe(true);
      expect(login.body.refreshToken === null && typeof login.body.accessToken === 'string').toBe(true);

      const header = `Bearer ${login.body.accessToken}`;
      const me = await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', header).expect(200);
      assertApiResponse('get', '/auth/me', me);
      expect(me.body.username === username && me.body.mfaEnabled === false && me.body.setup?.mfa === true).toBe(true);
      const sessions = await request(app.getHttpServer())
        .get('/v1/auth/sessions')
        .set('Authorization', header)
        .expect(403);
      assertApiResponse('get', '/auth/sessions', sessions);
      expect(sessions.body.code === 'SETUP_REQUIRED').toBe(true);
    },
  );

  it('keeps all three sign-in outcomes distinct in the published OpenAPI contract', async () => {
    const client = request(app.getHttpServer());
    const worker = await bindDevice('DELTA1').expect(200);
    assertApiResponse(
      'post',
      '/auth/login',
      await loginDevice('DELTA1', worker.body.deviceId, 'karim.adel').expect(200),
    );

    const owner = await bindDevice('DELTA1').expect(200);
    const login = await loginDevice('DELTA1', owner.body.deviceId, 'owner').expect(200);
    expect(login.body.setup?.mfa === true && login.body.refreshToken === null).toBe(true);
    assertApiResponse('post', '/auth/login', login);
    const bearer = `Bearer ${login.body.accessToken}`;
    const setup = await client.post('/v1/auth/mfa/setup').set('Authorization', bearer).expect('Cache-Control', 'no-store').expect(200);
    assertApiResponse('post', '/auth/mfa/setup', setup);
    const enabled = await client
      .post('/v1/auth/mfa/enable')
      .set('Authorization', bearer)
      .send({ code: totpCode(setup.body.secret, currentStep()) })
      .expect(200);
    assertApiResponse('post', '/auth/mfa/enable', enabled);

    const challenge = await loginDevice('DELTA1', owner.body.deviceId, 'owner').expect('Cache-Control', 'no-store').expect(200);
    expect(challenge.body.mfaRequired === true && challenge.body.accessToken === undefined && challenge.body.refreshToken === undefined).toBe(true);
    assertApiResponse('post', '/auth/login', challenge);
    const verified = await client
      .post('/v1/auth/mfa/verify')
      .send({ mfaToken: challenge.body.mfaToken, code: enabled.body.recoveryCodes[0] })
      .expect(200);
    assertApiResponse('post', '/auth/mfa/verify', verified);
  });

  it('registers a device, logs in, and refreshes access to the same tenant', async () => {
    const session = await signIn('ALNOUR');
    expect(Object.keys(session.binding).sort()).toEqual(['defaultLocale', 'deviceId', 'stationCode', 'stationName']);
    expect(session.binding.stationCode === 'ALNOUR').toBe(true);
    expect(session.binding.stationName === 'Al-Nour Auto Service').toBe(true);
    expect(session.binding.defaultLocale === 'ar').toBe(true);
    expect(Boolean(session.token && session.refreshToken)).toBe(true);
    expect(Number.isInteger(session.expiresIn) && session.expiresIn > 0).toBe(true);

    const refresh = await request(app.getHttpServer()).post('/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken }).expect(200);
    assertApiResponse('post', '/auth/refresh', refresh);
    expect(Object.keys(refresh.body).sort()).toEqual(['accessToken', 'expiresIn', 'refreshToken']);
    expect(typeof refresh.body.accessToken === 'string' && refresh.body.accessToken.length > 0).toBe(true);
    expect(typeof refresh.body.refreshToken === 'string' && refresh.body.refreshToken.length > 0).toBe(true);
    expect(refresh.body.refreshToken !== session.refreshToken).toBe(true);
    expect(refresh.body.expiresIn === session.expiresIn).toBe(true);

    const me = await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${refresh.body.accessToken}`).expect(200);
    expect(me.body.id === session.userId && me.body.stationName === 'Al-Nour Auto Service').toBe(true);
    expect(Array.isArray(me.body.roles) && me.body.roles.length === 1 && me.body.roles[0] === 'worker').toBe(true);
  });

  it('returns TOKEN_REUSED when a rotated refresh token is submitted again', async () => {
    const session = await signIn('ALNOUR');
    await request(app.getHttpServer()).post('/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken }).expect(200);
    const response = await request(app.getHttpServer()).post('/v1/auth/refresh')
      .send({ refreshToken: session.refreshToken }).expect(401).expect('Content-Type', /application\/problem\+json/);
    assertApiResponse('post', '/auth/refresh', response);
    // This checks the response contract. Persisting family revocation is a separate Core concern.
    expect(response.body.code === 'TOKEN_REUSED').toBe(true);
  });

  it('lists worker sessions and signs out only the current device', async () => {
    const first = await signIn('ALNOUR');
    const other = await signIn('ALNOUR');
    const sessions = await request(app.getHttpServer()).get('/v1/auth/sessions')
      .set('Authorization', `Bearer ${first.token}`).expect(200);
    assertApiResponse('get', '/auth/sessions', sessions);
    const devices: Array<{ deviceId: string; current: boolean }> = sessions.body;
    expect(devices.some((entry) => entry.deviceId === first.deviceId && entry.current === true)).toBe(true);
    expect(devices.some((entry) => entry.deviceId === other.deviceId && entry.current === false)).toBe(true);

    const logout = await request(app.getHttpServer()).post('/v1/auth/logout')
      .set('Authorization', `Bearer ${first.token}`).expect(200);
    assertApiResponse('post', '/auth/logout', logout);
    expect(logout.body.signedOut === true).toBe(true);
    const signedOut = await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${first.token}`).expect(401);
    expect(signedOut.body.code === 'SIGNED_OUT').toBe(true);
    await request(app.getHttpServer()).post('/v1/auth/refresh').send({ refreshToken: first.refreshToken }).expect(401);
    await request(app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${other.token}`).expect(200);
  });

  it('signs out every device for the current user without signing out the other station', async () => {
    const first = await signIn('ALNOUR');
    const other = await signIn('ALNOUR');
    const otherStation = await signIn('SPEEDFIX');

    const logout = await request(app.getHttpServer()).post('/v1/auth/logout-all')
      .set('Authorization', `Bearer ${first.token}`).expect(200);
    assertApiResponse('post', '/auth/logout-all', logout);
    expect(logout.body.signedOut === true).toBe(true);
    for (const session of [first, other]) {
      const signedOut = await request(app.getHttpServer()).get('/v1/auth/me')
        .set('Authorization', `Bearer ${session.token}`).expect(401);
      expect(signedOut.body.code === 'SIGNED_OUT').toBe(true);
      await request(app.getHttpServer()).post('/v1/auth/refresh').send({ refreshToken: session.refreshToken }).expect(401);
    }
    const me = await request(app.getHttpServer()).get('/v1/auth/me')
      .set('Authorization', `Bearer ${otherStation.token}`).expect(200);
    expect(me.body.id === otherStation.userId).toBe(true);
  });
});
