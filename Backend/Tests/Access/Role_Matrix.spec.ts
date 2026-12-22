/**
 * Role_Matrix.spec.ts - every default role against every guarded action.
 *   1. GET /v1/auth/me returns exactly the role's permission set (the app builds its menus from this list, nothing else).
 *   2. For each probe: a role holding ALL required permissions gets anything but 403; a role missing one gets 403.
 *      Probes use random ids or invalid bodies, so an allowed call ends in 400 / 404 / 422 and changes nothing.
 *   3. Branch scope: a branch manager / cashier cannot reach another branch's drawer.
 * The same table is written out as Docs/Role_Matrix.md.
 */
import { activateLink } from '../Helpers/Account_Links';
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ROLE_PERMS } from '../../src/Common/Rbac/Default_Roles';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Probe { name: string; method: Method; path: (ctx: { branchId: string }) => string; needs: string[]; body?: object }

const X = '00000000-0000-7000-8000-000000000000';   // valid uuid that never exists
const DAY = new Date().toISOString().slice(0, 10);

/** Station-side actions grouped like the app's menus. */
export const PROBES: Probe[] = [
  // team
  { name: 'List workers', method: 'get', path: () => '/v1/workers', needs: ['workers.view'] },
  { name: 'Add worker', method: 'post', path: () => '/v1/workers', needs: ['workers.create'], body: {} },
  { name: 'Edit worker', method: 'patch', path: () => `/v1/workers/${X}`, needs: ['workers.update'], body: {} },
  { name: 'Deactivate worker', method: 'post', path: () => `/v1/workers/${X}/deactivate`, needs: ['workers.deactivate'], body: {} },
  { name: 'Reset worker face', method: 'delete', path: () => `/v1/workers/${X}/face`, needs: ['workers.face.enroll'] },
  { name: 'Roles list', method: 'get', path: () => '/v1/roles', needs: ['roles.manage'] },
  { name: 'Change a user\'s roles', method: 'put', path: () => `/v1/users/${X}/roles`, needs: ['roles.manage'], body: {} },
  { name: 'Add branch', method: 'post', path: () => '/v1/branches', needs: ['branches.manage'], body: {} },
  // attendance
  { name: 'My attendance', method: 'get', path: () => '/v1/attendance/me', needs: ['attendance.checkin'] },
  { name: 'Attendance board', method: 'get', path: () => '/v1/attendance/board', needs: ['attendance.view'] },
  { name: 'Manual attendance', method: 'post', path: () => '/v1/attendance/manual', needs: ['attendance.correct'], body: {} },
  // orders & customers
  { name: 'Orders list', method: 'get', path: () => '/v1/orders', needs: ['orders.view'] },
  { name: 'New order', method: 'post', path: () => '/v1/orders', needs: ['orders.create'], body: {} },
  { name: 'Cancel order', method: 'post', path: () => `/v1/orders/${X}/cancel`, needs: ['orders.cancel'], body: {} },
  { name: 'Customers list', method: 'get', path: () => '/v1/customers', needs: ['customers.view'] },
  { name: 'Add customer', method: 'post', path: () => '/v1/customers', needs: ['customers.create'], body: {} },
  { name: 'Merge customers', method: 'post', path: () => `/v1/customers/${X}/merge`, needs: ['customers.delete'], body: {} },
  // catalogue & tax
  { name: 'Add service', method: 'post', path: () => '/v1/services', needs: ['catalog.manage'], body: {} },
  { name: 'Change tax rate', method: 'put', path: () => '/v1/tax-rates/ZZ', needs: ['tax.manage'], body: {} },
  // money
  { name: 'Take payment', method: 'post', path: () => `/v1/orders/${X}/checkout`, needs: ['payments.record'], body: {} },
  { name: 'Payments list', method: 'get', path: () => '/v1/money/movements?branchId=' + X, needs: ['payments.view'] },
  { name: 'Refund', method: 'post', path: () => `/v1/receipts/${X}/refunds`, needs: ['finance.correct'], body: {} },
  { name: 'Cash drawer', method: 'get', path: (c) => `/v1/cash-drawer?branchId=${c.branchId}`, needs: ['cash.close'] },
  { name: 'Journal', method: 'get', path: () => '/v1/journal-entries', needs: ['reports.finance'] },
  { name: 'Lock month', method: 'post', path: () => '/v1/periods/bad/lock', needs: ['accounting.manage'], body: {} },
  // reports
  { name: 'Owner dashboard', method: 'get', path: () => '/v1/dashboard/owner', needs: ['reports.operations'] },
  { name: 'Performance', method: 'get', path: () => `/v1/reports/performance?from=${DAY}&to=${DAY}`, needs: ['reports.operations'] },
  { name: 'Finance dashboard', method: 'get', path: () => `/v1/dashboard/finance?from=${DAY}&to=${DAY}`, needs: ['reports.finance'] },
  // data & system
  { name: 'Excel: customers', method: 'get', path: () => '/v1/exports/customers', needs: ['data.export', 'customers.view'] },
  { name: 'Excel: journal', method: 'get', path: () => '/v1/exports/journal', needs: ['data.export', 'reports.finance'] },
  { name: 'Activity log', method: 'get', path: () => '/v1/audit', needs: ['audit.view'] },
  { name: 'Station settings (change)', method: 'patch', path: () => '/v1/station/settings', needs: ['settings.manage'], body: { color: 'red' } },
  { name: 'Plan & usage', method: 'get', path: () => '/v1/station/plan', needs: ['settings.manage'] },
  { name: 'Support access', method: 'get', path: () => '/v1/station/support-access', needs: ['support_access.grant'] },
  // everyone
  { name: 'Notifications', method: 'get', path: () => '/v1/notifications', needs: [] },
  { name: 'Station settings (read)', method: 'get', path: () => '/v1/station/settings', needs: [] },
  { name: 'Services list', method: 'get', path: () => '/v1/services', needs: [] },
];

const ROLES = ['owner', 'branch_manager', 'accountant', 'cashier', 'worker'] as const;

describeDb('Role matrix: owner, branch manager, accountant, cashier, worker', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station;
  const auth: Record<string, Record<string, string>> = {};
  let branchId = ''; let otherBranch = '';
  const S = () => request(app.getHttpServer());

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
    A = await createTestStation(admin, crypto, `RM${RUN}`, 'pro');

    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(A.secret, currentStep()) }).expect(200);
    auth.owner = { Authorization: `Bearer ${ok.body.accessToken}` };

    branchId = (await S().post('/v1/branches').set(auth.owner).send({ name: 'Shuwaikh', receiptPrefix: 'SH', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    otherBranch = (await S().post('/v1/branches').set(auth.owner).send({ name: 'Kaifan', receiptPrefix: 'KF', geofence: { lat: 29.33, lng: 47.97, radiusM: 100 } }).expect(201)).body.id;
    let phone = 52230001;
    for (const role of ROLES.filter((r) => r !== 'owner')) auth[role] = await staff(role, `+965${phone++}`);
  }, 240_000);

  afterAll(async () => {
    if (admin) {
      if (A) await eraseTestStation(admin, A.id).catch(() => admin.query('ROLLBACK'));
      await admin.end();
    }
    await app?.close();
  }, 180_000);

  async function staff(role: string, phone: string) {
    const title = role.replace('_', ' ');
    const created = await S().post('/v1/workers').set(auth.owner).set({ 'Idempotency-Key': randomUUID() }).send({
      fullNameEn: `${title} ${RUN}`, phone, jobTitle: title, branchIds: [branchId], primaryBranchId: branchId, role,
    }).expect(201);
    const device = (await admin.query<{ id: string }>(
      `INSERT INTO app.devices (tenant_id, platform, model, os_version, app_version) VALUES ($1,'android',$2,'14','test') RETURNING id`,
      [A.id, `jest-${phone}`])).rows[0].id;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: device, username: created.body.worker.username, password: (await activateLink(S, created.body)) }).expect(200);
    const changed = await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, created.body)), newPassword: `${role.replace('_', '')}-${RUN}-Own#7` }).expect(200);
    let token = changed.body.accessToken as string;
    if (changed.body.setup?.mfa) {
      const a = { Authorization: `Bearer ${token}` };
      const setup = await S().post('/v1/auth/mfa/setup').set(a).expect(200);
      token = (await S().post('/v1/auth/mfa/enable').set(a).send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200)).body.accessToken;
    }
    return { Authorization: `Bearer ${token}` };
  }

  it.each(ROLES)('%s: /v1/auth/me lists exactly the role permissions', async (role) => {
    const me = await S().get('/v1/auth/me').set(auth[role]).expect(200);
    // the seed station subscribes to every feature: real permissions = the role's, plus one "feature.<code>" per feature
    expect(me.body.permissions.filter((p: string) => !p.startsWith('feature.')).sort()).toEqual([...ROLE_PERMS[role]].sort());
    expect(me.body.permissions.filter((p: string) => p.startsWith('feature.')).sort()).toEqual(me.body.features.map((f: string) => `feature.${f}`).sort());
    expect(me.body.roles).toContain(role);
  });

  it.each(ROLES)('%s: allowed actions pass the guard, everything else is refused with 403', async (role) => {
    const held = new Set(ROLE_PERMS[role]);
    const wrong: string[] = [];
    for (const p of PROBES) {
      const allowed = p.needs.every((n) => held.has(n));
      let call = S()[p.method](p.path({ branchId })).set(auth[role]).set({ 'Idempotency-Key': randomUUID() });
      if (p.body) call = call.send(p.body);
      const res = await call;
      if (res.status >= 500) wrong.push(`${p.name}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      else if (allowed && res.status === 403) wrong.push(`${p.name}: expected allowed, got 403 ${res.body.code}`);
      else if (!allowed && res.status !== 403) wrong.push(`${p.name}: expected 403, got ${res.status}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('branch scope: staff of one branch cannot open another branch\'s drawer', async () => {
    for (const role of ['branch_manager', 'cashier'] as const) {
      await S().get(`/v1/cash-drawer?branchId=${branchId}`).set(auth[role]).expect(200);
      const other = await S().get(`/v1/cash-drawer?branchId=${otherBranch}`).set(auth[role]);
      expect([403, 404]).toContain(other.status);
    }
    await S().get(`/v1/cash-drawer?branchId=${otherBranch}`).set(auth.owner).expect(200);
    await S().get(`/v1/cash-drawer?branchId=${otherBranch}`).set(auth.accountant).expect(200);
  });
});
