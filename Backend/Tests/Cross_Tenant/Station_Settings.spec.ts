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

describe('Station settings using the real app_rw runtime', () => {
  let admin: Client;
  let app: INestApplication;
  let station: { id: string; station_code: string };
  let peer: typeof station;
  let owner: string;
  let peerOwner: string;
  let worker: string;
  const password = `Synthetic-${randomUUID()}#27`;
  const api = () => request(app.getHttpServer());
  const get = (token: string) => api().get('/v1/settings').set('Authorization', `Bearer ${token}`);
  const patch = (token: string, body: object) =>
    api().patch('/v1/settings').set('Authorization', `Bearer ${token}`).send(body);

  async function connectActor(tenant: typeof station, role: string, hash: string) {
    const username = `settings.${randomUUID()}`;
    await admin.query(
      `WITH actor AS (
         INSERT INTO app.users (tenant_id, username, display_name, password_hash)
         VALUES ($1, $2, 'Synthetic Settings', $3) RETURNING id
       ) INSERT INTO app.user_roles (tenant_id, user_id, role_id)
         SELECT r.tenant_id, actor.id, r.id FROM app.roles r CROSS JOIN actor
          WHERE r.tenant_id = $1 AND r.name = $4`,
      [tenant.id, username, hash, role],
    );
    const binding = await api()
      .post('/v1/devices/bind')
      .send({ stationCode: tenant.station_code, platform: 'android' })
      .expect(200);
    const login = await api()
      .post('/v1/auth/login')
      .send({ stationCode: tenant.station_code, deviceId: binding.body.deviceId, username, password })
      .expect(200);
    if (!login.body.setup) return login.body.accessToken as string;
    const setup = await api()
      .post('/v1/auth/mfa/setup')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
    const session = await api()
      .post('/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ code: totpCode(setup.body.secret, currentStep()) })
      .expect(200);
    return session.body.accessToken as string;
  }

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
    const { rows } = await admin.query<typeof station>(
      "SELECT id, station_code FROM app.tenants WHERE station_code IN ('ALNOUR', 'SPEEDFIX') ORDER BY station_code",
    );
    [station, peer] = rows;
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({
      logger: false,
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    const hash = await argon2.hash(password);
    owner = await connectActor(station, 'owner', hash);
    peerOwner = await connectActor(peer, 'owner', hash);
    worker = await connectActor(station, 'worker', hash);
  });

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it('returns only selected settings and commits distinct preferences independently per Station', async () => {
    const unset = await get(owner).expect(200, {});
    assertApiResponse('get', '/settings', unset);
    expect(unset.headers['cache-control']).toBe('no-store');
    await get(peerOwner).expect(200, {});
    await get(worker).expect(403);
    await patch(worker, { arabic_indic_digits: true }).expect(403);
    await patch(owner, { arabic_indic_digits: 'true' }).expect(400);
    await patch(owner, { arabic_indic_digits: true, tenantId: peer.id }).expect(400);
    await patch(owner, { currency: 'EGP' }).expect(400);
    const saved = await patch(owner, { arabic_indic_digits: true }).expect(200, { arabic_indic_digits: true });
    assertApiResponse('patch', '/settings', saved);
    await patch(owner, { arabic_indic_digits: true }).expect(200);
    await get(peerOwner).expect(200, {});
    await patch(peerOwner, { arabic_indic_digits: false }).expect(200);
    await get(peerOwner).expect(200, { arabic_indic_digits: false });
    await get(owner).expect(200, { arabic_indic_digits: true });
    const events = await admin.query(
      `SELECT target_type, target_id, details FROM app.tenant_audit_logs
       WHERE tenant_id = $1 AND action = 'tenant.settings.arabic_indic_digits_update'`,
      [station.id],
    );
    expect(events.rows).toEqual([{ target_type: 'tenant', target_id: station.id, details: {} }]);
  });

  it('rolls the setting back if audit append fails', async () => {
    const { Audit_Service } = await import('../../src/Common/Audit/Audit_Service');
    const failed = jest.spyOn(app.get(Audit_Service), 'record').mockRejectedValueOnce(new Error('Fixture failed'));
    try {
      await patch(owner, { arabic_indic_digits: false }).expect(500);
    } finally {
      failed.mockRestore();
    }
    await get(owner).expect(200, { arabic_indic_digits: true });
  });

  it('blocks foreign rows, unapproved setting keys, and all runtime integration credential access', async () => {
    const runtime = await connectDisposable('app');
    const platform = await connectDisposable('platform');
    try {
      await expect(runtime.query('SELECT value FROM app.tenant_settings')).resolves.toHaveProperty('rowCount', 0);
      await runtime.query("SELECT pg_catalog.set_config('app.tenant_id', $1, false)", [station.id]);
      await expect(
        runtime.query('SELECT value FROM app.tenant_settings WHERE tenant_id = $1', [peer.id]),
      ).resolves.toHaveProperty('rowCount', 0);
      await expect(
        runtime.query("UPDATE app.tenant_settings SET value='true' WHERE tenant_id=$1", [peer.id]),
      ).resolves.toHaveProperty('rowCount', 0);
      await expect(
        runtime.query("INSERT INTO app.tenant_settings VALUES ($1, 'arabic_indic_digits', 'true')", [peer.id]),
      ).rejects.toHaveProperty('code', '42501');
      await expect(
        runtime.query("INSERT INTO app.tenant_settings VALUES ($1, 'unknown', 'true')", [station.id]),
      ).rejects.toHaveProperty('code', '23514');
      await expect(runtime.query("UPDATE app.tenant_settings SET value = '{}'")).rejects.toHaveProperty(
        'code',
        '23514',
      );
      for (const login of [runtime, platform]) {
        await expect(login.query('SELECT secret FROM app.integrations')).rejects.toHaveProperty('code', '42501');
      }
    } finally {
      await Promise.all([runtime.end(), platform.end()]);
    }
  });

  it('updates the explicit worker discount flag and digit preference atomically and only within the tenant', async () => {
    await patch(owner, {}).expect(400);
    await patch(owner, { worker_discount_allowed: 1 }).expect(400);
    await patch(worker, { worker_discount_allowed: true }).expect(403);
    const { Audit_Service } = await import('../../src/Common/Audit/Audit_Service');
    const audit = app.get(Audit_Service);
    const existingRecord = audit.record.bind(audit);
    const failure = jest.spyOn(audit, 'record').mockImplementation((db, event) => {
      if (event.action === 'tenant.settings.worker_discount_allowed_update') throw new Error('Fixture failed');
      return existingRecord(db, event);
    });
    try {
      await patch(owner, { arabic_indic_digits: false, worker_discount_allowed: true }).expect(500);
      await get(owner).expect(200, { arabic_indic_digits: true });
    } finally {
      failure.mockRestore();
    }
    const both = { arabic_indic_digits: false, worker_discount_allowed: true };
    const saved = await patch(owner, both).expect(200, both);
    assertApiResponse('patch', '/settings', saved);
    await patch(owner, { worker_discount_allowed: true }).expect(200, { worker_discount_allowed: true });
    assertApiResponse('get', '/settings', await get(owner).expect(200, both));
    await get(peerOwner).expect(200, { arabic_indic_digits: false });
    const { rows } = await admin.query(
      `SELECT action, details FROM app.tenant_audit_logs WHERE tenant_id = $1
        AND action IN ('tenant.settings.arabic_indic_digits_update', 'tenant.settings.worker_discount_allowed_update')
        ORDER BY seq`,
      [station.id],
    );
    expect(rows).toEqual([
      { action: 'tenant.settings.arabic_indic_digits_update', details: {} },
      { action: 'tenant.settings.arabic_indic_digits_update', details: {} },
      { action: 'tenant.settings.worker_discount_allowed_update', details: {} },
    ]);
  });
});
