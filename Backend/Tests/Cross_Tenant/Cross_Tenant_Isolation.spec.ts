/**
 * Cross_Tenant_Isolation.spec.ts - spec section 3.8.
 * Requires a migrated, seeded, and verified disposable Phase 1A database.
 */
import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { PoolConfig } from 'pg';
import request from 'supertest';
import { connectDisposable, disposableFixture, fixtureTlsOptions } from '../../Database/Testing/Disposable_Db';
import type { Db_Client } from '../../src/Common/Database/Db_Client';

describe('Tenant isolation', () => {
  let app: INestApplication;
  let runtimeDb: Db_Client;
  let seedPassword: string;

  beforeAll(async () => {
    const fixture = disposableFixture();
    seedPassword = fixture.seedPassword;
    const fixtureConnection = await connectDisposable('app');
    await fixtureConnection.end();

    const { App_Module } = await import('../../src/App_Module');
    const { Db_Client } = await import('../../src/Common/Database/Db_Client');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const pg: typeof import('pg') = require('pg');
    const Pool = pg.Pool;
    // Keep the real Core Db_Client and Pool. Override only the transport for this fixture.
    const pool = jest.spyOn(pg, 'Pool').mockImplementation((options?: PoolConfig) => {
      if (options?.connectionString !== fixture.databaseUrl) throw new Error('Unexpected application fixture connection');
      return new Pool({ ...options, ssl: fixtureTlsOptions(fixture.ca) });
    });
    try {
      const moduleRef = await Test.createTestingModule({ imports: [App_Module] }).compile();
      app = moduleRef.createNestApplication();
    } finally {
      pool.mockRestore();
    }
    app.setGlobalPrefix('v1');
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

  afterAll(async () => app?.close());

  function bindDevice(stationCode: string) {
    return request(app.getHttpServer()).post('/v1/devices/bind')
      .send({ stationCode, platform: 'android', model: 'jest' });
  }

  async function signIn(stationCode: string) {
    const bind = await bindDevice(stationCode).expect(200);
    const login = await request(app.getHttpServer()).post('/v1/auth/login')
      .send({ stationCode, deviceId: bind.body.deviceId, username: 'karim.adel', password: seedPassword }).expect(200);
    return {
      binding: bind.body,
      deviceId: bind.body.deviceId as string,
      token: login.body.accessToken as string,
      refreshToken: login.body.refreshToken as string,
      expiresIn: login.body.expiresIn as number,
      userId: login.body.user.id as string,
    };
  }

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
    expect(response.body.code === 'STATION_NOT_FOUND').toBe(true);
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
    const response = await request(app.getHttpServer()).post('/v1/auth/login')
      .send({ stationCode: 'DELTA1', deviceId: bind.body.deviceId, username: 'accountant', password: `${seedPassword}-invalid` })
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    expect(response.body.code === 'INVALID_CREDENTIALS').toBe(true);
  });

  it('rejects an unregistered device', async () => {
    const response = await request(app.getHttpServer()).post('/v1/auth/login')
      .send({ stationCode: 'ALNOUR', deviceId: randomUUID(), username: 'karim.adel', password: seedPassword })
      .expect(401).expect('Content-Type', /application\/problem\+json/);
    expect(response.body.code === 'DEVICE_NOT_BOUND').toBe(true);
  });

  it('a device bound to station A cannot log in to station B', async () => {
    const a = await signIn('ALNOUR');
    const response = await request(app.getHttpServer()).post('/v1/auth/login')
      .send({ stationCode: 'SPEEDFIX', deviceId: a.deviceId, username: 'karim.adel', password: seedPassword })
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
    expect(missing.body.code === 'TOKEN_MISSING').toBe(true);
    expect(invalid.body.code === 'TOKEN_INVALID').toBe(true);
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
    // This checks the response contract. Persisting family revocation is a separate Core concern.
    expect(response.body.code === 'TOKEN_REUSED').toBe(true);
  });
});
