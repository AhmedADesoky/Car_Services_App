import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import type { Client, PoolConfig } from 'pg';
import request from 'supertest';
import { connectDisposable, disposableFixture, fixtureTlsOptions } from '../../Database/Testing/Disposable_Db';
import type { Db_Client } from '../../src/Common/Database/Db_Client';
import { currentStep, totpCode } from '../../src/Common/Security/Totp';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

const stationCode = 'ALNOUR';
const poolName = 'station-auth-session-tests';

describe('Station session transitions', () => {
  let app: INestApplication | undefined;
  let db: Db_Client;
  let fixture: ReturnType<typeof disposableFixture>;
  let fixtureAdmin: Client;
  let tenantId: string;
  let passwordHash: string;

  beforeAll(async () => {
    fixture = disposableFixture();
    const checkedApp = await connectDisposable('app');
    try {
      const { rows: [identity] } = await checkedApp.query<{ valid: boolean }>(`
        SELECT session_user = 'app_rw' AND current_user = 'app_rw' AND NOT rolsuper AND NOT rolbypassrls AS valid
          FROM pg_catalog.pg_roles WHERE rolname = current_user`);
      expect(identity?.valid).toBe(true);
    } finally {
      await checkedApp.end();
    }
    fixtureAdmin = await connectDisposable('migration');
    const { rows: [tenant] } = await fixtureAdmin.query<{ id: string }>(
      'SELECT id FROM app.tenants WHERE station_code = $1', [stationCode]);
    tenantId = tenant.id;
    passwordHash = await argon2.hash(fixture.seedPassword, { type: argon2.argon2id });
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  afterAll(async () => { await fixtureAdmin?.end(); });

  async function openApp(max = 4) {
    const { App_Module } = await import('../../src/App_Module');
    const { Db_Client } = await import('../../src/Common/Database/Db_Client');
    const tls = await import('../../src/Common/Database/Db_Ssl');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const pg: typeof import('pg') = require('pg');
    const Pool = pg.Pool;
    const pinnedTls = fixtureTlsOptions(fixture.ca);
    const expectedUrls = new Set([fixture.databaseUrl, fixture.usageUrl]);
    const sslOptions = jest.spyOn(tls, 'verifiedDatabaseOptions').mockImplementation((connectionString) => {
      if (!expectedUrls.has(connectionString)) throw new Error('Unexpected fixture database URL');
      return { connectionString, ssl: pinnedTls };
    });
    const pool = jest.spyOn(pg, 'Pool').mockImplementation((options?: PoolConfig) => {
      if (!options?.connectionString || !expectedUrls.has(options.connectionString) || options.ssl !== pinnedTls) {
        throw new Error('Unexpected station fixture pool');
      }
      return new Pool({ ...options, max, application_name: poolName });
    });
    try {
      app = (await Test.createTestingModule({ imports: [App_Module] }).compile())
        .createNestApplication({ logger: false });
    } finally {
      pool.mockRestore();
      sslOptions.mockRestore();
    }
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    db = app.get(Db_Client);
  }

  async function inFixtureTenant<T>(operation: () => Promise<T>): Promise<T> {
    await fixtureAdmin.query('BEGIN');
    try {
      await fixtureAdmin.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const result = await operation();
      await fixtureAdmin.query('COMMIT');
      return result;
    } catch (error) {
      await fixtureAdmin.query('ROLLBACK');
      throw error;
    }
  }

  async function createSubject(role: 'worker' | 'accountant' = 'worker') {
    return inFixtureTenant(async () => {
      const id = randomUUID();
      const username = `fixture.${id}`;
      await fixtureAdmin.query(`INSERT INTO app.users (id, tenant_id, username, display_name, password_hash)
        VALUES ($1, $2, $3, 'Fixture subject', $4)`, [id, tenantId, username, passwordHash]);
      await fixtureAdmin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id)
        SELECT tenant_id, $1, id FROM app.roles WHERE name = $2`, [id, role]);
      return { id, username };
    });
  }

  function api() { return request(app!.getHttpServer()); }
  function auth(token: string) { return `Bearer ${token}`; }
  async function bind() {
    return (await api().post('/v1/devices/bind').send({ stationCode, platform: 'android' }).expect(200)).body.deviceId as string;
  }
  function login(username: string, deviceId: string, password = fixture.seedPassword) {
    return api().post('/v1/auth/login').send({ stationCode, username, deviceId, password }).timeout({ deadline: 5000 });
  }
  function refresh(refreshToken: string) {
    return api().post('/v1/auth/refresh').send({ refreshToken }).timeout({ deadline: 8000 });
  }
  function verifyMfa(mfaToken: string, code: string) {
    return api().post('/v1/auth/mfa/verify').send({ mfaToken, code }).timeout({ deadline: 8000 });
  }
  function me(token: string) { return api().get('/v1/auth/me').set('Authorization', auth(token)); }

  async function waitForBlockedSessions(observer: Client, expected: number): Promise<void> {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const { rows: [observed] } = await observer.query<{ count: number }>(`
        SELECT count(*)::int AS count FROM pg_catalog.pg_stat_activity
         WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`, [poolName]);
      if (observed.count === expected) return;
      await delay(20);
    }
    throw new Error('Concurrent station sessions did not reach the database lock');
  }

  async function whileAccountIsLocked<T>(userId: string, start: () => Promise<T>): Promise<T> {
    const observer = await connectDisposable('bootstrap');
    let pending: Promise<T> | undefined;
    try {
      await inFixtureTenant(async () => {
        await fixtureAdmin.query('SELECT id FROM app.users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
        pending = start();
        // Attach a handler before waiting so early transport failures never become unhandled.
        void pending.catch(() => undefined);
        await waitForBlockedSessions(observer, 2);
      });
      return await pending!;
    } finally {
      await observer.end();
      await pending?.catch(() => undefined);
    }
  }

  it('serializes refresh and commits family revocation without affecting another device', async () => {
    await openApp();
    const user = await createSubject();
    const firstDevice = await bind();
    const otherDevice = await bind();
    const first = (await login(user.username, firstDevice).expect(200)).body;
    const other = (await login(user.username, otherDevice).expect(200)).body;
    const sessions = () => api().get('/v1/auth/sessions').set('Authorization', auth(other.accessToken)).expect(200);
    expect((await sessions()).body.map(({ deviceId }: { deviceId: string }) => deviceId).sort())
      .toEqual([firstDevice, otherDevice].sort());

    const results = await whileAccountIsLocked(user.id, () => Promise.all([
      refresh(first.refreshToken), refresh(first.refreshToken),
    ]));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(results.find(({ status }) => status === 401)?.body.code).toBe('TOKEN_REUSED');
    const rotated = results.find(({ status }) => status === 200)!.body;
    await refresh(rotated.refreshToken).expect(401);
    await me(first.accessToken).expect(401);
    await me(rotated.accessToken).expect(401);
    await me(other.accessToken).expect(200);
    expect((await sessions()).body.map(({ deviceId }: { deviceId: string }) => deviceId)).toEqual([otherDevice]);

    const revoked = await db.withTenant(tenantId, async (client) => (await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM app.refresh_tokens WHERE user_id = $1 AND device_id = $2 AND revoked_at IS NOT NULL`,
      [user.id, firstDevice],
    )).rows[0].count);
    expect(revoked).toBe(2);
  });

  it('does not leave usable credentials when logout and refresh overlap', async () => {
    await openApp();
    const user = await createSubject();
    const device = await bind();
    const session = (await login(user.username, device).expect(200)).body;
    const [rotation, logout] = await whileAccountIsLocked(user.id, () => Promise.all([
      refresh(session.refreshToken),
      api().post('/v1/auth/logout').set('Authorization', auth(session.accessToken)).timeout({ deadline: 8000 }),
    ]));
    expect(logout.status).toBe(200);
    expect([200, 401]).toContain(rotation.status);
    await me(session.accessToken).expect(401);
    await refresh(session.refreshToken).expect(401);
    if (rotation.status === 200) {
      await me(rotation.body.accessToken).expect(401);
      await refresh(rotation.body.refreshToken).expect(401);
    }
  });

  it.each(['password', 'mfa'] as const)('checks newly required %s setup on refresh', async (requirement) => {
    await openApp();
    const user = await createSubject();
    const device = await bind();
    const session = (await login(user.username, device).expect(200)).body;
    await inFixtureTenant(async () => {
      if (requirement === 'mfa') {
        await fixtureAdmin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id)
          SELECT tenant_id, $1, id FROM app.roles WHERE name = 'accountant'`, [user.id]);
      }
      await fixtureAdmin.query(`UPDATE app.users SET perm_version = perm_version + 1,
        must_change_password = $2 WHERE id = $1`, [user.id, requirement === 'password']);
    });
    const rejected = await refresh(session.refreshToken).expect(403);
    expect(rejected.body.code).toBe('SETUP_REQUIRED');
    await refresh(session.refreshToken).expect(401);
    await me(session.accessToken).expect(401);
    const setup = (await login(user.username, device).expect(200)).body;
    expect(setup.refreshToken === null && setup.setup?.[requirement] === true).toBe(true);
  });

  it('records failed credentials and applies lockout with a one-connection pool', async () => {
    await openApp(1);
    const user = await createSubject();
    const device = await bind();
    for (let attempt = 0; attempt < 5; attempt++) {
      const denied = await login(user.username, device, 'deliberately-incorrect').expect(401);
      expect(denied.body.code).toBe('INVALID_CREDENTIALS');
    }
    expect((await login(user.username, device).expect(423)).body.code).toBe('ACCOUNT_LOCKED');
  });

  it('returns a bounded, sanitized error while the database pool is exhausted', async () => {
    await openApp(1);
    const user = await createSubject();
    const device = await bind();
    let release!: () => void;
    let acquired!: () => void;
    const ready = new Promise<void>((resolve) => { acquired = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const holding = db.withTenant(tenantId, async () => { acquired(); await wait; });
    try {
      await Promise.race([ready, holding]);
      const denied = await login(user.username, device).expect(503).expect('Content-Type', /application\/problem\+json/);
      expect(denied.body.code).toBe('DATABASE_UNAVAILABLE');
      expect(denied.body.detail).toBe('Database is temporarily unavailable');
    } finally {
      release();
      await holding;
    }
    await login(user.username, device).expect(200);
  });

  it('rehearses Station incident triage and recovery with a saturated database pool', async () => {
    await openApp(1);
    const { rows: stations } = await fixtureAdmin.query<{
      id: string;
      code: string;
      name: string;
    }>(
      `SELECT id, station_code AS code, display_name AS name FROM app.tenants
        WHERE station_code IN ('ALNOUR', 'SPEEDFIX') ORDER BY station_code`,
    );
    expect(stations).toHaveLength(2);
    async function signIn(station: (typeof stations)[number]) {
      const { body: device } = await api()
        .post('/v1/devices/bind')
        .send({ stationCode: station.code, platform: 'android' })
        .expect(200);
      const { body: session } = await api()
        .post('/v1/auth/login')
        .send({
          stationCode: station.code,
          username: 'karim.adel',
          deviceId: device.deviceId,
          password: fixture.seedPassword,
        })
        .expect(200);
      return { station, userId: session.user.id as string, token: session.accessToken as string };
    }
    const primary = await signIn(stations[0]);
    const peer = await signIn(stations[1]);
    // Distinct accounts reuse the same username and the same runtime connection.
    expect(primary.userId === peer.userId).toBe(false);
    const readiness = () => api().get('/v1/ready').timeout({ deadline: 8000 });
    expect((await readiness().expect(200)).body).toMatchObject({ status: 'ok', db: 'up' });

    let acquired!: () => void;
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = db.withTenant(primary.station.id, async () => {
      acquired();
      await wait;
    });
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const sentinel = 'DISPOSABLE-INCIDENT-UNTRUSTED';
    try {
      // The signal follows a real BEGIN and SET LOCAL on the only runtime connection.
      await Promise.race([ready, holding]);
      const [health, unavailable, protectedProbe] = await Promise.all([
        api().get('/v1/health').timeout({ deadline: 8000 }).expect(200),
        readiness().set('X-Request-ID', sentinel).query({ probe: sentinel }).expect(503),
        me(primary.token).timeout({ deadline: 8000 }).expect(503),
      ]);
      assertApiResponse('get', '/health', health);
      expect(health.body).toMatchObject({ status: 'degraded', db: 'down' });
      assertApiResponse('get', '/ready', unavailable);
      const expectedProblem = {
        type: 'https://errors.carservices.app/DATABASE_UNAVAILABLE',
        title: 'SERVICE_UNAVAILABLE',
        status: 503,
        code: 'DATABASE_UNAVAILABLE',
        detail: 'Database is temporarily unavailable',
      };
      expect(unavailable.body).toEqual(expectedProblem);
      expect(protectedProbe.body).toEqual(expectedProblem);
      const requestId = unavailable.headers['x-request-id'];
      expect(requestId).toMatch(/^[\da-f-]{36}$/);
      const events = log.mock.calls.map(([event]) => event).filter((event) => event?.request_id === requestId);
      expect(events).toEqual([
        {
          event: 'http_request_completed',
          service: 'station',
          request_id: requestId,
          method: 'GET',
          status: 503,
          duration_ms: expect.any(Number),
        },
      ]);
      expect(JSON.stringify(log.mock.calls).includes(sentinel)).toBe(false);
    } finally {
      release();
      log.mockRestore();
      await holding;
    }

    const recovered = await readiness().expect(200);
    assertApiResponse('get', '/ready', recovered);
    expect(recovered.body).toMatchObject({ status: 'ok', db: 'up' });
    for (const [session, other] of [
      [primary, peer],
      [peer, primary],
    ]) {
      const response = await me(session.token).set('X-Tenant-Id', other.station.id).expect(200);
      expect(response.body).toMatchObject({ id: session.userId, stationName: session.station.name });
    }
  });

  it('does not revive a setup session after logout and permits no refresh on a revoked device', async () => {
    await openApp();
    const accountant = await createSubject('accountant');
    const setupDevice = await bind();
    const setup = (await login(accountant.username, setupDevice).expect(200)).body;
    await api().post('/v1/auth/logout').set('Authorization', auth(setup.accessToken)).expect(200);
    const next = (await login(accountant.username, setupDevice).expect(200)).body;
    await me(next.accessToken).expect(200);
    await me(setup.accessToken).expect(401);

    const worker = await createSubject();
    const device = await bind();
    const session = (await login(worker.username, device).expect(200)).body;
    await inFixtureTenant(() => fixtureAdmin.query('UPDATE app.devices SET revoked_at = now() WHERE id = $1', [device]));
    await me(session.accessToken).expect(401);
    await refresh(session.refreshToken).expect(401);
  });

  it('enables MFA and completes each challenge once under concurrency', async () => {
    await openApp();
    const user = await createSubject('accountant');
    const device = await bind();
    const { accessToken } = (await login(user.username, device).expect(200)).body;
    const { secret } = (await api().post('/v1/auth/mfa/setup').set('Authorization', auth(accessToken)).expect(200)).body;
    const enroll = () => api().post('/v1/auth/mfa/enable').set('Authorization', auth(accessToken))
      .send({ code: totpCode(secret, currentStep()) }).timeout({ deadline: 8000 });
    const enrollment = await whileAccountIsLocked(user.id, () => Promise.all([enroll(), enroll()]));
    expect(enrollment.map(({ status }) => status).sort()).toEqual([200, 401]);
    const receipt = enrollment.find(({ status }) => status === 200)!.body;
    expect(Array.isArray(receipt.recoveryCodes) && receipt.recoveryCodes.length === 8).toBe(true);

    const { mfaToken } = (await login(user.username, device).expect(200)).body;
    const codes = receipt.recoveryCodes.slice(0, 2) as string[];
    const results = await whileAccountIsLocked(user.id, () => Promise.all(codes.map((code) => verifyMfa(mfaToken, code))));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(results.find(({ status }) => status === 401)?.body.code).toBe('MFA_EXPIRED');
    const winner = results.findIndex(({ status }) => status === 200);
    expect(results[winner].body.recoveryCodeUsed).toBe(true);

    const next = (await login(user.username, device).expect(200)).body;
    expect((await verifyMfa(next.mfaToken, codes[winner]).expect(401)).body.code).toBe('MFA_INVALID');
    expect((await verifyMfa(next.mfaToken, codes[1 - winner]).expect(200)).body.recoveryCodeUsed).toBe(true);
  });

  it.each(['logout', 'logout-all', 'password'] as const)('records a failed code and invalidates the pending challenge on %s', async (operation) => {
    await openApp(1);
    const user = await createSubject('accountant');
    const device = await bind();
    const setup = (await login(user.username, device).expect(200)).body;
    const { secret } = (await api().post('/v1/auth/mfa/setup').set('Authorization', auth(setup.accessToken)).expect(200)).body;
    const session = (await api().post('/v1/auth/mfa/enable').set('Authorization', auth(setup.accessToken))
      .send({ code: totpCode(secret, currentStep()) }).expect(200)).body;
    const { mfaToken } = (await login(user.username, device).expect(200)).body;
    const challengeHash = createHash('sha256').update(mfaToken).digest('hex');
    const denied = await verifyMfa(mfaToken, '0000-0000').expect(401);
    expect(denied.body.code).toBe('MFA_INVALID');

    async function pendingChallenge() {
      return db.withTenant(tenantId, async (client) => {
        const { rows: [stored] } = await client.query<{ pending: boolean; hashed: boolean; failures: number }>(`
          SELECT consumed_at IS NULL AS pending, token_hash = $3 AS hashed,
                 (SELECT count(*)::int FROM app.login_attempts WHERE username = $4 AND reason = 'bad_mfa') AS failures
            FROM app.station_mfa_challenges WHERE user_id = $1 AND device_id = $2`, [user.id, device, challengeHash, user.username]);
        return stored;
      });
    }
    expect(await pendingChallenge()).toEqual({ pending: true, hashed: true, failures: 1 });

    const action = api().post(`/v1/auth/${operation}`).set('Authorization', auth(session.accessToken));
    if (operation === 'password') action.send({ currentPassword: fixture.seedPassword, newPassword: `Replacement!${randomUUID()}` });
    await action.expect(200);
    expect((await pendingChallenge()).pending).toBe(false);
    expect((await verifyMfa(mfaToken, session.recoveryCodes[0]).expect(401)).body.code).toBe('MFA_EXPIRED');
  });
});
