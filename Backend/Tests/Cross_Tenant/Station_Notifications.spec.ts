import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Client } from 'pg';
import request from 'supertest';
import { connectDisposable } from '../../Database/Testing/Disposable_Db';
import { assertApiResponse } from '../Contract/Open_Api_Contract';

type Recipient = { tenant_id: string; station_code: string; id: string };

describe('Station notification inbox', () => {
  let admin: Client;
  let app: INestApplication;
  let first: Recipient;
  let peer: Recipient;
  let otherAccount: Recipient;
  let firstToken: string;
  let peerToken: string;
  const api = () => request(app.getHttpServer());
  const get = (token: string, query = '') =>
    api().get(`/v1/notifications${query}`).set('Authorization', `Bearer ${token}`);

  async function addNotification(recipient: Recipient, type = 'order_assigned') {
    const {
      rows: [entry],
    } = await admin.query<{ id: string }>(
      `INSERT INTO app.notifications (tenant_id, user_id, type, payload)
       VALUES ($1, $2, $3, '{"syntheticInternalField":"private"}') RETURNING id`,
      [recipient.tenant_id, recipient.id, type],
    );
    return entry.id;
  }

  async function login({ station_code: stationCode }: Recipient) {
    const binding = await api().post('/v1/devices/bind').send({ stationCode, platform: 'android' }).expect(200);
    const auth = await api()
      .post('/v1/auth/login')
      .send({
        stationCode,
        deviceId: binding.body.deviceId,
        username: 'karim.adel',
        password: process.env.SEED_USER_PASSWORD,
      })
      .expect(200);
    return auth.body.accessToken as string;
  }

  beforeAll(async () => {
    admin = await connectDisposable('bootstrap');
    const { rows } = await admin.query<Recipient & { username: string }>(
      `SELECT t.station_code, u.id, u.tenant_id, u.username::text
       FROM app.tenants t JOIN app.users u ON t.id = u.tenant_id
       WHERE t.station_code IN ('ALNOUR','SPEEDFIX') AND u.username IN ('karim.adel','accountant')`,
    );
    first = rows.find(({ username, station_code }) => username === 'karim.adel' && station_code === 'ALNOUR')!;
    peer = rows.find(({ username, station_code }) => username === 'karim.adel' && station_code === 'SPEEDFIX')!;
    otherAccount = rows.find(({ username, station_code }) => username === 'accountant' && station_code === 'ALNOUR')!;
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({
      logger: false,
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    firstToken = await login(first);
    peerToken = await login(peer);
  });

  afterAll(async () => {
    await app?.close();
    await admin?.end();
  });

  it('paginates only the current recipient and omits internal payloads', async () => {
    const mine = [await addNotification(first), await addNotification(first, 'order_ready')].sort().reverse();
    const someoneElse = await addNotification(otherAccount);
    const foreign = await addNotification(peer);
    await api().get('/v1/notifications').expect(401);
    const page = await get(firstToken, '?limit=1').expect(200);
    assertApiResponse('get', '/notifications', page);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.body).toEqual({
      items: [{ id: mine[0], type: expect.any(String), createdAt: expect.any(String), readAt: null }],
      nextCursor: mine[0],
    });
    const next = await get(firstToken, `?limit=1&cursor=${mine[0]}`).expect(200);
    expect(next.body.items.map(({ id }: { id: string }) => id)).toEqual([mine[1]]);
    expect(next.body.nextCursor).toBeNull();
    const peerPage = await get(peerToken).expect(200);
    expect(peerPage.body.items.map(({ id }: { id: string }) => id)).toEqual([foreign]);
    for (const bad of [`?cursor=${someoneElse}`, `?cursor=${foreign}`, `?userId=${otherAccount.id}`]) {
      const denied = await get(firstToken, bad).expect(400);
      assertApiResponse('get', '/notifications', denied);
    }
  });

  it('rejects cross-tenant recipients and withholds payload and writes from the runtime login', async () => {
    await expect(addNotification({ ...first, id: peer.id })).rejects.toHaveProperty('code', '23503');
    const runtime = await connectDisposable('app');
    try {
      await expect(runtime.query('SELECT id FROM app.notifications')).resolves.toHaveProperty('rowCount', 0);
      await runtime.query("SELECT pg_catalog.set_config('app.tenant_id', $1, false)", [first.tenant_id]);
      await expect(
        runtime.query('SELECT id FROM app.notifications WHERE user_id = $1', [peer.id]),
      ).resolves.toHaveProperty('rowCount', 0);
      for (const sql of [
        'SELECT payload FROM app.notifications',
        'INSERT INTO app.notifications DEFAULT VALUES',
        'UPDATE app.notifications SET read_at = now()',
        'DELETE FROM app.notifications',
      ]) {
        await expect(runtime.query(sql)).rejects.toHaveProperty('code', '42501');
      }
    } finally {
      await runtime.end();
    }
  });
});
