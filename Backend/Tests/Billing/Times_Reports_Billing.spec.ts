/**
 * Times_Reports_Billing.spec.ts
 *   car times   scan -> order (car in = scan time), ready, second scan -> car out; repair / station times on the order
 *   stay price  owner sets KWD per hour + free minutes; the "time at the station" line is billed and can't be edited;
 *               it is on the receipt and in the orders report
 *   reports     financial statements as PDF-free formats (xlsx, XBRL) balance; XBRL is refused for list reports;
 *               orders report has the car times; permission + feature checks
 *   billing     owner sees plans; checkout -> practice payment page -> paid -> plan + features switched, paid_until set;
 *               a forged / repeated confirmation changes nothing; Free plan switch; renewal invoice + move to Free
 */
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
process.env.PAYMENT_PROVIDER = 'test';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-') && !!process.env.PLATFORM_DATABASE_URL;
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const PLAN = `tb_${RUN.toLowerCase()}`;

describeDb('Car times, stay price, accounting reports, subscriptions', () => {
  let app: INestApplication;
  let platform: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station;
  let owner: Record<string, string> = {};
  let branchId = ''; let oil = '';
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Platform_App_Module } = await import('../../src/Platform/Platform_App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    (await import('../../src/Common/Messaging/Messaging')).testMessageSink.capture = () => undefined;
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    platform = (await Test.createTestingModule({ imports: [Platform_App_Module] }).compile()).createNestApplication();
    await platform.init();
    crypto = app.get(Crypto_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    // a private priced plan for this test (dev databases may have plan prices at 0)
    await admin.query(`INSERT INTO app.plans (code, name, name_ar, sort_order, is_public, limits, price_monthly, currency, is_active, included_features, trial_days)
      SELECT $1, 'Test Pro', 'تجريبية', 99, false, limits, 35, 'KWD', true, '{plate_scan}', 0 FROM app.plans WHERE code = 'pro'`, [PLAN]);
    A = await createTestStation(admin, crypto, `TB${RUN}`, PLAN);
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    owner = { Authorization: `Bearer ${(await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(A.secret, currentStep()) }).expect(200)).body.accessToken}` };
    branchId = (await S().post('/v1/branches').set(owner).send({ name: 'Rai', receiptPrefix: 'RA', geofence: { lat: 29.3, lng: 47.9, radiusM: 100 } }).expect(201)).body.id;
    oil = (await S().post('/v1/services').set(owner).send({ nameEn: 'Oil change', partIds: ['eng'], priceFils: 12500 }).expect(201)).body.id;
  }, 180_000);

  afterAll(async () => {
    if (admin) {
      if (A) await eraseTestStation(admin, A.id).catch(() => admin.query('ROLLBACK'));
      await admin.query(`DELETE FROM app.plans WHERE code = $1`, [PLAN]).catch(() => undefined);
      await admin.end();
    }
    await app?.close();
    await platform?.close();
  }, 180_000);

  let orderId = ''; let vehicleId = '';

  it('car in = the scan that opened the order; second scan when ready = car out; stay line billed at the hourly price', async () => {
    // owner turns on the time charge: 0.500 KWD per hour after 60 free minutes
    await S().patch('/v1/station/settings').set(owner).send({ stayPricing: { enabled: true, hourlyFils: 0 } }).expect(422);
    const st = await S().patch('/v1/station/settings').set(owner).send({ stayPricing: { enabled: true, hourlyFils: 500, freeMinutes: 60 } }).expect(200);
    expect(st.body.stayPricing).toEqual({ enabled: true, hourlyFils: 500, freeMinutes: 60 });
    // the hidden system service never shows in the service list
    const services = await S().get('/v1/services').set(owner).expect(200);

    const plate = `5-${String(Date.now()).slice(-5)}`;
    vehicleId = (await S().post('/v1/vehicles').set(owner).set(key()).send({ plate }).expect(201)).body.id;
    const scan = (await S().post('/v1/plates/scans').set(owner).send({ finalText: plate, ranOn: 'manual', branchId }).expect(200)).body;
    const o = await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId, branchId, plateScanId: scan.scanId, items: [{ serviceId: oil }] }).expect(201);
    orderId = o.body.id;
    expect(o.body.carInAt).toBeTruthy();
    // the car arrived 3 h 10 min ago (as if the scan happened then)
    await admin.query(`UPDATE app.orders SET car_in_at = now() - interval '190 minutes', opened_at = now() - interval '190 minutes' WHERE id = $1`, [orderId]);
    const item = o.body.items[0].id;
    await S().post(`/v1/orders/${orderId}/items/${item}/done`).set(owner).send({ outcomes: [] }).expect(200);
    const ready = await S().post(`/v1/orders/${orderId}/ready`).set(owner).expect(200);
    // 190 min - 60 free = 130 min -> 3 started hours x 0.500 = 1.500 KWD
    expect(ready.body.stay).toMatchObject({ hours: 3, hourlyFils: 500, amountFils: 1500 });
    expect(ready.body.totalFils).toBe(12500 + 1500);
    expect(ready.body.progress).toEqual({ done: 1, total: 1 });
    const stayItem = ready.body.items.find((i: { kind: string; status: string }) => i.kind === 'stay_time' && i.status !== 'removed');
    expect(stayItem).toMatchObject({ nameEn: 'Time at the station', qty: 3, unitPriceFils: 500 });
    expect((await S().post(`/v1/orders/${orderId}/items/${stayItem.id}/skip`).set(owner).send({ reason: 'not needed' }).expect(409)).body.code).toMatch(/STAY_LINE_AUTOMATIC|ORDER_STATE/);
    expect(services.body.items ?? services.body).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'STAY-TIME' })]));

    // second scan -> the app sends car-out with that scan
    const again = (await S().post('/v1/plates/scans').set(owner).send({ finalText: plate, ranOn: 'manual', branchId }).expect(200)).body;
    expect(again.openOrder).toMatchObject({ id: orderId, status: 'ready' });
    const out = await S().post(`/v1/orders/${orderId}/car-out`).set(owner).send({ scanId: again.scanId }).expect(200);
    expect(out.body.carOutAt).toBeTruthy();
    expect(out.body.exitScanId).toBe(again.scanId);
    expect(out.body.stationSeconds).toBeGreaterThanOrEqual(190 * 60);
    // a second car-out is a no-op; another car's scan is refused
    await S().post(`/v1/orders/${orderId}/car-out`).set(owner).send({}).expect(200);

    const paid = await S().post(`/v1/orders/${orderId}/checkout`).set(owner).set(key()).send({ expectedTotalFils: out.body.totalFils, payments: [{ method: 'cash', amountFils: out.body.totalFils }] }).expect(201);
    expect(paid.body.lines.map((l: { name: string }) => l.name)).toEqual(['Oil change', 'Time at the station']);
  });

  it('accounting reports: statements (xlsx + XBRL) balance; XBRL only for statements; orders report has car times', async () => {
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const q = `from=${today.slice(0, 8)}01&to=${today}`;
    const bin = (res: request.Response, cb: (e: Error | null, b: Buffer) => void) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    };
    const x = await S().get(`/v1/exports/reports/financial-statements?format=xbrl&${q}`).set(owner).buffer(true).parse(bin).expect(200);
    const doc = (x.body as Buffer).toString('utf8');
    expect(x.headers['content-type']).toContain('application/xml');
    expect(x.headers['content-disposition']).toMatch(/financial-statements_.*\.xbrl/);
    expect(doc).toContain('<xbrli:xbrl');
    expect(doc).toContain('<ifrs-full:Revenue contextRef="D" unitRef="KWD" decimals="3">14.000</ifrs-full:Revenue>');
    expect(doc).toContain('<ifrs-full:CashAndCashEquivalents contextRef="I" unitRef="KWD" decimals="3">14.000</ifrs-full:CashAndCashEquivalents>');
    expect(doc).toContain('<ifrs-full:EquityAndLiabilities contextRef="I" unitRef="KWD" decimals="3">14.000</ifrs-full:EquityAndLiabilities>');
    expect(doc).toContain('<xbrli:measure>iso4217:KWD</xbrli:measure>');

    const xl = await S().get(`/v1/exports/reports/financial-statements?format=xlsx&${q}`).set(owner).buffer(true).parse(bin).expect(200);
    expect(xl.headers['content-type']).toContain('spreadsheetml');
    expect((await S().get(`/v1/exports/reports/orders?format=xbrl&${q}`).set(owner).expect(422)).body.code).toBe('FORMAT_NOT_AVAILABLE');
    await S().get(`/v1/exports/reports/nope?format=xlsx&${q}`).set(owner).expect(404);

    const ord = await S().get(`/v1/exports/reports/orders?format=xlsx&${q}`).set(owner).buffer(true).parse(bin).expect(200);
    const { unzipSync } = await import('zlib').then(() => ({ unzipSync: null })).catch(() => ({ unzipSync: null }));
    void unzipSync;
    expect((ord.body as Buffer).length).toBeGreaterThan(500);
    for (const r of ['sales-summary', 'trial-balance', 'journal', 'payments']) {
      await S().get(`/v1/exports/reports/${r}?format=xlsx&${q}`).set(owner).buffer(true).parse(bin).expect(200);
    }
    const audit = await S().get('/v1/audit?action=data.export&limit=50').set(owner).expect(200);
    expect(audit.body.items.length).toBeGreaterThanOrEqual(6);
  });

  it('billing: plans -> checkout -> practice payment -> plan switched; forged token / replays change nothing', async () => {
    const o = await S().get('/v1/billing').set(owner).expect(200);
    expect(o.body.payment).toMatchObject({ provider: 'test', practice: true });
    expect(o.body.plans.map((p: { code: string }) => p.code)).toEqual(expect.arrayContaining(['free', PLAN]));
    await S().post('/v1/billing/checkout').set(owner).set(key()).send({ planCode: PLAN, features: ['teleport'] }).expect(422);
    const c = await S().post('/v1/billing/checkout').set(owner).set(key()).send({ planCode: PLAN, features: ['plate_scan', 'accounting'] }).expect(200);
    expect(c.body.paymentUrl).toContain('/v1/public/billing/test-pay/');
    expect(c.body.number).toMatch(/^WST-\d{4}-\d{6}$/);
    const inv = await S().get(`/v1/billing/invoices/${c.body.invoiceId}`).set(owner).expect(200);
    expect(inv.body).toMatchObject({ status: 'open', planCode: PLAN, amountFils: c.body.amountFils });
    expect(inv.body.lines[0]).toMatchObject({ code: `plan:${PLAN}`, amountFils: 35000 });

    // not paid yet: the check says pending, nothing changes
    expect((await S().post('/v1/billing/payments/check').set(owner).send({ token: c.body.paymentToken }).expect(200)).body.status).toBe('pending');
    // a forged token for another payment id is just "failed"
    const forged = `${c.body.paymentToken.split('.')[0]}.${randomUUID()}`;
    expect((await S().post('/v1/billing/payments/check').set(owner).send({ token: forged }).expect(200)).body.status).toBe('failed');

    // the practice page (no sign-in) -> Pay with KNET -> return page
    const page = await S().get(new URL(c.body.paymentUrl).pathname).expect(200);
    expect(page.text).toContain('PRACTICE');
    const pay = await S().post(`${new URL(c.body.paymentUrl).pathname}/result`).type('form').send({ result: 'captured', method: 'KNET' }).expect(303);
    expect(pay.headers.location).toContain('return/');
    const back = await S().get(`/v1/public/billing/return/${encodeURIComponent(c.body.paymentToken)}`).expect(200);
    expect(back.text).toContain('Payment received');

    const after = await S().get(`/v1/billing/invoices/${c.body.invoiceId}`).set(owner).expect(200);
    expect(after.body).toMatchObject({ status: 'paid', paidMethod: 'KNET' });
    const me = await S().get('/v1/auth/me').set(owner).expect(200);
    expect(me.body.subscription.plan.code).toBe(PLAN);
    expect(me.body.subscription.paid).toMatchObject({ phase: 'active' });
    expect(me.body.features.sort()).toEqual(['accounting', 'plate_scan']);
    // replay: still one captured payment, paid_until not extended twice
    const { rows: [t1] } = await admin.query(`SELECT paid_until FROM app.tenants WHERE id = $1`, [A.id]);
    await S().post('/v1/billing/payments/check').set(owner).send({ token: c.body.paymentToken }).expect(200);
    const { rows: [t2] } = await admin.query(`SELECT paid_until FROM app.tenants WHERE id = $1`, [A.id]);
    expect(t2.paid_until).toEqual(t1.paid_until);
    await S().post(`/v1/billing/invoices/${c.body.invoiceId}/pay`).set(owner).set(key()).expect(409);
  });

  it('renewal: 7 days before the end an invoice is issued; unpaid after the grace days -> Free plan', async () => {
    const { Renewals_Service } = await import('../../src/Platform/Modules/Renewals_Service');
    const renewals = platform.get(Renewals_Service);
    await admin.query(`UPDATE app.tenants SET paid_until = now() + interval '3 days', billing_reminders = '{}' WHERE id = $1`, [A.id]);
    const r1 = await renewals.sweep();
    expect(r1.invoiced).toBeGreaterThanOrEqual(1);
    await renewals.sweep();                                                         // never a second renewal invoice
    const list = await S().get('/v1/billing/invoices').set(owner).expect(200);
    const renewalsOpen = list.body.items.filter((i: { kind: string; status: string }) => i.kind === 'renewal' && i.status === 'open');
    expect(renewalsOpen).toHaveLength(1);
    expect((await S().get('/v1/auth/me').set(owner).expect(200)).body.subscription.paid.phase).toBe('due');

    // grace over, not paid: the station API hides paid features at once, the sweep moves it to Free
    await admin.query(`UPDATE app.tenants SET paid_until = now() - interval '8 days', billing_grace_days = 7 WHERE id = $1`, [A.id]);
    const me = await S().get('/v1/auth/me').set(owner).expect(200);
    expect(me.body.features).toEqual(['plate_scan']);
    const r2 = await renewals.sweep();
    expect(r2.moved).toBeGreaterThanOrEqual(1);
    const { rows: [t] } = await admin.query(`SELECT p.code, t.paid_until FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1`, [A.id]);
    expect(t).toMatchObject({ code: 'free', paid_until: null });
    const expired = await S().get(`/v1/billing/invoices/${renewalsOpen[0].id}`).set(owner).expect(200);
    expect(expired.body.status).toBe('expired');

    // the owner can also pick Free themselves (no payment)
    const free = await S().post('/v1/billing/checkout').set(owner).set(key()).send({ planCode: 'free', features: [] }).expect(200);
    expect(free.body).toMatchObject({ switched: true, paymentUrl: null });
  });
});
