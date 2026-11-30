import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import express, { type Request, type Response } from 'express';
import request from 'supertest';
import { requestTelemetry } from '../../src/Common/Observability/Request_Telemetry';
import { setCurrentTenant, tenantStoreMiddleware } from '../../src/Common/Tenant_Context/Tenant_Store';

describe('privacy-safe request telemetry', () => {
  const tenantId = randomUUID();
  const sentinel = 'NEVER_LOG_TEST_VALUE';
  const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => log.mockRestore());

  it('correlates Station requests using trusted tenant state and ignores request data', async () => {
    const app = express();
    app.use(express.json(), tenantStoreMiddleware, requestTelemetry('station'));
    app.post('/activation/:token', (_req, res) => {
      setCurrentTenant({
        tenantId,
        userId: randomUUID(),
        deviceId: randomUUID(),
        sessionFamilyId: randomUUID(),
        permVersion: 1,
        restricted: false,
        roles: [],
        permissionGrants: [],
        permissions: [],
      });
      res.status(201).json({});
    });
    const [created, missing] = await Promise.all([
      request(app)
        .post(`/activation/${sentinel}?phone=${sentinel}`)
        .set('X-Request-ID', sentinel)
        .set('Authorization', `Bearer ${sentinel}`)
        .send({ password: sentinel, otp: sentinel, embedding: sentinel, frame: sentinel })
        .expect(201),
      request(app).get(`/unmatched/${sentinel}`).expect(404),
    ]);
    expect(created.headers['x-request-id']).toMatch(requestIdPattern);
    expect(missing.headers['x-request-id']).toMatch(requestIdPattern);
    expect(created.headers['x-request-id']).not.toBe(missing.headers['x-request-id']);
    expect(log.mock.calls.map(([event]) => event)).toEqual(
      expect.arrayContaining([
        {
          event: 'http_request_completed',
          service: 'station',
          request_id: created.headers['x-request-id'],
          method: 'POST',
          status: 201,
          duration_ms: expect.any(Number),
          tenant_id: tenantId,
        },
        {
          event: 'http_request_completed',
          service: 'station',
          request_id: missing.headers['x-request-id'],
          method: 'GET',
          status: 404,
          duration_ms: expect.any(Number),
        },
      ]),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
  });

  it('records an interrupted Admin request once with no untrusted metadata', () => {
    const setHeader = jest.fn();
    const response = Object.assign(new EventEmitter(), { setHeader, writableFinished: false });
    const next = jest.fn();
    requestTelemetry('admin')({ method: sentinel } as Request, response as unknown as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(setHeader).toHaveBeenCalledWith('X-Request-ID', expect.stringMatching(requestIdPattern));
    response.emit('close');
    expect(log.mock.calls).toEqual([
      [
        {
          event: 'http_request_interrupted',
          service: 'admin',
          request_id: setHeader.mock.calls[0][1],
          method: 'OTHER',
          status: null,
          duration_ms: expect.any(Number),
        },
      ],
    ]);
  });
});
