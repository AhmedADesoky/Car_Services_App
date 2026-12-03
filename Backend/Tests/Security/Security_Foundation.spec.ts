/**
 * Security_Foundation.spec.ts - Phase 1 quality gate (Docs/Team_Plan/Sources/11_Implementation_Phases_Plan.md):
 *   - duplicate POST with the same Idempotency-Key never creates twice (also when sent concurrently)
 *   - the station audit chain verifies, and a tampered row is detected; the API role cannot edit it
 *   - secrets are encrypted at rest with the station key (2FA secret, phone number, outbox payload)
 *   - outbox: rolled-back work sends nothing; failed deliveries are retried
 *   - forgot password by SMS code (no account discovery, limited tries) + owner unlock of a locked worker
 * Needs a migrated + seeded database (station ALNOUR). Throwaway accounts are created and removed again.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { Client, Pool } from 'pg';
import request from 'supertest';

process.env.OUTBOX_RELAY = 'off';   // the test drives the relay itself

const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;

const RUN = Date.now().toString(36);
const STATION = 'ALNOUR';
const MANAGER = `sec.m.${RUN}`;
const WORKER = `sec.w.${RUN}`;
const PASSWORD = `Sec-${RUN}-Pass#1`;
const WORKER_PHONE = '+96550001234';

describeDb('Phase 1 security foundation', () => {
  let app: INestApplication;
  let admin: Client;
  let appRole: Pool;
  let tenantId = '';
  let managerId = '';
  let workerId = '';
  let customRoleId = '';
  const createdRoleNames: string[] = [];
  const sent: Array<{ to: string; text: string; template: string }> = [];
  let failNextMessage = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let relay: any; let crypto: any; let outbox: any; let db: any;
  const S = () => request(app.getHttpServer());

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { testMessageSink } = await import('../../src/Common/Messaging/Messaging');
    const { Outbox, Outbox_Relay } = await import('../../src/Common/Outbox/Outbox');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    const { Db_Client } = await import('../../src/Common/Database/Db_Client');
    const { phoneColumns } = await import('../../src/Common/Security/Phone_Crypto');
    testMessageSink.capture = (m) => {
      // only THIS test's SMS: other suites share the database queue
      if (failNextMessage && m.to === WORKER_PHONE) { failNextMessage = false; throw new Error('provider down (test)'); }
      sent.push({ to: m.to, text: m.text, template: m.template });
    };

    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    relay = app.get(Outbox_Relay); crypto = app.get(Crypto_Service); outbox = app.get(Outbox); db = app.get(Db_Client);

    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    appRole = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, ssl: migrationConfig().ssl });
    tenantId = (await admin.query<{ id: string }>(`SELECT id FROM app.tenants WHERE station_code = $1`, [STATION])).rows[0].id;
    await relay.drainOnce(100, tenantId);             // start from an empty queue (this station only)
    sent.length = 0;

    // a manager in a custom role (custom roles do not need 2FA) and a worker with a phone number
    const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
    customRoleId = (await admin.query<{ id: string }>(
      `INSERT INTO app.roles (tenant_id, name, is_system) VALUES ($1,$2,false) RETURNING id`, [tenantId, `sec_mgr_${RUN}`])).rows[0].id;
    await admin.query(`INSERT INTO app.role_permissions (tenant_id, role_id, permission_code) SELECT $1, $2, unnest($3::text[])`,
      [tenantId, customRoleId, ['roles.manage', 'workers.update', 'audit.view', 'workers.view']]);
    const mk = async (username: string) => (await admin.query<{ id: string }>(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, status, locale) VALUES ($1,$2::text,$2::text,$3,'active','en') RETURNING id`,
      [tenantId, username, hash])).rows[0].id;
    managerId = await mk(MANAGER);
    workerId = await mk(WORKER);
    await admin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) VALUES ($1,$2,$3)`, [tenantId, managerId, customRoleId]);
    await admin.query(`INSERT INTO app.user_roles (tenant_id, user_id, role_id) SELECT $1, $2, id FROM app.roles WHERE tenant_id = $1 AND name = 'worker'`,
      [tenantId, workerId]);
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const phone = await phoneColumns(crypto, admin as never, tenantId, workerId, WORKER_PHONE);
    await admin.query(`UPDATE app.users SET phone_e164 = $2, phone_hash = $3 WHERE id = $1`, [workerId, phone.phone_e164, phone.phone_hash]);
    await admin.query('COMMIT');
  }, 90_000);

  afterAll(async () => {
    if (admin) {
      await relay?.drainOnce(100, tenantId).catch(() => undefined);
      await (await import('../Helpers/Test_Station')).releaseSeedTestDevices(admin).catch(() => undefined);
      for (const id of [managerId, workerId].filter(Boolean)) {
        await admin.query(`DELETE FROM app.refresh_tokens WHERE user_id = $1`, [id]);
        await admin.query(`UPDATE app.devices SET user_id = NULL WHERE user_id = $1`, [id]);
        await admin.query(`DELETE FROM app.users WHERE id = $1`, [id]);
      }
      await admin.query(`DELETE FROM app.roles WHERE tenant_id = $1 AND (id = $2 OR name = ANY($3::text[]))`, [tenantId, customRoleId, createdRoleNames]);
      // revoke this run's phones so they do not count against the station's new-device limit
      await admin.query(`UPDATE app.devices SET revoked_at = now() WHERE id = ANY($1::uuid[])`, [devices]);
      await admin.end();
    }
    await appRole?.end();
    await app?.close();
  });

  const devices: string[] = [];
  const bind = async () => {
    const id = (await S().post('/v1/devices/bind').send({ stationCode: STATION, platform: 'android', model: 'jest' }).expect(200)).body.deviceId as string;
    devices.push(id);
    return id;
  };
  const login = (deviceId: string, username: string, password: string) =>
    S().post('/v1/auth/login').send({ stationCode: STATION, deviceId, username, password });
  let auth: Record<string, string> = {};
  let managerDevice = '';

  it('manager signs in with a full session', async () => {
    managerDevice = await bind();
    const res = await login(managerDevice, MANAGER, PASSWORD).expect(200);
    expect(res.body.refreshToken).toBeTruthy();
    auth = { Authorization: `Bearer ${res.body.accessToken}` };
  });

  /* ------------------------------------------------------------------------------------ idempotency */

  const roleBody = (name: string) => ({ name, permissions: ['workers.view'] });
  const roleCount = async (name: string) =>
    Number((await admin.query<{ n: string }>(`SELECT count(*) AS n FROM app.roles WHERE tenant_id = $1 AND name = $2`, [tenantId, name])).rows[0].n);

  it('same key twice: created once, second answer is a replay', async () => {
    const name = `idem_a_${RUN}`; createdRoleNames.push(name);
    const key = randomUUID();
    const first = await S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(name)).expect(201);
    expect(first.headers['idempotent-replayed']).toBe('false');
    const second = await S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(name)).expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await roleCount(name)).toBe(1);
  });

  it('same key sent 6 times at once: still created exactly once, everyone gets the same answer', async () => {
    const name = `idem_b_${RUN}`; createdRoleNames.push(name);
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(name))));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'false')).toHaveLength(1);
    expect(await roleCount(name)).toBe(1);
  });

  it('same key with a different body is refused; client errors are replayed too', async () => {
    const name = `idem_a_${RUN}`;
    const key = randomUUID();
    const conflict = await S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(name)).expect(409);
    expect(conflict.body.code).toBe('ROLE_EXISTS');
    const replayed = await S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(name)).expect(409);
    expect(replayed.headers['idempotent-replayed']).toBe('true');
    const reused = await S().post('/v1/roles').set(auth).set('Idempotency-Key', key).send(roleBody(`other_${RUN}`)).expect(422);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const bad = await S().post('/v1/roles').set(auth).set('Idempotency-Key', 'short').send(roleBody(`x_${RUN}`)).expect(400);
    expect(bad.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('measures the idempotency overhead (reported; the < 5 ms p95 budget is checked in CI next to the database)', async () => {
    const overhead: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await S().post(`/v1/users/${workerId}/sign-out`).set(auth).set('Idempotency-Key', randomUUID()).expect(200);
      overhead.push(Number(res.headers['x-idempotency-overhead-ms']));
    }
    overhead.sort((a, b) => a - b);
    const p95 = overhead[Math.ceil(overhead.length * 0.95) - 1];
    console.log(`idempotency overhead ms: median ${overhead[6].toFixed(2)}, p95 ${p95.toFixed(2)} (2 extra statements per write)`);
    expect(overhead.every((v) => Number.isFinite(v))).toBe(true);
  });

  /* ---------------------------------------------------------------------------------------- audit */

  it('audit log lists the changes and the chain verifies', async () => {
    const list = await S().get('/v1/audit?limit=20').set(auth).expect(200);
    const actions = list.body.items.map((i: { action: string }) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['role.create', 'user.sign_out']));
    // other test suites may write to the same station at the same time: look for THIS manager's entry
    expect(list.body.items.some((i: { action: string; actorUserId: string }) => i.action === 'role.create' && i.actorUserId === managerId)).toBe(true);
    const verify = await S().get('/v1/audit/verify').set(auth).expect(200);
    expect(verify.body.brokenAt).toBeNull();
    expect(verify.body.checked).toBeGreaterThan(0);
  });

  it('the API role cannot change or delete audit rows', async () => {
    const c = await appRole.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await expect(c.query(`UPDATE app.audit_logs SET details = '{}' WHERE tenant_id = $1`, [tenantId])).rejects.toThrow(/permission denied/);
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
    await expect(admin.query(`DELETE FROM app.audit_logs WHERE tenant_id = $1`, [tenantId])).rejects.toThrow(/append-only/);
  });

  it('a tampered audit row is detected by verify', async () => {
    const { rows: [last] } = await admin.query<{ seq: string; details: unknown }>(
      `SELECT seq, details FROM app.audit_logs WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1`, [tenantId]);
    const tamper = async (details: unknown) => {
      await admin.query('BEGIN');
      await admin.query('ALTER TABLE app.audit_logs DISABLE TRIGGER audit_logs_append_only');
      await admin.query(`UPDATE app.audit_logs SET details = $3 WHERE tenant_id = $1 AND seq = $2`, [tenantId, last.seq, JSON.stringify(details)]);
      await admin.query('ALTER TABLE app.audit_logs ENABLE TRIGGER audit_logs_append_only');
      await admin.query('COMMIT');
    };
    await tamper({ forged: true });
    try {
      const broken = await S().get('/v1/audit/verify').set(auth).expect(200);
      expect(broken.body.brokenAt).toBe(Number(last.seq));
    } finally {
      await tamper(last.details);
    }
    expect((await S().get('/v1/audit/verify').set(auth).expect(200)).body.brokenAt).toBeNull();
  });

  /* ----------------------------------------------------------------------------- encryption at rest */

  it('secrets are encrypted with the station key and cannot be opened as another station', async () => {
    await S().post('/v1/auth/mfa/setup').set(auth).expect(200);
    const { rows: [u] } = await admin.query<{ mfa_pending_secret: Buffer; phone_e164: Buffer }>(
      `SELECT u.mfa_pending_secret, w.phone_e164 FROM app.users u, app.users w WHERE u.id = $1 AND w.id = $2`, [managerId, workerId]);
    expect(u.mfa_pending_secret.subarray(0, 2).toString()).toBe('K1');
    expect(u.phone_e164.toString('latin1')).not.toContain('50001234');
    const keys = await admin.query(`SELECT 1 FROM app.tenant_keys WHERE tenant_id = $1 AND status = 'active'`, [tenantId]);
    expect(keys.rowCount).toBeGreaterThan(0);
    const other = (await admin.query<{ id: string }>(`SELECT id FROM app.tenants WHERE id <> $1 AND status <> 'deleted' LIMIT 1`, [tenantId])).rows[0];
    if (other) {
      await expect(db.withTenant(other.id, (c: unknown) => crypto.decrypt(c, other.id, u.phone_e164, `user.phone:${workerId}`))).rejects.toThrow();
    }
    const mine = await db.withTenant(tenantId, (c: unknown) => crypto.decrypt(c, tenantId, u.phone_e164, `user.phone:${workerId}`));
    expect(mine).toBe(WORKER_PHONE);
  });

  /* -------------------------------------------------------------------------------------- outbox */

  it('outbox: work that rolls back sends nothing', async () => {
    const dedupe = `rollback-test-${RUN}`;
    await expect(db.withTenant(tenantId, async (c: unknown) => {
      await outbox.enqueue(c, tenantId, 'message.send', { channel: 'sms', to: '+96500000000', template: 'otp', text: 'never' }, dedupe);
      throw new Error('business step failed');
    })).rejects.toThrow('business step failed');
    const n = await admin.query(`SELECT 1 FROM app.outbox WHERE tenant_id = $1 AND dedupe_key = $2`, [tenantId, dedupe]);
    expect(n.rowCount).toBe(0);
  });

  /* -------------------------------------------------------------------- forgot password + unlock */

  let workerDevice = '';
  const WORKER_NEW = `Worker-${RUN}-New#9`;

  it('forgot password: same answer for unknown accounts; the code goes out through the outbox, encrypted', async () => {
    workerDevice = await bind();
    const known = await S().post('/v1/auth/password/forgot').send({ stationCode: STATION, deviceId: workerDevice, username: WORKER }).expect(202);
    const unknown = await S().post('/v1/auth/password/forgot').send({ stationCode: STATION, deviceId: workerDevice, username: `nobody.${RUN}` }).expect(202);
    expect(unknown.body).toEqual(known.body);
    const { rows: [row] } = await admin.query<{ payload_enc: Buffer; status: string }>(
      `SELECT payload_enc, status FROM app.outbox WHERE tenant_id = $1 AND dedupe_key LIKE 'password_reset:%' ORDER BY created_at DESC LIMIT 1`, [tenantId]);
    expect(row.status).toBe('pending');
    expect(row.payload_enc.toString('latin1')).not.toContain('50001234');

    failNextMessage = true;                                    // provider down: retried later, not lost
    const mine = () => sent.find((m) => m.template === 'password_reset' && m.to === WORKER_PHONE);
    for (let i = 0; i < 5 && failNextMessage; i++) await relay.drainOnce(20, tenantId);
    expect(failNextMessage).toBe(false);                       // our SMS failed once...
    expect(mine()).toBeUndefined();
    const retry = await admin.query<{ attempts: number; status: string }>(
      `SELECT attempts, status FROM app.outbox WHERE tenant_id = $1 AND dedupe_key LIKE 'password_reset:%' ORDER BY created_at DESC LIMIT 1`, [tenantId]);
    expect(retry.rows[0]).toEqual({ attempts: 1, status: 'pending' });   // ...and is queued again, not lost
    await admin.query(`UPDATE app.outbox SET next_attempt_at = now() WHERE tenant_id = $1 AND status = 'pending'`, [tenantId]);
    for (let i = 0; i < 5 && !mine(); i++) await relay.drainOnce(20, tenantId);
    const sms = mine();
    expect(sms?.text).toMatch(/\b\d{6}\b/);
    const done = await admin.query<{ status: string; size: number }>(
      `SELECT status, length(payload_enc) AS size FROM app.outbox WHERE tenant_id = $1 AND dedupe_key LIKE 'password_reset:%' ORDER BY created_at DESC LIMIT 1`, [tenantId]);
    expect(done.rows[0]).toEqual({ status: 'done', size: 0 });   // payload erased after delivery
  });

  it('reset: wrong code refused, right code sets the password once', async () => {
    const code = sent.filter((m) => m.template === 'password_reset').pop()!.text.match(/\b(\d{6})\b/)![1];
    const wrong = code === '000000' ? '111111' : '000000';
    const body = { stationCode: STATION, deviceId: workerDevice, username: WORKER, newPassword: WORKER_NEW };
    expect((await S().post('/v1/auth/password/reset').send({ ...body, code: wrong }).expect(401)).body.code).toBe('RESET_INVALID');
    await S().post('/v1/auth/password/reset').send({ ...body, code }).expect(200);
    await S().post('/v1/auth/password/reset').send({ ...body, code }).expect(401);           // single use
    await login(workerDevice, WORKER, WORKER_NEW).expect(200);
    await login(workerDevice, WORKER, PASSWORD).expect(401);
  });

  it('reset: 5 wrong codes lock that code', async () => {
    await S().post('/v1/auth/password/forgot').send({ stationCode: STATION, deviceId: workerDevice, username: WORKER }).expect(202);
    const body = { stationCode: STATION, deviceId: workerDevice, username: WORKER, newPassword: `${WORKER_NEW}x`, code: '999999' };
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await S().post('/v1/auth/password/reset').send(body)).status);
    expect(statuses.slice(0, 4).every((s) => s === 401)).toBe(true);
    expect(statuses[4]).toBe(429);
  });

  it('owner/manager unlock: a locked worker can sign in again at once', async () => {
    for (let i = 0; i < 5; i++) await login(workerDevice, WORKER, 'wrong-password');
    expect((await login(workerDevice, WORKER, WORKER_NEW).expect(423)).body.code).toBe('ACCOUNT_LOCKED');
    await S().post(`/v1/users/${workerId}/unlock`).set(auth).expect(200);
    await login(workerDevice, WORKER, WORKER_NEW).expect(200);
    const list = await S().get('/v1/audit?action=user.unlock&limit=5').set(auth).expect(200);
    expect(list.body.items[0]).toMatchObject({ action: 'user.unlock', targetId: workerId, actorUserId: managerId });
    expect((await S().get('/v1/audit/verify').set(auth).expect(200)).body.brokenAt).toBeNull();
  });
});
