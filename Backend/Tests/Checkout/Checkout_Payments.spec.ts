/**
 * Checkout_Payments.spec.ts - Phase 5 gate (Docs/Team_Plan/Sources/11_Implementation_Phases_Plan.md):
 *   functional  receipts GAP-FREE under concurrency (a failed checkout does not burn a number); cash / KNET / card /
 *               split with change; refunds (partial, never more than paid, own gap-free numbers) audited with reason;
 *               WhatsApp receipt through the outbox (only with consent) delivered < 60 s after checkout
 *   security    money endpoints idempotent (retry = same receipt, one payment); amount tampering refused (server
 *               total wins); card numbers refused and never stored; receipts / payments / refunds append-only (grants);
 *               worker cannot refund; another station gets 404
 *   performance checkout HTTP time logged (p95 < 500 ms budget is measured next to the database)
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

describeDb('Phase 5: checkout, receipts, payments, refunds', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let relay: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  const sent: Array<{ channel: string; to: string; template: string; text: string }> = [];
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {}; let worker: Record<string, string> = {};
  let oil = ''; let wash = ''; let customerId = ''; let year = 0;
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  let plateNo = 10000;

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    const { Outbox_Relay } = await import('../../src/Common/Outbox/Outbox');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    (await import('../../src/Common/Messaging/Messaging')).testMessageSink.capture = (m) => { sent.push(m); };
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    relay = app.get(Outbox_Relay);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `P5A${RUN}`, 'pro');
    B = await createTestStation(admin, crypto, `P5B${RUN}`);
    owner = await sessionFor(A);
    ownerB = await sessionFor(B);
    year = (await admin.query<{ y: number }>(`SELECT extract(year FROM now() AT TIME ZONE time_zone)::int AS y FROM app.tenants WHERE id = $1`, [A.id])).rows[0].y;
    const branchId = (await S().post('/v1/branches').set(owner).send({ name: 'Shuwaikh', receiptPrefix: 'SH', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    oil = (await S().post('/v1/services').set(owner).send({ nameEn: 'Oil change', nameAr: 'تغيير زيت', partIds: ['eng'], priceFils: 12500 }).expect(201)).body.id;
    wash = (await S().post('/v1/services').set(owner).send({ nameEn: 'Full wash', priceFils: 3500 }).expect(201)).body.id;
    const created = await S().post('/v1/workers').set(owner).set(key()).send({
      fullNameEn: `Cashier ${RUN}`, phone: '+96551234568', jobTitle: 'Cashier', branchIds: [branchId], primaryBranchId: branchId, role: 'worker',
    }).expect(201);
    const device = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: 'jest-worker' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: device, username: created.body.worker.username, password: (await activateLink(S, created.body)) }).expect(200);
    worker = { Authorization: `Bearer ${(await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, created.body)), newPassword: `Worker-${RUN}-Own#7` }).expect(200)).body.accessToken}` };
    customerId = (await S().post('/v1/customers').set(owner).set(key()).send({ name: 'Abdullah Al-Mutairi', phone: '+965 9876 5432', whatsappOptIn: true, preferredLocale: 'ar' }).expect(201)).body.id;
  }, 180_000);

  afterAll(async () => {
    if (admin) {
      const { Storage_Service } = await import('../../src/Common/Storage/Storage_Service');
      const pdfs = await admin.query<{ p: string }>(`SELECT storage_path AS p FROM app.receipt_documents WHERE tenant_id = ANY($1)`, [[A?.id, B?.id].filter(Boolean)]);
      await app.get(Storage_Service).remove(pdfs.rows.map((r) => r.p)).catch(() => undefined);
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

  /** A new car with an order: oil (12.500) + wash (3.500) = 16.000, both done, marked ready. */
  async function readyOrder(withCustomer = false) {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: `7-${plateNo++}`, ...(withCustomer ? { customerId } : {}) }).expect(201);
    const o = await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: car.body.id, items: [{ serviceId: oil }, { serviceId: wash }] }).expect(201);
    for (const i of o.body.items) await S().post(`/v1/orders/${o.body.id}/items/${i.id}/done`).set(owner).send({}).expect(200);
    await S().post(`/v1/orders/${o.body.id}/ready`).set(owner).expect(200);
    return o.body.id as string;
  }
  const cash = (amountFils: number, tenderedFils?: number) => ({ method: 'cash', amountFils, ...(tenderedFils ? { tenderedFils } : {}) });

  let firstReceipt = '';

  it('tampering refused: stale total, amounts not adding up, tendered too low, open order; a failure burns no number', async () => {
    const orderId = await readyOrder(true);
    const pay = (body: object) => S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(key()).send(body);
    expect((await pay({ expectedTotalFils: 15000, payments: [cash(15000)] }).expect(409)).body).toMatchObject({ code: 'TOTAL_CHANGED', errors: [{ totalFils: 16000 }] });
    expect((await pay({ expectedTotalFils: 16000, payments: [cash(15000)] }).expect(422)).body.code).toBe('AMOUNT_MISMATCH');
    expect((await pay({ expectedTotalFils: 16000, payments: [cash(16000, 10000)] }).expect(422)).body.code).toBe('TENDERED_TOO_LOW');
    expect((await pay({ expectedTotalFils: 16000, payments: [{ method: 'cash', amountFils: -16000 }] }).expect(400)).body.code).toBe('VALIDATION_FAILED');
    expect((await S().post(`/v1/orders/${orderId}/checkout`).set(worker).send({ expectedTotalFils: 16000, payments: [cash(16000)] }).expect(400)).body.code)
      .toBe('IDEMPOTENCY_KEY_REQUIRED');
    // split: 10.000 cash (20.000 given) + 6.000 KNET -> change 10.000
    const ok = await pay({ expectedTotalFils: 16000, payments: [cash(10000, 20000), { method: 'knet', amountFils: 6000, reference: 'K512345' }] }).expect(201);
    firstReceipt = ok.body.id;
    expect(ok.body).toMatchObject({
      number: `SH-${year}-000001`, totalFils: 16000, changeFils: 10000, currency: 'KWD', whatsappQueued: true, customer: 'Abdullah Al-Mutairi',
      lines: [{ name: 'Oil change', unitFils: 12500, qty: 1 }, { name: 'Full wash', unitFils: 3500 }],
      payments: [{ method: 'cash', amountFils: 10000, tenderedFils: 20000 }, { method: 'knet', amountFils: 6000, reference: 'K512345' }],
    });
    expect((await S().get(`/v1/orders/${orderId}`).set(worker).expect(200)).body.status).toBe('closed');
    const again = await pay({ expectedTotalFils: 16000, payments: [cash(16000)] }).expect(409);
    expect(again.body).toMatchObject({ code: 'ORDER_ALREADY_PAID', errors: [{ receiptId: firstReceipt }] });
    const open = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: `7-${plateNo++}` }).expect(201);
    const openOrder = await S().post('/v1/orders').set(owner).set(key()).send({ vehicleId: open.body.id, items: [{ serviceId: wash }] }).expect(201);
    expect((await S().post(`/v1/orders/${openOrder.body.id}/checkout`).set(worker).set(key()).send({ expectedTotalFils: 3500, payments: [cash(3500)] }).expect(409)).body.code)
      .toBe('ORDER_STATE');
  });

  it('card numbers are refused and never stored; KNET / card need the terminal reference', async () => {
    const orderId = await readyOrder();
    const pay = (p: object) => S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(key()).send({ expectedTotalFils: 16000, payments: [p] });
    expect((await pay({ method: 'card', amountFils: 16000, reference: '4111 1111 1111 1111' }).expect(422)).body.code).toBe('CARD_DATA_REFUSED');
    expect((await pay({ method: 'card', amountFils: 16000, reference: '4111-1111-1111-1111' }).expect(422)).body.code).toBe('CARD_DATA_REFUSED');
    expect((await pay({ method: 'knet', amountFils: 16000 }).expect(422)).body.code).toBe('REFERENCE_REQUIRED');
    const ok = await pay({ method: 'card', amountFils: 16000, reference: 'AUTH-883412' }).expect(201);
    expect(ok.body.number).toBe(`SH-${year}-000002`);                                  // the 3 refusals took no number
    const leaked = await admin.query(`SELECT 1 FROM app.payments WHERE reference ~ '\\d{13,}' OR reference LIKE '%4111%'`);
    expect(leaked.rowCount).toBe(0);
  });

  it('GATE: 12 checkouts at the same moment get 12 consecutive numbers, no gaps, no duplicates', async () => {
    const orders: string[] = [];
    for (let i = 0; i < 12; i++) orders.push(await readyOrder());
    const times: number[] = [];
    const results = await Promise.all(orders.map(async (id) => {
      const t0 = Date.now();
      const r = await S().post(`/v1/orders/${id}/checkout`).set(worker).set(key()).send({ expectedTotalFils: 16000, payments: [cash(16000)] });
      times.push(Date.now() - t0);
      return r;
    }));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const seqs = results.map((r) => Number(r.body.number.split('-').pop())).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 3));
    const all = await admin.query<{ seq: number }>(`SELECT seq FROM app.receipts WHERE tenant_id = $1 AND year = $2 ORDER BY seq`, [A.id, year]);
    expect(all.rows.map((r) => r.seq)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    times.sort((a, b) => a - b);
    console.log(`[gate] checkout HTTP (12 parallel, laptop -> database): median ${times[6]} ms, p95 ${times[11]} ms`);
  }, 240_000);

  it('idempotent: the same key twice = the same receipt and ONE payment', async () => {
    const orderId = await readyOrder();
    const k = key();
    const body = { expectedTotalFils: 16000, payments: [cash(16000, 20000)] };
    const [a, b] = await Promise.all([S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(k).send(body), S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(k).send(body)]);
    const okOnes = [a, b].filter((r) => r.status === 201);
    expect(okOnes.length).toBeGreaterThanOrEqual(1);
    const replay = await S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(k).send(body).expect(201);
    expect(replay.body.id).toBe(okOnes[0].body.id);
    const pays = await admin.query(`SELECT 1 FROM app.payments p JOIN app.receipts r ON r.id = p.receipt_id WHERE r.order_id = $1`, [orderId]);
    expect(pays.rowCount).toBe(1);
  });

  it('receipt PDF + WhatsApp: rendered after commit (outbox), Arabic, PDF link in the message, delivered < 60 s, only with consent', async () => {
    expect((await admin.query(`SELECT 1 FROM app.outbox WHERE tenant_id = $1 AND dedupe_key = $2`, [A.id, `render:${firstReceipt}`])).rowCount).toBe(1);
    const orderId = await readyOrder(true);
    const paid = await S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(key()).send({ expectedTotalFils: 16000, payments: [cash(16000)] }).expect(201);
    expect(paid.body).toMatchObject({ whatsappQueued: true });
    expect((await S().get(`/v1/receipts/${paid.body.id}/pdf`).set(worker).expect(409)).body.code).toBe('PDF_NOT_READY');
    expect((await S().get(`/v1/receipts/${paid.body.id}`).set(worker).expect(200)).body).toMatchObject({ pdfReady: false, whatsappStatus: 'sending' });
    for (let i = 0; i < 6 && !sent.some((m) => m.text.includes(paid.body.number)); i++) await relay.drainOnce(200, A.id);   // pass 1 renders, pass 2 sends
    const msg = sent.find((m) => m.template === 'receipt' && m.text.includes(paid.body.number));
    expect(msg).toMatchObject({ channel: 'whatsapp', to: '+96598765432' });
    expect(msg!.text).toContain('إيصال');
    expect(msg!.text).toContain('16.000');
    expect(msg!.text).toMatch(/الإيصال PDF: https:\/\/\S+\/storage\/v1\/object\/sign\/station-files\/tenants\//);
    const pdf = (await S().get(`/v1/receipts/${paid.body.id}/pdf`).set(worker).expect(200)).body;
    expect(pdf).toMatchObject({ locale: 'ar', expiresInSeconds: 300 });
    const bytes = Buffer.from(await (await fetch(pdf.url)).arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
    expect(bytes.length).toBeGreaterThan(5000);
    expect((await S().get(`/v1/receipts/${paid.body.id}`).set(worker).expect(200)).body).toMatchObject({ pdfReady: true, whatsappStatus: 'sent' });
    const timing = await admin.query<{ s: number }>(
      `SELECT extract(epoch FROM m.done_at - r.created_at)::float AS s FROM app.outbox r, app.outbox m
        WHERE r.tenant_id = $1 AND r.dedupe_key = $2 AND m.tenant_id = $1 AND m.dedupe_key LIKE $3`, [A.id, `render:${paid.body.id}`, `receipt:${paid.body.id}:%`]);
    expect(timing.rows[0].s).toBeLessThan(60);
    console.log(`[gate] WhatsApp receipt with PDF: checkout committed -> sent ${timing.rows[0].s.toFixed(1)} s (two relay passes; the live relay polls every 2 s)`);
    // walk-ins and customers without consent: no WhatsApp, but the PDF is still made (shared from the phone)
    const queued = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM app.receipts WHERE tenant_id = $1 AND whatsapp_queued`, [A.id]);
    expect(queued.rows[0].n).toBe(2);
    expect(sent.filter((m) => m.template === 'receipt').every((m) => m.to === '+96598765432')).toBe(true);
    // resend: a new message, never a new payment or receipt (CHK-04)
    await S().post(`/v1/receipts/${paid.body.id}/whatsapp`).set(worker).expect(200);
    for (let i = 0; i < 4; i++) await relay.drainOnce(200, A.id);
    expect(sent.filter((m) => m.text.includes(paid.body.number))).toHaveLength(2);
    expect((await admin.query(`SELECT 1 FROM app.payments WHERE receipt_id = $1`, [paid.body.id])).rowCount).toBe(1);
  }, 180_000);

  it('refunds: worker refused; partial refund audited with reason and its own number; never more than paid, even in parallel', async () => {
    const r = (who: Record<string, string>, body: object) => S().post(`/v1/receipts/${firstReceipt}/refunds`).set(who).set(key()).send(body);
    expect((await r(worker, { amountFils: 1000, method: 'cash', reason: 'Wrong item' }).expect(403)).body.code).toBe('FORBIDDEN');
    const one = await r(owner, { amountFils: 3500, method: 'cash', reason: 'Wash not done properly' }).expect(201);
    expect(one.body).toMatchObject({ refundedFils: 3500, refundableFils: 12500, refunds: [{ number: `R-SH-${year}-000001`, amountFils: 3500, reason: 'Wash not done properly' }] });
    expect((await r(owner, { amountFils: 12501, method: 'cash', reason: 'Too much' }).expect(422)).body).toMatchObject({ code: 'REFUND_TOO_LARGE', errors: [{ refundableFils: 12500 }] });
    expect((await r(owner, { amountFils: 100, method: 'card', reason: 'card refund', reference: '5555555555554444' }).expect(422)).body.code).toBe('CARD_DATA_REFUSED');
    const parallel = await Promise.all([1, 2, 3].map(() => r(owner, { amountFils: 5000, method: 'knet', reason: 'Parallel try', reference: 'RF-1' })));
    expect(parallel.filter((x) => x.status === 201)).toHaveLength(2);                 // 12.500 left: two of 5.000 fit, the third not
    const sum = await admin.query<{ s: string }>(`SELECT sum(amount_fils) AS s FROM app.refunds WHERE receipt_id = $1`, [firstReceipt]);
    expect(Number(sum.rows[0].s)).toBe(13500);
    const nums = await admin.query<{ seq: number }>(`SELECT seq FROM app.refunds WHERE tenant_id = $1 ORDER BY seq`, [A.id]);
    expect(nums.rows.map((x) => x.seq)).toEqual([1, 2, 3]);
    const audit = await admin.query(`SELECT 1 FROM app.audit_logs WHERE tenant_id = $1 AND action = 'receipt.refund'`, [A.id]);
    expect(audit.rowCount).toBe(3);
    expect((await S().get(`/v1/customers/${customerId}`).set(owner).expect(200)).body.stats.totalSpendFils).toBe(2 * 16000 - 13500);   // 2 receipts - refunds
  });

  it('append-only by grants; list for the accountant view; IDOR: another station gets 404', async () => {
    for (const t of ['receipts', 'payments', 'refunds']) {
      const g = await admin.query<{ u: boolean; d: boolean }>(
        `SELECT has_table_privilege('app_rw', 'app.${t}', 'UPDATE') AS u, has_table_privilege('app_rw', 'app.${t}', 'DELETE') AS d`);
      expect([t, g.rows[0]]).toEqual([t, { u: false, d: false }]);
    }
    const list = (await S().get('/v1/receipts?limit=5').set(owner).expect(200)).body;
    expect(list.items).toHaveLength(5);
    expect(list.totalsByMethod).toMatchObject({ knet: 6000, card: 16000 });
    expect(list.totalsByMethod.cash).toBe(10000 + 16000 * 14);
    expect((await S().get('/v1/receipts').set(worker).expect(403)).body.code).toBe('FORBIDDEN');
    const orderId = (await admin.query<{ order_id: string }>(`SELECT order_id FROM app.receipts WHERE id = $1`, [firstReceipt])).rows[0].order_id;
    for (const [m, url, body] of [['get', `/v1/receipts/${firstReceipt}`], ['get', `/v1/orders/${orderId}/receipt`],
      ['post', `/v1/receipts/${firstReceipt}/refunds`, { amountFils: 100, method: 'cash', reason: 'hack attempt' }],
      ['post', `/v1/receipts/${firstReceipt}/whatsapp`], ['post', `/v1/orders/${orderId}/checkout`, { expectedTotalFils: 16000, payments: [cash(16000)] }]] as Array<[string, string, unknown?]>) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const res = await (S() as any)[m](url).set(ownerB).set(key()).send(body ?? {});
      expect([url, res.status]).toEqual([url, 404]);
    }
    expect((await S().get('/v1/receipts').set(ownerB).expect(200)).body.items).toEqual([]);
  });
});
