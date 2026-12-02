import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable } from '../../Database/Testing/Disposable_Db';
import { currentStep, totpCode } from '../../src/Common/Security/Totp';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

type Profile_Options = { userId?: string; branchId?: string; status?: string };

describe('Worker directory over the Station runtime login', () => {
  let admin: Client;
  let app: INestApplication;
  let tenant: string;
  let foreignTenant: string;
  let branch: string;
  let otherBranch: string;
  let local: string;
  let multiBranch: string;
  let unmatchedPrimary: string;
  let noAccount: string;
  let foreign: string;
  let localAccount: string;
  let workerUsername: string;
  let workerRole: string;
  let accountantRole: string;
  let ownerAccount: string;
  let ownerToken: string;
  let managerToken: string;
  let workerToken: string;
  let accountantToken: string;
  let hash: string;
  const password = `Synthetic-${randomUUID()}#27`;
  const api = () => request(app.getHttpServer());
  const read = (path: string, token: string) => api().get(`/v1${path}`).set('Authorization', `Bearer ${token}`);

  async function createAccount(role: string, branches: string[] = []) {
    const username = `worker-dir.${randomUUID()}`;
    const {
      rows: [account],
    } = await admin.query<{ id: string }>(
      `INSERT INTO app.users (tenant_id, username, display_name, password_hash, locale)
       VALUES ($1,$2,'Synthetic account',$3,'en') RETURNING id`,
      [tenant, username, hash],
    );
    await admin.query(
      `INSERT INTO app.user_roles (tenant_id, user_id, role_id)
      SELECT tenant_id, $2, id FROM app.roles WHERE tenant_id = $1 AND name = $3`,
      [tenant, account.id, role],
    );
    await admin.query(
      `INSERT INTO app.worker_branches (tenant_id, user_id, branch_id)
      SELECT $1, $2, unnest($3::uuid[])`,
      [tenant, account.id, branches],
    );
    return { id: account.id, username };
  }

  async function addProfile(tid: string, code: string, { userId, branchId, status = 'active' }: Profile_Options = {}) {
    const {
      rows: [profile],
    } = await admin.query<{ id: string }>(
      `INSERT INTO app.worker_profiles
        (tenant_id, user_id, primary_branch_id, employee_code, full_name_en, full_name_ar,
         status, employment_type, national_id, mobile_e164, pay_base, pay_hourly, commission_pct, deactivation_reason)
       VALUES ($1,$2,$3,$4,'Fixture Directory','ملف تجريبي',$5,'full_time',$6,$6,1234,95,15,'synthetic') RETURNING id`,
      [tid, userId ?? null, branchId ?? null, code, status, Buffer.from('synthetic ciphertext')],
    );
    return profile.id;
  }

  async function signIn(username: string): Promise<{ token: string; deviceId: string; refreshToken: string }> {
    const bound = await api().post('/v1/devices/bind').send({ stationCode: 'ALNOUR', platform: 'android' }).expect(200);
    const login = await api()
      .post('/v1/auth/login')
      .send({ stationCode: 'ALNOUR', deviceId: bound.body.deviceId, username, password })
      .expect(200);
    const deviceId = bound.body.deviceId as string;
    if (!login.body.setup) return { token: login.body.accessToken, deviceId, refreshToken: login.body.refreshToken };
    const setup = await api()
      .post('/v1/auth/mfa/setup')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    const enabled = await api()
      .post('/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ code: totpCode(setup.body.secret, currentStep()) })
      .expect(200);
    return { token: enabled.body.accessToken, deviceId, refreshToken: enabled.body.refreshToken };
  }

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
    const ids = await admin.query<{ id: string; station_code: string }>(
      "SELECT id, station_code FROM app.tenants WHERE station_code IN ('ALNOUR', 'SPEEDFIX')",
    );
    tenant = ids.rows.find(({ station_code }) => station_code === 'ALNOUR')!.id;
    foreignTenant = ids.rows.find(({ station_code }) => station_code === 'SPEEDFIX')!.id;
    const branches = await admin.query<{ id: string }>(
      "INSERT INTO app.branches (tenant_id, name) VALUES ($1,'Worker scope A'),($1,'Worker scope B') RETURNING id",
      [tenant],
    );
    [branch, otherBranch] = branches.rows.map(({ id }) => id);
    workerRole = (
      await admin.query<{ id: string }>("SELECT id FROM app.roles WHERE tenant_id = $1 AND name = 'worker'", [tenant])
    ).rows[0].id;
    accountantRole = (
      await admin.query<{ id: string }>("SELECT id FROM app.roles WHERE tenant_id = $1 AND name = 'accountant'", [
        tenant,
      ])
    ).rows[0].id;
    hash = await argon2.hash(password);
    const owner = await createAccount('owner');
    const manager = await createAccount('branch_manager', [branch]);
    const worker = await createAccount('worker', [branch]);
    const accountant = await createAccount('accountant');
    const multi = await createAccount('worker', [branch, otherBranch]);
    const otherPrimary = await createAccount('worker', [branch]);
    ownerAccount = owner.id;
    workerUsername = worker.username;
    localAccount = worker.id;
    local = await addProfile(tenant, 'W-MAIN', { userId: worker.id, branchId: branch });
    multiBranch = await addProfile(tenant, 'W-MULTI', { userId: multi.id, branchId: branch });
    unmatchedPrimary = await addProfile(tenant, 'W-OTHER', { userId: otherPrimary.id, branchId: otherBranch });
    noAccount = await addProfile(tenant, 'W-UNLINKED', { branchId: branch, status: 'invited' });
    foreign = await addProfile(foreignTenant, 'W-MAIN');

    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({
      logger: false,
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    ownerToken = (await signIn(owner.username)).token;
    managerToken = (await signIn(manager.username)).token;
    workerToken = (await signIn(worker.username)).token;
    accountantToken = (await signIn(accountant.username)).token;
  });

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it('filters and paginates with stable Worker IDs, including authorized accountless profiles', async () => {
    const query = `/workers?limit=2&q=fixture&branch=${branch}`;
    const first = await read(query, ownerToken).expect(200);
    assertApiResponse('get', '/workers', first);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.items).toHaveLength(2);
    const second = await read(`${query}&cursor=${first.body.nextCursor}`, ownerToken).expect(200);
    expect(second.body.nextCursor).toBeNull();
    expect([...first.body.items, ...second.body.items].map(({ id }) => id)).toEqual(
      [local, multiBranch, unmatchedPrimary, noAccount].sort(),
    );
    const filtered = await read(`/workers?role=${workerRole}&status=active&q=w-main`, accountantToken).expect(200);
    expect(filtered.body.items.map(({ id }: { id: string }) => id)).toEqual([local]);
    expect((await read('/workers?q=%25', ownerToken).expect(200)).body.items).toEqual([]);
    for (const path of [
      `/workers?cursor=${foreign}`,
      `/workers?status=invited&cursor=${local}`,
      '/workers?limit=101',
    ]) {
      const invalid = await read(path, ownerToken).expect(400);
      assertApiResponse('get', '/workers', invalid);
    }
  });

  it('refuses partial branch coverage, unverified primary branches and foreign profile IDs', async () => {
    const scoped = await read('/workers', managerToken).expect(200);
    expect(scoped.body.items.map(({ id }: { id: string }) => id)).toEqual([local]);
    for (const id of [foreign, noAccount, multiBranch, unmatchedPrimary, localAccount]) {
      const denied = await read(`/workers/${id}`, managerToken).expect(404);
      assertApiResponse('get', '/workers/{id}', denied);
      expect(denied.body.code).toBe('WORKER_NOT_FOUND');
    }
    await read(`/workers/${foreign}`, ownerToken).expect(404);
    await read(`/workers?cursor=${multiBranch}`, managerToken).expect(400);
    await read('/workers', workerToken).expect(403);
    await api().get('/v1/workers').expect(401);
  });

  it('returns an allowlisted response for Owners and Accountants and the authenticated self view', async () => {
    for (const token of [ownerToken, accountantToken, managerToken]) {
      const detail = await read(`/workers/${local}`, token).expect(200);
      assertApiResponse('get', '/workers/{id}', detail);
      expect(detail.body).toEqual({
        id: local,
        employeeCode: 'W-MAIN',
        fullNameAr: 'ملف تجريبي',
        fullNameEn: 'Fixture Directory',
        jobTitle: null,
        employmentType: 'full_time',
        status: 'active',
        primaryBranchId: branch,
      });
    }
    const self = await read('/me', workerToken).expect(200);
    assertApiResponse('get', '/me', self);
    expect(self.body).toMatchObject({ worker: { id: local }, language: 'en' });
    await read('/me', ownerToken).expect(404);
  });

  it('edits only the authenticated Worker account language and audits changes once', async () => {
    const patch = (token: string, body: object) =>
      api().patch('/v1/me').set('Authorization', `Bearer ${token}`).send(body);
    await patch(workerToken, { language: 'fr' }).expect(400);
    await patch(workerToken, { language: 'ar', userId: ownerAccount, nationalId: 'synthetic' }).expect(400);
    await patch(managerToken, { language: 'ar' }).expect(404);
    const changed = await patch(workerToken, { language: 'ar' }).expect(200);
    assertApiResponse('patch', '/me', changed);
    expect(changed.body).toMatchObject({ worker: { id: local }, language: 'ar' });
    await patch(workerToken, { language: 'ar' }).expect(200);
    const { rows } = await admin.query(
      `SELECT target_id FROM app.tenant_audit_logs WHERE tenant_id = $1 AND actor_user_id = $2
        AND action = 'access.user.language_update'`,
      [tenant, localAccount],
    );
    expect(rows).toEqual([{ target_id: localAccount }]);
    expect((await read('/me', workerToken).expect(200)).body.language).toBe('ar');
    expect((await read('/auth/me', ownerToken).expect(200)).body.locale).toBe('en');
  });

  it('versions scoped title edits and rolls back the write on an audit failure', async () => {
    const path = `/v1/workers/${local}`;
    const current = await read(`/workers/${local}`, managerToken).expect(200);
    const version = current.headers.etag;
    expect(version).toBe('"1"');
    const patch = (body: object, etag = version, id = local, token = managerToken) =>
      api().patch(`/v1/workers/${id}`).set('Authorization', `Bearer ${token}`).set('If-Match', etag).send(body);
    await api().patch(path).set('Authorization', `Bearer ${managerToken}`).send({ jobTitle: 'Synthetic' }).expect(428);
    await patch({ jobTitle: 'Synthetic', payBase: 50 }).expect(400);
    await patch({ jobTitle: 'Synthetic' }, version, multiBranch).expect(404);
    await patch({ jobTitle: 'Synthetic' }, version, foreign, ownerToken).expect(404);
    await patch({ jobTitle: 'Synthetic' }, version, local, workerToken).expect(403);
    const inactive = await addProfile(tenant, 'W-INACTIVE', { status: 'anonymized' });
    await patch({ jobTitle: 'Synthetic' }, '"1"', inactive, ownerToken).expect(409);

    const { Audit_Service } = await import('../../src/Common/Audit/Audit_Service');
    const failure = jest
      .spyOn(app.get(Audit_Service), 'record')
      .mockRejectedValueOnce(new Error('Fixture audit failed'));
    try {
      await patch({ jobTitle: 'Rolled back' }).expect(500);
      expect((await read(`/workers/${local}`, ownerToken).expect(200)).body.jobTitle).toBeNull();
    } finally {
      failure.mockRestore();
    }

    const competing = await Promise.all([patch({ jobTitle: 'Technician' }), patch({ jobTitle: 'Detailer' })]);
    expect(competing.map(({ status }) => status).sort()).toEqual([200, 412]);
    const changed = competing.find(({ status }) => status === 200)!;
    assertApiResponse('patch', '/workers/{id}', changed);
    expect(changed.headers.etag).toBe('"2"');
    await patch({ jobTitle: null }, changed.headers.etag, local, ownerToken).expect(200);
    const records = await admin.query(
      `SELECT target_type, details FROM app.tenant_audit_logs WHERE tenant_id = $1 AND target_id = $2 AND action = 'worker.job_title_update'`,
      [tenant, local],
    );
    expect(records.rows).toEqual([
      { target_type: 'worker', details: {} },
      { target_type: 'worker', details: {} },
    ]);
  });

  it('lists and signs out a selected linked device without ending other sessions', async () => {
    const device = await signIn(workerUsername);
    const path = `/workers/${local}/devices`;
    const listed = await read(path, ownerToken).expect(200);
    assertApiResponse('get', '/workers/{id}/devices', listed);
    expect(listed.body.items).toHaveLength(2);
    expect(listed.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ deviceId: device.deviceId })]));
    await read(path, accountantToken).expect(403);
    await read(path, managerToken).expect(403);
    await read(`/workers/${foreign}/devices`, ownerToken).expect(404);
    await read(`/workers/${noAccount}/devices`, ownerToken).expect(409);
    const revoke = (id: string, token = ownerToken) =>
      api().delete(`/v1${path}/${id}`).set('Authorization', `Bearer ${token}`);
    const foreignDevice = (
      await admin.query<{ id: string }>(
        "INSERT INTO app.devices (tenant_id, platform) VALUES ($1, 'android') RETURNING id",
        [foreignTenant],
      )
    ).rows[0].id;
    await revoke(device.deviceId, managerToken).expect(403);
    const denied = await revoke(foreignDevice).expect(404);
    assertApiResponse('delete', '/workers/{id}/devices/{deviceId}', denied);
    await read('/auth/me', device.token).expect(200);
    await admin.query(
      `INSERT INTO app.station_mfa_challenges (tenant_id, user_id, device_id, token_hash, expires_at)
       VALUES ($1,$2,$3,repeat('a', 64),now() + interval '2 minutes')`,
      [tenant, localAccount, device.deviceId],
    );
    const { Auth_Service } = await import('../../src/Modules/Auth/Auth_Service');
    const failure = jest
      .spyOn(app.get(Auth_Service), 'endDeviceSession')
      .mockRejectedValueOnce(new Error('Fixture failure'));
    try {
      await revoke(device.deviceId).expect(500);
      await read('/auth/me', device.token).expect(200);
      const abortedAudit = await admin.query(
        `SELECT 1 FROM app.tenant_audit_logs WHERE tenant_id = $1 AND target_id = $2`,
        [tenant, device.deviceId],
      );
      expect(abortedAudit.rowCount).toBe(0);
    } finally {
      failure.mockRestore();
    }
    await revoke(device.deviceId).expect(204);
    await revoke(device.deviceId).expect(404);
    await read('/auth/me', device.token).expect(401);
    await api().post('/v1/auth/refresh').send({ refreshToken: device.refreshToken }).expect(401);
    await read('/auth/me', workerToken).expect(200);
    expect((await read(path, ownerToken).expect(200)).body.items).toHaveLength(1);
    const audit = await admin.query(
      `SELECT action, target_type, target_id FROM app.tenant_audit_logs
       WHERE tenant_id = $1 AND actor_user_id = $2 AND action = 'access.device.sign_out'`,
      [tenant, ownerAccount],
    );
    expect(audit.rows).toEqual([
      { action: 'access.device.sign_out', target_type: 'device', target_id: device.deviceId },
    ]);
    const persisted = await admin.query(
      `SELECT d.user_id, d.revoked_at, c.consumed_at FROM app.devices d
       JOIN app.station_mfa_challenges c ON c.tenant_id = d.tenant_id AND c.device_id = d.id
       WHERE d.tenant_id = $1 AND d.id = $2`,
      [tenant, device.deviceId],
    );
    expect(persisted.rows).toEqual([{ user_id: null, revoked_at: null, consumed_at: expect.any(Date) }]);
  });

  it('uses the locked existing role mutation and ends the linked account sessions', async () => {
    const replace = (id: string, roleId: string, token = ownerToken) =>
      api().post(`/v1/workers/${id}/role`).set('Authorization', `Bearer ${token}`).send({ roleId });
    await replace(local, accountantRole, managerToken).expect(403);
    await replace(foreign, accountantRole).expect(404);
    await replace(noAccount, accountantRole).expect(409);
    await replace(local, randomUUID()).expect(422);
    await read('/auth/me', workerToken).expect(200);
    const version = (
      await admin.query<{ perm_version: number }>('SELECT perm_version FROM app.users WHERE id = $1', [localAccount])
    ).rows[0].perm_version;
    const changed = await replace(local, accountantRole).expect(200);
    assertApiResponse('post', '/workers/{id}/role', changed);
    expect(changed.body).toEqual({ id: local, roles: ['accountant'] });
    await read('/auth/me', workerToken).expect(401);
    const effective = await admin.query(
      `SELECT u.perm_version, r.id AS role FROM app.users u
        JOIN app.user_roles ur ON ur.tenant_id = u.tenant_id AND ur.user_id = u.id
        JOIN app.roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id WHERE u.id = $1`,
      [localAccount],
    );
    expect(effective.rows).toEqual([{ perm_version: version + 1, role: accountantRole }]);
    const records = await admin.query(
      `SELECT action FROM app.tenant_audit_logs WHERE tenant_id = $1 AND actor_user_id = $2 AND target_id = $3`,
      [tenant, ownerAccount, localAccount],
    );
    expect(records.rows).toEqual([{ action: 'access.user.roles_replace' }]);
  });
});
