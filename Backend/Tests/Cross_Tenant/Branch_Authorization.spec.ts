import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable } from '../../Database/Testing/Disposable_Db';
import { totpCode, currentStep } from '../../src/Common/Security/Totp';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

describe('Station branch authorization', () => {
  let admin: Client;
  let app: INestApplication;
  let tenant: string;
  let foreignBranch: string;
  let foreignUser: string;
  let foreignRole: string;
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
  const createRole = (token: string, name: string) =>
    api()
      .post('/v1/roles')
      .set('Authorization', bearer(token))
      .send({ name, permissions: ['orders.view'] });

  async function auditEntries(actorId: string) {
    const { rows } = await admin.query<{ action: string; target_type: string; target_id: string }>(
      `SELECT action, target_type, target_id FROM app.tenant_audit_logs
        WHERE tenant_id = $1 AND actor_user_id = $2 ORDER BY seq`,
      [tenant, actorId],
    );
    return rows;
  }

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

    const {
      rows: [foreignOwnerRole],
    } = await admin.query<{ id: string }>(
      "SELECT id FROM app.roles WHERE tenant_id = $1 AND is_system AND name = 'owner'",
      [otherTenant],
    );
    foreignRole = foreignOwnerRole.id;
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
      const missing = await signOut(token, target).expect(404);
      assertApiResponse('post', '/users/{userId}/sign-out', missing);
    }
    await api().get('/v1/auth/me').set('Authorization', bearer(otherAccess)).expect(200);
    const signedOut = await signOut(token, same.id).expect(200);
    assertApiResponse('post', '/users/{userId}/sign-out', signedOut);
    await api().get('/v1/auth/me').set('Authorization', bearer(sameAccess)).expect(401);
    expect(await auditEntries(manager.id)).toEqual([
      { action: 'access.user.sign_out', target_type: 'user', target_id: same.id },
    ]);
  });

  it('rejects a foreign branch without side effects and ends sessions after a real assignment change', async () => {
    const owner = await createUser('owner', 'owner');
    const worker = await createUser('assignment', 'worker', [branchA]);
    const ownerAccess = await login(owner.username);
    const workerAccess = await login(worker.username);
    const assign = (branchId: string) => api().put(`/v1/users/${worker.id}/branches`)
      .set('Authorization', bearer(ownerAccess)).send({ branchIds: [branchId] });
    const missing = await assign(foreignBranch).expect(404);
    assertApiResponse('put', '/users/{userId}/branches', missing);
    await assign(branchA).expect(200);
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(200);
    const updated = await assign(branchB).expect(200);
    assertApiResponse('put', '/users/{userId}/branches', updated);
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(401);
    expect(await auditEntries(owner.id)).toEqual([
      { action: 'access.user.branches_replace', target_type: 'user', target_id: worker.id },
    ]);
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
    expect(await auditEntries(limited.id)).toEqual([]);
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
    assertApiResponse('post', '/roles', role);
    expect(role.body.permissionGrants).toEqual([{ code: 'orders.view', scope: 'branch' }]);

    const roles = await api().get('/v1/roles').set('Authorization', bearer(ownerAccess)).expect(200);
    assertApiResponse('get', '/roles', roles);
    expect(roles.body).toContainEqual(role.body);
    expect(roles.body.map(({ id }: { id: string }) => id)).not.toContain(foreignRole);

    const assigned = await api()
      .put(`/v1/users/${worker.id}/roles`)
      .set('Authorization', bearer(ownerAccess))
      .send({ roleIds: [role.body.id, role.body.id] })
      .expect(200);
    assertApiResponse('put', '/users/{userId}/roles', assigned);
    expect(assigned.body).toEqual({ userId: worker.id, roles: [role.body.name] });
    await api().get('/v1/auth/me').set('Authorization', bearer(workerAccess)).expect(401);
    const replacement = await login(worker.username);
    const forbidden = await api().get('/v1/roles').set('Authorization', bearer(replacement)).expect(403);
    assertApiResponse('get', '/roles', forbidden);

    const inUse = await api().delete(`/v1/roles/${role.body.id}`).set('Authorization', bearer(ownerAccess)).expect(409);
    assertApiResponse('delete', '/roles/{id}', inUse);
    expect(inUse.body.code).toBe('ROLE_IN_USE');

    const changed = await api()
      .put(`/v1/roles/${role.body.id}/permissions`)
      .set('Authorization', bearer(ownerAccess))
      .send({ permissions: [{ code: 'orders.view', scope: 'own' }] })
      .expect(200);
    assertApiResponse('put', '/roles/{id}/permissions', changed);
    expect(changed.body.permissionGrants).toEqual([{ code: 'orders.view', scope: 'own' }]);
    await api().get('/v1/auth/me').set('Authorization', bearer(replacement)).expect(401);
    expect(await auditEntries(owner.id)).toEqual([
      { action: 'access.role.create', target_type: 'role', target_id: role.body.id },
      { action: 'access.user.roles_replace', target_type: 'user', target_id: worker.id },
      { action: 'access.role.permissions_replace', target_type: 'role', target_id: role.body.id },
    ]);
  });

  it('enforces the catalogue and cross-tenant role contracts on the Station API', async () => {
    const owner = await createUser('catalogue', 'owner');
    const worker = await createUser('catalogue-denied', 'worker');
    const ownerHeader = bearer(await login(owner.username));
    const workerHeader = bearer(await login(worker.username));

    const anonymous = await api().get('/v1/permissions').expect(401);
    assertApiResponse('get', '/permissions', anonymous);
    const forbidden = await api().get('/v1/permissions').set('Authorization', workerHeader).expect(403);
    assertApiResponse('get', '/permissions', forbidden);
    const catalogue = await api().get('/v1/permissions').set('Authorization', ownerHeader).expect(200);
    assertApiResponse('get', '/permissions', catalogue);
    expect(catalogue.body).toContainEqual({ code: 'roles.manage', description: 'Manage roles' });

    const missing = await api()
      .put(`/v1/roles/${foreignRole}/permissions`)
      .set('Authorization', ownerHeader)
      .send({ permissions: ['orders.view'] })
      .expect(404);
    assertApiResponse('put', '/roles/{id}/permissions', missing);
    const missingDelete = await api().delete(`/v1/roles/${foreignRole}`).set('Authorization', ownerHeader).expect(404);
    assertApiResponse('delete', '/roles/{id}', missingDelete);

    const deniedAssignment = await api()
      .put(`/v1/users/${worker.id}/roles`)
      .set('Authorization', ownerHeader)
      .send({ roleIds: [foreignRole] })
      .expect(422);
    assertApiResponse('put', '/users/{userId}/roles', deniedAssignment);
    expect(deniedAssignment.body.code).toBe('ROLE_UNKNOWN');
    expect(await auditEntries(owner.id)).toEqual([]);
  });

  it('rejects custom roles for an excluded or invalid plan without writing roles or audit events', async () => {
    const owner = await createUser('entitlement', 'owner');
    const token = await login(owner.username);
    const name = `Excluded role ${runId}`;
    const {
      rows: [plan],
    } = await admin.query<{ id: string; limits: Record<string, unknown> }>(
      'SELECT p.id, p.limits FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1',
      [tenant],
    );
    const { custom_roles: _originalEntitlement, ...otherLimits } = plan.limits;
    try {
      for (const [limits, status, code] of [
        [{ ...otherLimits, custom_roles: false }, 402, 'PLAN_LIMIT_REACHED'],
        [otherLimits, 503, 'PLAN_LIMIT_UNAVAILABLE'],
        [{ ...otherLimits, custom_roles: 'true' }, 503, 'PLAN_LIMIT_UNAVAILABLE'],
      ] as const) {
        await admin.query('UPDATE app.plans SET limits = $1 WHERE id = $2', [JSON.stringify(limits), plan.id]);
        const response = await createRole(token, name).expect(status);
        assertApiResponse('post', '/roles', response);
        expect(response.body.code).toBe(code);
      }
      expect(
        (await admin.query('SELECT id FROM app.roles WHERE tenant_id = $1 AND name = $2', [tenant, name])).rowCount,
      ).toBe(0);
      expect(await auditEntries(owner.id)).toEqual([]);
    } finally {
      await admin.query('UPDATE app.plans SET limits = $1 WHERE id = $2', [JSON.stringify(plan.limits), plan.id]);
    }
  });

  it('rolls back both the custom role and its audit event on a transaction failure', async () => {
    const owner = await createUser('audit-rollback', 'owner');
    const token = await login(owner.username);
    const name = `Audit transaction ${runId}`;
    const { Audit_Service } = await import('../../src/Common/Audit/Audit_Service');
    const audit = app.get(Audit_Service);
    const record = audit.record.bind(audit);
    const injectedFailure = jest.spyOn(audit, 'record').mockImplementationOnce(async (db, entry) => {
      await record(db, entry);
      throw new Error('Synthetic failure after the audit append');
    });
    try {
      const failed = await createRole(token, name).expect(500);
      assertApiResponse('post', '/roles', failed);
      expect(injectedFailure).toHaveBeenCalledTimes(1);
      expect(
        (await admin.query('SELECT id FROM app.roles WHERE tenant_id = $1 AND name = $2', [tenant, name])).rowCount,
      ).toBe(0);
      expect(await auditEntries(owner.id)).toEqual([]);
    } finally {
      injectedFailure.mockRestore();
    }
    const role = await createRole(token, name).expect(201);
    const removed = await api().delete(`/v1/roles/${role.body.id}`).set('Authorization', bearer(token)).expect(204);
    expect(removed.text).toBe('');
    expect(await auditEntries(owner.id)).toEqual([
      { action: 'access.role.create', target_type: 'role', target_id: role.body.id },
      { action: 'access.role.delete', target_type: 'role', target_id: role.body.id },
    ]);
  });

  it('returns 503 for a busy Station access lock without leaving writes behind', async () => {
    const owner = await createUser('access-lock', 'owner');
    const token = await login(owner.username);
    const name = `Contended role ${runId}`;
    await admin.query('BEGIN');
    try {
      await admin.query(
        "SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('station-access:' || $1, 0))",
        [tenant],
      );
      const response = await createRole(token, name).timeout({ deadline: 5000 }).expect(503);
      assertApiResponse('post', '/roles', response);
      expect(response.body.code).toBe('DATABASE_UNAVAILABLE');
      expect(
        (await admin.query('SELECT id FROM app.roles WHERE tenant_id = $1 AND name = $2', [tenant, name])).rowCount,
      ).toBe(0);
      expect(await auditEntries(owner.id)).toEqual([]);
    } finally {
      await admin.query('ROLLBACK');
    }
    await createRole(token, name).expect(201);
  });
});
