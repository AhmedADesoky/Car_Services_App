import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'argon2';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable } from '../../Database/Testing/Disposable_Db';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

describe('Station branch discovery', () => {
  const runId = randomBytes(5).toString('hex');
  const password = `Branch-Test-${runId}#28`;
  const ownBranches = Array.from({ length: 3 }, () => randomUUID()).sort();
  const foreignBranch = randomUUID();
  const stationCode = 'DELTA1';
  let app: INestApplication;
  let admin: Client;
  let ownerToken: string;
  let ownerRole: string;
  let tenant: string;
  let branchToken: string;
  let setupToken: string;
  let workerToken: string;

  function list(token?: string) {
    const call = request(app.getHttpServer()).get('/v1/branches');
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  }

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
    const { rows } = await admin.query<{ id: string; code: string }>(
      "SELECT id, station_code AS code FROM app.tenants WHERE station_code IN ('DELTA1', 'SPEEDFIX')",
    );
    tenant = rows.find((row) => row.code === stationCode)!.id;
    const otherTenant = rows.find((row) => row.code === 'SPEEDFIX')!.id;
    await admin.query('INSERT INTO app.branches (id, tenant_id, name) VALUES ($1, $2, $3)', [
      foreignBranch,
      otherTenant,
      'Another Station',
    ]);
    for (const [index, id] of ownBranches.entries()) {
      await admin.query('INSERT INTO app.branches (id, tenant_id, name, is_active) VALUES ($1, $2, $3, $4)', [
        id,
        tenant,
        `Branch ${index + 1}`,
        index !== 1,
      ]);
    }

    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({
      logger: false,
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();

    const hashedPassword = await hash(password);
    async function login(label: string, scope: 'all' | 'branch' | null, restricted = false) {
      const username = `discover.${runId}.${label}`;
      const {
        rows: [{ id: userId }],
      } = await admin.query<{ id: string }>(
        `INSERT INTO app.users (tenant_id, username, display_name, password_hash, must_change_password)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [tenant, username, 'Branch discovery fixture', hashedPassword, restricted],
      );
      if (scope) {
        const roleId = randomUUID();
        if (label === 'wide') ownerRole = roleId;
        await admin.query('INSERT INTO app.roles (id, tenant_id, name) VALUES ($1,$2,$3)', [roleId, tenant, username]);
        await admin.query(
          'INSERT INTO app.role_permissions (tenant_id, role_id, permission_code, scope) VALUES ($1,$2,$3,$4)',
          [tenant, roleId, 'branches.manage', scope],
        );
        await admin.query('INSERT INTO app.user_roles (tenant_id, user_id, role_id) VALUES ($1,$2,$3)', [
          tenant,
          userId,
          roleId,
        ]);
        if (scope === 'branch') {
          await admin.query('INSERT INTO app.worker_branches (tenant_id, user_id, branch_id) VALUES ($1,$2,$3)', [
            tenant,
            userId,
            ownBranches[0],
          ]);
        }
      }
      const api = request(app.getHttpServer());
      const bound = await api.post('/v1/devices/bind').send({ stationCode, platform: 'android' }).expect(200);
      const response = await api
        .post('/v1/auth/login')
        .send({ stationCode, username, password, deviceId: bound.body.deviceId })
        .expect(200);
      return response.body.accessToken as string;
    }

    ownerToken = await login('wide', 'all');
    branchToken = await login('scoped', 'branch');
    setupToken = await login('setup', 'all', true);
    workerToken = await login('regular', null);
  });

  const circle = { center: { latitude: 30.1234567, longitude: 31.1234564 } };
  const normalizedCircle = { center: { latitude: 30.123457, longitude: 31.123456 }, radiusMeters: 100 };
  const polygon = {
    polygon: [
      { latitude: 30, longitude: 31 },
      { latitude: 30, longitude: 31.002 },
      { latitude: 30.002, longitude: 31.002 },
      { latitude: 30.002, longitude: 31 },
    ],
  };

  function replaceGeofence(id: string, body: unknown, etag?: string, token = ownerToken) {
    const call = request(app.getHttpServer())
      .put(`/v1/branches/${id}/geofence`)
      .set('Authorization', `Bearer ${token}`);
    if (etag) call.set('If-Match', etag);
    return call.send(body as object);
  }

  async function branchAudit(id: string) {
    return (
      await admin.query(
        `SELECT action, target_type, target_id, details
         FROM app.tenant_audit_logs WHERE target_type = 'branch' AND target_id = $1 ORDER BY seq`,
        [id],
      )
    ).rows;
  }

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it('paginates only this Station and includes inactive branches', async () => {
    const first = await list(ownerToken).query({ limit: 2 }).expect(200);
    assertApiResponse('get', '/branches', first);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toEqual({
      items: [
        { id: ownBranches[0], name: 'Branch 1', isActive: true, version: 1, geofence: null },
        { id: ownBranches[1], name: 'Branch 2', isActive: false, version: 1, geofence: null },
      ],
      nextCursor: ownBranches[1],
    });
    const second = await list(ownerToken).query({ cursor: first.body.nextCursor, limit: 2 }).expect(200);
    assertApiResponse('get', '/branches', second);
    expect(second.body).toEqual({
      items: [{ id: ownBranches[2], name: 'Branch 3', isActive: true, version: 1, geofence: null }],
      nextCursor: null,
    });
    const end = await list(ownerToken).query({ cursor: ownBranches[2] }).expect(200);
    expect(end.body).toEqual({ items: [], nextCursor: null });
  });

  it('rejects malformed, foreign and nonexistent cursors without identifying foreign branches', async () => {
    const missing = await list(ownerToken).query({ cursor: randomUUID() }).expect(400);
    const foreign = await list(ownerToken).query({ cursor: foreignBranch }).expect(400);
    const malformed = await list(ownerToken).query({ cursor: 'garbage' }).expect(400);
    for (const response of [missing, foreign, malformed]) assertApiResponse('get', '/branches', response);
    expect(foreign.body).toEqual(missing.body);
    expect(foreign.body.code).toBe('INVALID_CURSOR');
    expect(malformed.body.code).toBe('VALIDATION_FAILED');
  });

  it('rejects tenant overrides and invalid limits', async () => {
    for (const query of [
      { tenantId: randomUUID() },
      { limit: '101' },
      { limit: '0' },
      { limit: '2.5' },
      'limit=1&limit=2',
    ]) {
      const response = await list(ownerToken).query(query).expect(400);
      assertApiResponse('get', '/branches', response);
      expect(response.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('denies a missing token, restricted setup, branch-scoped grants and ordinary users', async () => {
    const unauthorized = await list().expect(401);
    assertApiResponse('get', '/branches', unauthorized);
    for (const [token, code] of [
      [setupToken, 'SETUP_REQUIRED'],
      [branchToken, 'FORBIDDEN'],
      [workerToken, 'FORBIDDEN'],
    ]) {
      const denied = await list(token).expect(403);
      assertApiResponse('get', '/branches', denied);
      expect(denied.body.code).toBe(code);
    }
  });

  it('replaces a circular geofence with a polygon, increments the version and audits each change', async () => {
    const id = ownBranches[0];
    const circular = await replaceGeofence(id, circle, '"1"').expect(200);
    assertApiResponse('put', '/branches/{id}/geofence', circular);
    expect(circular.headers.etag).toBe('"2"');
    expect(circular.body).toEqual({ id, version: 2, geofence: normalizedCircle });

    const replaced = await replaceGeofence(id, polygon, '"2"').expect(200);
    assertApiResponse('put', '/branches/{id}/geofence', replaced);
    expect(replaced.headers.etag).toBe('"3"');
    const listed = await list(ownerToken).expect(200);
    assertApiResponse('get', '/branches', listed);
    expect(listed.body.items).toContainEqual({ id, name: 'Branch 1', isActive: true, version: 3, geofence: polygon });
    expect(await branchAudit(id)).toEqual(
      Array.from({ length: 2 }, () => ({
        action: 'branch.geofence_replace',
        target_type: 'branch',
        target_id: id,
        details: {},
      })),
    );
  });

  it('rejects missing and stale versions, out-of-scope and foreign branches, with no write', async () => {
    const id = ownBranches[1];
    const responses = [
      await replaceGeofence(id, circle).expect(428),
      await replaceGeofence(id, circle, 'W/"1"').expect(400),
      await replaceGeofence(id, circle, '"2"').expect(412),
      await replaceGeofence(id, circle, '"1"', branchToken).expect(403),
      await replaceGeofence(id, circle, '"1"', setupToken).expect(403),
      await replaceGeofence(foreignBranch, circle, '"1"').expect(404),
      await replaceGeofence(randomUUID(), circle, '"1"').expect(404),
    ];
    for (const response of responses) assertApiResponse('put', '/branches/{id}/geofence', response);
    expect(responses.map(({ body }) => body.code)).toEqual([
      'VERSION_REQUIRED',
      'VALIDATION_FAILED',
      'VERSION_MISMATCH',
      'FORBIDDEN',
      'SETUP_REQUIRED',
      'BRANCH_NOT_FOUND',
      'BRANCH_NOT_FOUND',
    ]);
    expect(responses[5].body).toEqual(responses[6].body);
    const state = await admin.query(
      'SELECT version, geo_center_lat, geofence_polygon FROM app.branches WHERE id = ANY ($1::uuid[])',
      [[id, foreignBranch]],
    );
    expect(state.rows).toEqual(
      Array.from({ length: 2 }, () => ({
        version: 1,
        geo_center_lat: null,
        geofence_polygon: null,
      })),
    );
    expect(await branchAudit(id)).toEqual([]);
    expect(await branchAudit(foreignBranch)).toEqual([]);
  });

  it('rejects invalid radii and coordinates, crossing, repeated, overlapping and oversized polygon edges', async () => {
    const [a, b, c, d] = polygon.polygon;
    const id = ownBranches[1];
    const invalid = [
      { ...circle, radiusMeters: 29 },
      { ...circle, radiusMeters: 1001 },
      { center: { latitude: 91, longitude: 31 } },
      { ...circle, polygon: polygon.polygon },
      { polygon: [a, b] },
      { polygon: Array.from({ length: 51 }, () => a) },
      { polygon: [a, c, b, d] },
      { polygon: [a, b, a, d] },
      { polygon: [a, b, { ...b, longitude: 31.001 }, d] },
      { polygon: [a, { ...b, longitude: 31.02 }, { latitude: 30.02, longitude: 31.02 }, { ...d, latitude: 30.02 }] },
    ];
    for (const body of invalid) {
      const response = await replaceGeofence(id, body, '"1"').expect(400);
      assertApiResponse('put', '/branches/{id}/geofence', response);
      expect(response.body.code).toBe('VALIDATION_FAILED');
    }
    expect(await branchAudit(id)).toEqual([]);
  });

  it('serializes concurrent replacements and accepts a simple short polygon crossing the date line', async () => {
    const id = ownBranches[2];
    const acrossDateLine = {
      polygon: [
        { latitude: -18, longitude: 179.999 },
        { latitude: -18, longitude: -179.999 },
        { latitude: -18.002, longitude: -179.999 },
        { latitude: -18.002, longitude: 179.999 },
      ],
    };
    const responses = await Promise.all([
      replaceGeofence(id, acrossDateLine, '"1"'),
      replaceGeofence(id, acrossDateLine, '"1"'),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 412]);
    for (const response of responses) assertApiResponse('put', '/branches/{id}/geofence', response);
    expect(responses.find(({ status }) => status === 200)?.body).toEqual({
      id,
      version: 2,
      geofence: acrossDateLine,
    });
    expect(await branchAudit(id)).toHaveLength(1);
  });

  it('rolls the geofence update back if the audit append fails', async () => {
    const { Audit_Service } = await import('../../src/Common/Audit/Audit_Service');
    const audit = jest.spyOn(app.get(Audit_Service), 'record').mockRejectedValueOnce(new Error('fixture failure'));
    const id = ownBranches[1];
    try {
      const response = await replaceGeofence(id, circle, '"1"').expect(500);
      assertApiResponse('put', '/branches/{id}/geofence', response);
      expect(audit).toHaveBeenCalledTimes(1);
      const listResponse = await list(ownerToken).expect(200);
      expect(listResponse.body.items).toContainEqual({
        id,
        name: 'Branch 2',
        isActive: false,
        version: 1,
        geofence: null,
      });
      expect(await branchAudit(id)).toEqual([]);
    } finally {
      audit.mockRestore();
    }
  });

  it('updates branch details, audits without personal values, and rejects an outdated version', async () => {
    const id = ownBranches[0];
    const api = request(app.getHttpServer());
    const authorization = `Bearer ${ownerToken}`;
    const patch = (branch: string, etag: string, body: object) =>
      api.patch(`/v1/branches/${branch}`).set('Authorization', authorization).set('If-Match', etag).send(body);
    const details = {
      name: 'Updated branch',
      address: 'Fixture garage',
      phone: '+201000000000',
      openingHours: { monday: [{ opensAt: '08:00', closesAt: '16:00' }] },
      receiptPrefix: 'FIX-01',
    };
    const saved = await patch(id, '"3"', details).expect(200);
    assertApiResponse('patch', '/branches/{id}', saved);
    expect(saved.headers.etag).toBe('"4"');
    expect(saved.body).toEqual({ id, version: 4, ...details });
    const listed = await list(ownerToken).expect(200);
    assertApiResponse('get', '/branches', listed);
    expect(listed.body.items.find((branch: { id: string }) => branch.id === id)).toMatchObject(details);
    expect((await branchAudit(id)).at(-1)).toEqual({
      action: 'branch.details_update',
      target_type: 'branch',
      target_id: id,
      details: {},
    });

    await patch(id, '"3"', { name: 'Stale edit' }).expect(412);
    await patch(foreignBranch, '"1"', details).expect(404);
    await patch(id, '"4"', { tenantId: tenant }).expect(400);
    await patch(id, '"4"', { isActive: false }).expect(400);
    await patch(id, '"4"', {
      openingHours: {
        monday: [
          { opensAt: '08:00', closesAt: '16:00' },
          { opensAt: '15:00', closesAt: '17:00' },
        ],
      },
    }).expect(400);
    const cleared = await patch(id, '"4"', { address: null, openingHours: null }).expect(200);
    assertApiResponse('patch', '/branches/{id}', cleared);
    expect(cleared.body).toMatchObject({ version: 5, address: null, openingHours: null, phone: details.phone });
  });

  it('rechecks authorization after waiting for an in-flight permission change', async () => {
    const id = ownBranches[1];
    await admin.query('BEGIN');
    let response;
    try {
      await admin.query("SELECT pg_advisory_xact_lock(hashtextextended('station-access:' || $1, 0))", [tenant]);
      response = replaceGeofence(id, circle, '"1"').then((result) => result);
      const deadline = Date.now() + 1200;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        const {
          rows: [lock],
        } = await admin.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_stat_activity a USING (pid)
             WHERE a.datname = pg_catalog.current_database() AND a.usename = 'app_rw'
               AND l.locktype = 'advisory' AND NOT l.granted
           ) AS waiting`,
        );
        waiting = lock.waiting;
        if (!waiting) await delay(10);
      }
      expect(waiting).toBe(true);
      await admin.query("DELETE FROM app.role_permissions WHERE role_id = $1 AND permission_code = 'branches.manage'", [
        ownerRole,
      ]);
      await admin.query('COMMIT');
    } finally {
      if (admin.getTransactionStatus() !== 'I') await admin.query('ROLLBACK');
      await response;
    }
    const denied = await response;
    expect(denied?.status).toBe(403);
    expect(denied?.body.code).toBe('FORBIDDEN');
    expect(await branchAudit(id)).toEqual([]);
    await expect(admin.query('SELECT version FROM app.branches WHERE id = $1', [id])).resolves.toMatchObject({
      rows: [{ version: 1 }],
    });
  });
});
