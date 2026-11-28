import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable } from '../../Database/Testing/Disposable_Db';
import { totpCode, currentStep } from '../../src/Common/Security/Totp';

describe('Station branch authorization', () => {
  let admin: Client;
  let app: INestApplication;
  let tenant: string;
  let foreignBranch: string;
  let foreignUser: string;
  let branchA: string;
  let branchB: string;
  const runId = randomBytes(5).toString('hex');
  const password = `Test-Pass-${runId}#27`;
  let hash: string;

  async function createBranch(tenantId: string, suffix: string): Promise<string> {
    return (await admin.query<{ id: string }>(
      'INSERT INTO app.branches(tenant_id, name) VALUES ($1,$2) RETURNING id', [tenantId, `Security test ${suffix}`],
    )).rows[0].id;
  }

  async function createUser(suffix: string, role: string, branches: string[] = []) {
    const username = `branch.${runId}.${suffix}`;
    const { rows: [user] } = await admin.query<{ id: string }>(
      'INSERT INTO app.users(tenant_id, username, display_name, password_hash) VALUES ($1,$2,$3,$4) RETURNING id',
      [tenant, username, 'Fixture Staff', hash],
    );
    await admin.query(`INSERT INTO app.user_roles(tenant_id, user_id, role_id)
      SELECT tenant_id, $2, id FROM app.roles WHERE tenant_id = $1 AND name = $3`, [tenant, user.id, role]);
    await admin.query(`INSERT INTO app.worker_branches(tenant_id, user_id, branch_id)
      SELECT $1, $2, unnest($3::uuid[])`, [tenant, user.id, branches]);
    return { ...user, username };
  }

  const bearer = (token: string) => `Bearer ${token}`;
  const api = () => request(app.getHttpServer());
  const signOut = (token: string, userId: string) =>
    api().post(`/v1/users/${userId}/sign-out`).set('Authorization', bearer(token));

  async function login(username: string): Promise<string> {
    const binding = await api().post('/v1/devices/bind').send({ stationCode: 'ALNOUR', platform: 'android' }).expect(200);
    const login = await api().post('/v1/auth/login')
      .send({ stationCode: 'ALNOUR', deviceId: binding.body.deviceId, username, password }).expect(200);
    if (!login.body.setup) return login.body.accessToken as string;
    const setup = await api().post('/v1/auth/mfa/setup').set('Authorization', bearer(login.body.accessToken)).expect(200);
    const enabled = await api().post('/v1/auth/mfa/enable').set('Authorization', bearer(login.body.accessToken))
      .send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200);
    return enabled.body.accessToken as string;
  }

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
    const { rows } = await admin.query<{ id: string; station_code: string }>(
      "SELECT id, station_code FROM app.tenants WHERE station_code IN ('ALNOUR','SPEEDFIX')",
    );
    tenant = rows.find((row) => row.station_code === 'ALNOUR')!.id;
    const otherTenant = rows.find((row) => row.station_code === 'SPEEDFIX')!.id;
    branchA = await createBranch(tenant, 'A');
    branchB = await createBranch(tenant, 'B');
    foreignBranch = await createBranch(otherTenant, 'foreign');
    foreignUser = (await admin.query<{ id: string }>('SELECT id FROM app.users WHERE tenant_id = $1 LIMIT 1', [otherTenant])).rows[0].id;
    hash = await argon2.hash(password);
  });

  beforeEach(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({ logger: false });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
  });

  afterEach(async () => { await app?.close(); });
  afterAll(async () => { await admin?.end(); });

  it('allows branch managers to sign out fully covered targets and denies other or missing branch scope', async () => {
    const manager = await createUser('manager', 'branch_manager', [branchA]);
    const same = await createUser('same', 'worker', [branchA]);
    const other = await createUser('other', 'worker', [branchB]);
    const multiple = await createUser('multiple', 'worker', [branchA, branchB]);
    const unassigned = await createUser('unassigned', 'worker');
    const token = await login(manager.username);
    const sameAccess = await login(same.username);
    const otherAccess = await login(other.username);

    for (const target of [other.id, multiple.id, unassigned.id, foreignUser]) {
      await signOut(token, target).expect(404);
    }
    await api().get('/v1/auth/me').set('Authorization', bearer(otherAccess)).expect(200);
    await signOut(token, same.id).expect(200);
    await api().get('/v1/auth/me').set('Authorization', bearer(sameAccess)).expect(401);
  });

  it('rejects a foreign branch without side effects and ends sessions after a real assignment change', async () => {
    const owner = await createUser('owner', 'owner');
    const worker = await createUser('assignment', 'worker', [branchA]);
    const ownerAccess = await login(owner.username);
    const workerAccess = await login(worker.username);
    const assign = (branchId: string) => api().put(`/v1/users/${worker.id}/branches`)
      .set('Authorization', bearer(ownerAccess)).send({ branchIds: [branchId] });
    await assign(foreignBranch).expect(404);
    await assign(branchA).expect(200);
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(200);
    await assign(branchB).expect(200);
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(401);
  });

  it('rejects delegation of a branch-only permission from a tenant-wide role administrator', async () => {
    const { rows: [role] } = await admin.query<{ id: string; name: string }>(
      'INSERT INTO app.roles(tenant_id, name) VALUES ($1,$2) RETURNING id, name', [tenant, `limited ${runId}`],
    );
    await admin.query(`INSERT INTO app.role_permissions(tenant_id, role_id, permission_code, scope)
      VALUES ($1,$2,'roles.manage','all'), ($1,$2,'workers.update','branch')`, [tenant, role.id]);
    const limited = await createUser('limited', role.name, [branchA]);
    const token = await login(limited.username);
    const result = await api().post('/v1/roles').set('Authorization', bearer(token))
      .send({ name: 'Unapproved grant', permissions: ['workers.update'] }).expect(403);
    expect(result.body.code).toBe('CANNOT_GRANT');
  });

  it('preserves a deliberately scoped role grant and revokes sessions when roles change', async () => {
    const owner = await createUser('delegate', 'owner');
    const worker = await createUser('delegate-target', 'worker', [branchA]);
    const ownerAccess = await login(owner.username);
    const workerAccess = await login(worker.username);
    const role = await api().post('/v1/roles').set('Authorization', bearer(ownerAccess)).send({
      name: `Scoped Role ${runId}`,
      permissions: [{ code: 'orders.view', scope: 'branch' }],
    }).expect(201);
    expect(role.body.permissionGrants).toEqual([{ code: 'orders.view', scope: 'branch' }]);
    await api().put(`/v1/users/${worker.id}/roles`).set('Authorization', bearer(ownerAccess))
      .send({ roleIds: [role.body.id] }).expect(200);
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(401);
    const replacement = await login(worker.username);
    await api().get('/v1/roles').set('Authorization', bearer(replacement)).expect(403);
  });
});
