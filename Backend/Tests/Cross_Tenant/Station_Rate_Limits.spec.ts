import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { disposableFixture } from '../../Database/Testing/Disposable_Db';
import { Problem_Json_Filter } from '../../src/Common/Errors/Problem_Json_Filter';
import { Station_Throttle_Storage } from '../../src/Common/Rate_Limits/Station_Throttle_Storage';

describe('Station rate limits', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { configureApp } = await import('../../src/Main_Setup');
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication({
      logger: false,
    });
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  async function login(stationCode: string) {
    const api = request(app.getHttpServer());
    const binding = await api.post('/v1/devices/bind').send({ stationCode, platform: 'android' }).expect(200);
    const response = await api
      .post('/v1/auth/login')
      .send({
        stationCode,
        username: 'karim.adel',
        password: disposableFixture().seedPassword,
        deviceId: binding.body.deviceId,
      })
      .expect(200);
    expect(response.body.accessToken).toBeDefined();
    return response.body.accessToken as string;
  }

  it('charges a verified tenant before acquiring a session connection and preserves the other tenant’s quota', async () => {
    const primary = await login('ALNOUR');
    const peer = await login('SPEEDFIX');
    const api = request(app.getHttpServer());
    const { Db_Client } = await import('../../src/Common/Database/Db_Client');
    const db = app.get(Db_Client);
    const sessionQueries = jest.spyOn(db, 'withTenant');

    const meteredTenants = new Set<string>();
    const storage = app.get(Station_Throttle_Storage);
    const increment = storage.increment.bind(storage);
    const spy = jest.spyOn(storage, 'increment').mockImplementation((key, ttl, limit, block, name) => {
      if (name === 'tenant') meteredTenants.add(key);
      return increment(key, name === 'tenant' ? 30_000 : ttl, name === 'tenant' ? 2 : limit, block, name);
    });
    try {
      const hit = (token: string) => api.get('/v1/auth/me').set('Authorization', `Bearer ${token}`);
      await hit(primary).expect(200);
      expect(sessionQueries).toHaveBeenCalledTimes(1);
      await hit(primary).expect(200);
      const before = sessionQueries.mock.calls.length;
      const limited = await hit(primary).expect(429);
      expect(limited.body.code).toBe('TOO_MANY_REQUESTS');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(sessionQueries.mock.calls).toHaveLength(before);
      await hit(peer).expect(200);
      expect(meteredTenants.size).toBe(2);
      await hit('invalid.signature.token').expect(401);
      expect(spy.mock.calls.some(([, , , , name]) => name === 'default')).toBe(true);
    } finally {
      spy.mockRestore();
      sessionQueries.mockRestore();
    }
  });
});
