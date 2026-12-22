/**
 * Orders_Flow.spec.ts - Phase 4 gate (Docs/Team_Plan/Sources/11_Implementation_Phases_Plan.md):
 *   functional  scan -> car -> order with services in one go (gate: < 30 s from scan to open order), order numbers per
 *               station, price + tax SNAPSHOT, state machine (open -> in_progress -> ready, reopen, cancel), job timers
 *               (start / pause / done keep worked seconds), part outcomes feed the car history + 2D map + customer stats
 *   security    one active order per car (database), idempotent create, worker cannot cancel, IDOR on every order
 *               route -> 404, concurrent taps on the same job are applied once
 */
import { activateLink } from '../Helpers/Account_Links';
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

describeDb('Phase 4: orders', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {}; let worker: Record<string, string> = {};
  let branchId = ''; let oil = ''; let brakes = ''; let wash = ''; let workerId = '';
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    (await import('../../src/Common/Messaging/Messaging')).testMessageSink.capture = () => undefined;
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `O4A${RUN}`, 'pro');            // pro: two branches (last test)
    B = await createTestStation(admin, crypto, `O4B${RUN}`);
    owner = await sessionFor(A);
    ownerB = await sessionFor(B);

    branchId = (await S().post('/v1/branches').set(owner).send({ name: 'Shuwaikh', receiptPrefix: 'SH', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    oil = (await S().post('/v1/services').set(owner).send({ nameEn: 'Oil change', nameAr: 'تغيير زيت', partIds: ['eng'], priceFils: 12500 }).expect(201)).body.id;
    brakes = (await S().post('/v1/services').set(owner).send({ nameEn: 'Brake pads (front)', partIds: ['wfl', 'wfr'], priceFils: 35000 }).expect(201)).body.id;
    wash = (await S().post('/v1/services').set(owner).send({ nameEn: 'Full wash', priceFils: 4000 }).expect(201)).body.id;
    // a worker of this branch, signed in on their own phone
    const created = await S().post('/v1/workers').set(owner).set(key()).send({
      fullNameEn: `Karim Adel ${RUN}`, phone: '+96551234567', jobTitle: 'Mechanic', branchIds: [branchId], primaryBranchId: branchId, role: 'worker',
    }).expect(201);
    workerId = created.body.worker.id;
    const device = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: 'jest-worker' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: device, username: created.body.worker.username, password: (await activateLink(S, created.body)) }).expect(200);
    const changed = await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, created.body)), newPassword: `Worker-${RUN}-Own#7` }).expect(200);
    worker = { Authorization: `Bearer ${changed.body.accessToken}` };
  }, 180_000);

  afterAll(async () => {
    if (admin) {
      for (const s of [A, B].filter(Boolean)) await eraseTestStation(admin, s.id).catch(() => admin.query('ROLLBACK'));
      await admin.end();
    }
    await app?.close();
  }, 180_000);

  async function sessionFor(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  let vehicleId = ''; let customerId = ''; let orderId = ''; let oilItem = ''; let brakeItem = ''; let washItem = '';

  it('GATE: scan -> new car -> scan again -> order with services, well under 30 s; numbers SH-1001, SH-1002', async () => {
    const t0 = Date.now();
    const unknown = await S().post('/v1/plates/scans').set(worker).send({ finalText: '12-34567', predictedText: '12-34567', confidence: 0.97, modelVersion: '2.0.1-kw', ranOn: 'device' }).expect(200);
    expect(unknown.body).toMatchObject({ plateKey: '12-34567', vehicle: null, openOrder: null });
    const car = await S().post('/v1/vehicles').set(worker).set(key()).send({
      plate: '12 / 34567', make: 'Toyota', model: 'Land Cruiser', year: 2022, mileage: 84200, newCustomer: { name: 'Abdullah Al-Mutairi', phone: '+965 9876 5432', whatsappOptIn: true },
    }).expect(201);
    vehicleId = car.body.id; customerId = car.body.customer.id;
    const scan = await S().post('/v1/plates/scans').set(worker).send({ finalText: '12-34567', ranOn: 'manual' }).expect(200);
    expect(scan.body.vehicle.id).toBe(vehicleId);
    const order = await S().post('/v1/orders').set(worker).set(key()).send({
      vehicleId, plateScanId: scan.body.scanId, problem: 'Noise when braking', mileage: 85010,
      items: [{ serviceId: oil }, { serviceId: brakes, assigneeId: workerId }, { serviceId: wash }],
    }).expect(201);
    const elapsed = Date.now() - t0;
    orderId = order.body.id;
    [oilItem, brakeItem, washItem] = order.body.items.map((i: { id: string }) => i.id);
    expect(elapsed).toBeLessThan(30_000);
    expect(order.body).toMatchObject({
      number: 'SH-1001', status: 'open', subtotalFils: 51500, taxFils: 0, totalFils: 51500,
      branch: { id: branchId }, customer: { id: customerId }, vehicle: { plateKey: '12-34567' }, progress: { done: 0, total: 3 }, canMarkReady: false,
    });
    expect(order.body.items[0]).toMatchObject({ nameEn: 'Oil change', unitPriceFils: 12500, partIds: ['eng'], status: 'pending', priceSource: 'general' });
    const gap = await admin.query<{ s: number }>(
      `SELECT extract(epoch FROM o.opened_at - p.created_at)::float AS s FROM app.orders o JOIN app.plate_scans p ON p.id = o.plate_scan_id WHERE o.id = $1`, [orderId]);
    expect(gap.rows[0].s).toBeLessThan(30);                                              // the measured gate, from the database
    expect((await admin.query(`SELECT last_mileage FROM app.vehicles WHERE id = $1`, [vehicleId])).rows[0].last_mileage).toBe(85010);
    console.log(`[gate] scan -> open order: ${elapsed} ms through the API`);
  });

  it('one active order per car: second order refused, the scan offers the open one; idempotent create', async () => {
    const again = await S().post('/v1/orders').set(worker).set(key()).send({ vehicleId, items: [{ serviceId: wash }] }).expect(409);
    expect(again.body.code).toBe('ORDER_ALREADY_OPEN');
    expect((await S().post('/v1/plates/scans').set(worker).send({ finalText: '12-34567', ranOn: 'manual' }).expect(200)).body.openOrder).toMatchObject({ id: orderId, number: 'SH-1001' });
    expect((await S().post('/v1/orders').set(worker).send({ vehicleId, items: [] }).expect(400)).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    // the same key twice = the same answer, one order (a retry after a bad network)
    const car2 = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '5-8812', make: 'Nissan', newCustomer: { name: 'Fahad Al-Azmi' } }).expect(201);
    const k = key();
    const a = await S().post('/v1/orders').set(owner).set(k).send({ vehicleId: car2.body.id, items: [{ serviceId: wash }] }).expect(201);
    const b = await S().post('/v1/orders').set(owner).set(k).send({ vehicleId: car2.body.id, items: [{ serviceId: wash }] }).expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect(a.body.number).toBe('SH-1002');
    // ten taps at once with DIFFERENT keys on a car with no order: exactly one order
    const car3 = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '18-40219' }).expect(201);
    const results = await Promise.all(Array.from({ length: 6 }, () => S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car3.body.id, items: [] })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'ORDER_ALREADY_OPEN')).toBe(true);
  });

  it('price + tax are a snapshot: a new price later does not change the open order', async () => {
    await S().put(`/v1/services/${oil}/price`).set(owner).send({ priceFils: 15000 }).expect(200);
    const o = (await S().get(`/v1/orders/${orderId}`).set(worker).expect(200)).body;
    expect(o.items.find((i: { id: string }) => i.id === oilItem).unitPriceFils).toBe(12500);
    expect(o.totalFils).toBe(51500);
    expect((await S().post(`/v1/orders/${orderId}/items`).set(worker).set(key()).send({ serviceId: oil }).expect(409)).body.code).toBe('ITEM_EXISTS');
  });

  it('tax set by the owner: added on top or included in the price; open orders keep their snapshot', async () => {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '7-61204' }).expect(201);
    // 5 % ADDED on top: a 4.000 wash costs 4.200
    await S().put('/v1/tax-rates/standard').set(owner).send({ ratePct: 5, pricesIncludeTax: false }).expect(200);
    const added = (await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, items: [{ serviceId: wash }] }).expect(201)).body;
    expect(added).toMatchObject({ subtotalFils: 4000, taxFils: 200, totalFils: 4200 });
    expect(added.items[0]).toMatchObject({ unitPriceFils: 4000, lineTotalFils: 4000, taxFils: 200, taxRatePct: 5, taxIncluded: false });
    // 5 % INCLUDED: the customer pays the price (4.000), 0.190 of it is tax; quantity 2 keeps the same split
    await S().put('/v1/tax-rates/standard').set(owner).send({ ratePct: 5, pricesIncludeTax: true }).expect(200);
    const setup = (await S().get('/v1/station/setup').set(owner).expect(200)).body;
    expect(setup.tax).toMatchObject({ enabled: true, ratePct: 5, pricesIncludeTax: true });          // settings mirror the rate
    expect((await S().get(`/v1/orders/${added.id}`).set(owner).expect(200)).body.totalFils).toBe(4200);   // snapshot kept
    const car2 = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '7-61205' }).expect(201);
    const inc = (await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car2.body.id, items: [{ serviceId: wash }] }).expect(201)).body;
    expect(inc).toMatchObject({ subtotalFils: 3810, taxFils: 190, totalFils: 4000 });
    expect(inc.items[0]).toMatchObject({ unitPriceFils: 4000, lineTotalFils: 3810, taxFils: 190, taxIncluded: true });
    const two = (await S().patch(`/v1/orders/${inc.id}/items/${inc.items[0].id}`).set(owner).set(key()).send({ qty: 2 }).expect(200)).body;
    expect(two).toMatchObject({ subtotalFils: 7619, taxFils: 381, totalFils: 8000 });
    // back to Kuwait's 0 % for the rest of the flow; the change is in the activity log
    await S().put('/v1/tax-rates/standard').set(owner).send({ ratePct: 0, pricesIncludeTax: false }).expect(200);
    const log = await admin.query(`SELECT count(*)::int AS n FROM app.audit_logs WHERE tenant_id = $1 AND action = 'tax.rate_set'`, [A.id]);
    expect(log.rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it('jobs: timer start / pause / resume keeps worked seconds; done records parts; skip; ready only when all closed', async () => {
    expect((await S().post(`/v1/orders/${orderId}/ready`).set(worker).expect(409)).body.code).toBe('ORDER_STATE');   // still open
    const started = await S().post(`/v1/orders/${orderId}/items/${oilItem}/start`).set(worker).expect(200);
    expect(started.body.status).toBe('in_progress');                                   // first job starts the order
    expect(started.body.items[0]).toMatchObject({ status: 'working', running: true, assignee: { id: workerId } });
    await new Promise((r) => setTimeout(r, 1200));
    const paused = await S().post(`/v1/orders/${orderId}/items/${oilItem}/pause`).set(worker).expect(200);
    expect(paused.body.items[0]).toMatchObject({ status: 'pending', paused: true, running: false });
    expect(paused.body.items[0].workedSeconds).toBeGreaterThanOrEqual(1);
    await S().post(`/v1/orders/${orderId}/items/${oilItem}/start`).set(worker).expect(200);
    expect((await S().post(`/v1/orders/${orderId}/ready`).set(worker).expect(422)).body.code).toBe('JOBS_NOT_DONE');
    const done = await S().post(`/v1/orders/${orderId}/items/${oilItem}/done`).set(worker)
      .send({ outcomes: [{ part: 'eng', outcome: 'repaired' }] }).expect(200);
    expect(done.body.items[0]).toMatchObject({ status: 'done', outcomes: [{ part: 'eng', outcome: 'repaired' }] });
    expect(done.body.items[0].workedSeconds).toBeGreaterThanOrEqual(1);
    await S().post(`/v1/orders/${orderId}/items/${brakeItem}/done`).set(worker)
      .send({ outcomes: [{ part: 'wfl', outcome: 'replaced' }, { part: 'wfr', outcome: 'replaced' }, { part: 'wrl', outcome: 'attention', note: 'Rear pads at 30%' }] }).expect(200);
    expect((await S().post(`/v1/orders/${orderId}/items/${washItem}/done`).set(worker).send({ outcomes: [{ part: 'xx', outcome: 'repaired' }] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    const skipped = await S().post(`/v1/orders/${orderId}/items/${washItem}/skip`).set(worker).send({ reason: 'Customer in a hurry' }).expect(200);
    expect(skipped.body).toMatchObject({ totalFils: 47500, canMarkReady: true, progress: { done: 3, total: 3 } });   // skipped job not charged
    const readyRes = await S().post(`/v1/orders/${orderId}/ready`).set(worker).expect(200);
    expect(readyRes.body.status).toBe('ready');
    expect(readyRes.body.elapsedSeconds).toBeGreaterThanOrEqual(1);
    expect((await S().post(`/v1/orders/${orderId}/items`).set(worker).set(key()).send({ serviceId: wash }).expect(409)).body.code).toBe('ORDER_STATE');
    await S().post(`/v1/orders/${orderId}/reopen`).set(worker).expect(200);
    await S().post(`/v1/orders/${orderId}/ready`).set(worker).expect(200);
    const kinds = (await S().get(`/v1/orders/${orderId}`).set(owner).expect(200)).body.events.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['opened', 'started', 'item_started', 'item_paused', 'item_resumed', 'item_done', 'item_skipped', 'ready', 'reopened']));
  });

  it('concurrent taps on the same job are applied once', async () => {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '7-66103' }).expect(201);
    const o = await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, items: [{ serviceId: wash }] }).expect(201);
    const item = o.body.items[0].id;
    const res = await Promise.all(Array.from({ length: 5 }, () => S().post(`/v1/orders/${o.body.id}/items/${item}/done`).set(owner).send({ outcomes: [{ part: 'roof', outcome: 'checked' }] })));
    expect(res.every((r) => r.status === 200)).toBe(true);
    const ev = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.order_events WHERE order_id = $1 AND kind = 'item_done'`, [o.body.id]);
    const outcomes = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.order_part_outcomes WHERE order_id = $1`, [o.body.id]);
    expect([ev.rows[0].n, outcomes.rows[0].n]).toEqual([1, 1]);
  });

  it('a worker cannot cancel; the owner can (reason kept, timers stopped); the car is free again', async () => {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '2-90555' }).expect(201);
    const o = await S().post('/v1/orders').set(worker).set(key()).send({ vehicleId: car.body.id, items: [{ serviceId: oil }] }).expect(201);
    await S().post(`/v1/orders/${o.body.id}/items/${o.body.items[0].id}/start`).set(worker).expect(200);
    expect((await S().post(`/v1/orders/${o.body.id}/cancel`).set(worker).send({ reason: 'Customer left' }).expect(403)).body.code).toBe('FORBIDDEN');
    const c = await S().post(`/v1/orders/${o.body.id}/cancel`).set(owner).send({ reason: 'Customer left' }).expect(200);
    expect(c.body).toMatchObject({ status: 'cancelled', cancelReason: 'Customer left' });
    expect(c.body.items[0]).toMatchObject({ status: 'pending', running: false });
    expect(c.body.items[0].unitPriceFils).toBe(15000);                                 // new orders use the new price
    await S().post('/v1/orders').set(worker).set(key()).send({ vehicleId: car.body.id, items: [] }).expect(201);
    const audit = await admin.query(`SELECT 1 FROM app.audit_logs WHERE tenant_id = $1 AND action = 'order.cancel'`, [A.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('car history, 2D map, customer stats and the Orders tab come from the orders', async () => {
    const history = (await S().get(`/v1/vehicles/${vehicleId}/history`).set(worker).expect(200)).body;
    expect(history.hasPendingFollowUp).toBe(true);
    expect(history.items[0]).toMatchObject({ number: 'SH-1001', status: 'ready', totalFils: 47500, mileage: 85010, services: ['Oil change', 'Brake pads (front)'], followUps: ['wrl: Rear pads at 30%'] });
    expect(history.items[0].workers).toEqual([`Karim Adel ${RUN}`]);
    const map = (await S().get(`/v1/vehicles/${vehicleId}/parts-map`).set(worker).expect(200)).body.parts;
    const part = (id: string) => map.find((p: { part: string }) => p.part === id);
    expect(part('eng')).toMatchObject({ lastOutcome: 'repaired', history: [{ service: 'Oil change', orderNumber: 'SH-1001' }] });
    expect(part('wfl').lastOutcome).toBe('replaced');
    expect(part('wrl')).toMatchObject({ lastOutcome: 'attention', history: [{ note: 'Rear pads at 30%' }] });
    expect(part('fb').lastOutcome).toBeNull();
    const customer = (await S().get(`/v1/customers/${customerId}`).set(worker).expect(200)).body;
    expect(customer.stats).toMatchObject({ visits: 1, totalSpendFils: 0, favouriteService: 'Brake pads (front)' });   // spend counts once paid (phase 5)
    const active = (await S().get('/v1/orders?scope=active').set(worker).expect(200)).body;
    expect(active.items.map((o: { number: string }) => o.number)).toContain('SH-1001');
    expect(active.counts.ready).toBe(1);
    const mine = (await S().get('/v1/orders?scope=today&mine=true').set(worker).expect(200)).body;
    expect(mine.items.some((o: { id: string }) => o.id === orderId)).toBe(true);
    const page1 = (await S().get('/v1/orders?scope=all&limit=2').set(owner).expect(200)).body;
    const page2 = (await S().get(`/v1/orders?scope=all&limit=2&cursor=${page1.nextCursor}`).set(owner).expect(200)).body;
    expect(page1.items).toHaveLength(2);
    expect(page2.items.map((o: { id: string }) => o.id)).not.toContain(page1.items[0].id);
    const people = (await S().get('/v1/orders/assignees').set(worker).expect(200)).body;
    expect(people.find((p: { id: string }) => p.id === workerId)).toMatchObject({ isMe: true, jobTitle: 'Mechanic' });
  });

  it('IDOR: another station gets 404 on every order route and sees none of its orders', async () => {
    const item = oilItem;
    const routes: Array<[string, string, unknown?]> = [
      ['get', `/v1/orders/${orderId}`], ['patch', `/v1/orders/${orderId}`, { problem: 'x' }], ['post', `/v1/orders/${orderId}/start`],
      ['post', `/v1/orders/${orderId}/ready`], ['post', `/v1/orders/${orderId}/reopen`], ['post', `/v1/orders/${orderId}/cancel`, { reason: 'hack attempt' }],
      ['patch', `/v1/orders/${orderId}/items/${item}`, { qty: 2 }], ['delete', `/v1/orders/${orderId}/items/${item}`],
      ['post', `/v1/orders/${orderId}/items/${item}/start`], ['post', `/v1/orders/${orderId}/items/${item}/pause`],
      ['post', `/v1/orders/${orderId}/items/${item}/done`, {}], ['post', `/v1/orders/${orderId}/items/${item}/skip`, { reason: 'hack attempt' }],
      ['get', `/v1/vehicles/${vehicleId}/history`], ['get', `/v1/vehicles/${vehicleId}/parts-map`],
    ];
    for (const [method, url, body] of routes) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (S() as any)[method](url).set(ownerB).send(body ?? {});
      expect([url, res.status]).toEqual([url, 404]);
    }
    const addB = await S().post(`/v1/orders/${orderId}/items`).set(ownerB).set(key()).send({ serviceId: oil });
    expect(addB.status).toBe(404);
    const createB = await S().post('/v1/orders').set(ownerB).set(key()).send({ vehicleId, items: [] });
    expect(createB.status).toBe(404);                                                // A's car does not exist for B
    expect((await S().get('/v1/orders?scope=all').set(ownerB).expect(200)).body.items).toEqual([]);
    expect((await S().get(`/v1/orders/${orderId}`).set(owner).expect(200)).body.status).toBe('ready');   // untouched
  });
  it('a branch without a receipt prefix numbers orders "A-<n>"; with two branches the owner must choose', async () => {
    const plain = (await S().post('/v1/branches').set(owner).send({ name: 'Salmiya', geofence: { lat: 29.33, lng: 48.07, radiusM: 100 } }).expect(201)).body.id;
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: '9-12345' }).expect(201);
    expect((await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, items: [] }).expect(422)).body.code).toBe('BRANCH_REQUIRED');
    const o = await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, branchId: plain, items: [{ serviceId: wash }] }).expect(201);
    expect(o.body.number).toMatch(/^A-\d{4,}$/);
    expect(o.body.branch).toMatchObject({ id: plain, name: 'Salmiya' });
  });
});
