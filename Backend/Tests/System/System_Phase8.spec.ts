/**
 * System_Phase8.spec.ts - Phase 8 gate:
 *   notifications  order ready / refund / drawer reminder reach the right people (permission + branch), never the actor,
 *                  once per event; read / unread; a station preference switches a kind off; push goes out through the outbox
 *   exports        xlsx / csv with the right rows, branch scope, masked phones for non-owners, no formula injection,
 *                  every export audited; permission refused (403)
 *   settings/plan  read by all, changed only with settings.manage, optimistic version; plan usage
 *   support        one active grant at a time, revocable, audited, owner-only
 *   audit          category filter
 */
import { activateLink } from '../Helpers/Account_Links';
import 'dotenv/config';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { inflateRawSync } from 'zlib';
import { createTestStation, eraseTestStation, Test_Station, TEST_OWNER_PASSWORD } from '../Helpers/Test_Station';

process.env.OUTBOX_RELAY = 'off';
const ready = !!process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('YOUR-')
  && !!process.env.MIGRATION_DATABASE_URL && !process.env.MIGRATION_DATABASE_URL.includes('YOUR-');
const describeDb = ready ? describe : describe.skip;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);

/** Reads one file out of an .xlsx (zip) - enough to check what was written. */
function unzipEntry(zip: Buffer, name: string): string | null {
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const method = zip.readUInt16LE(at + 8);
    const size = zip.readUInt32LE(at + 18);
    const nameLen = zip.readUInt16LE(at + 26);
    const extra = zip.readUInt16LE(at + 28);
    const n = zip.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const data = zip.subarray(at + 30 + nameLen + extra, at + 30 + nameLen + extra + size);
    if (n === name) return (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    at += 30 + nameLen + extra + size;
  }
  return null;
}

describeDb('Phase 8: notifications, exports, settings, plan, support access', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let relay: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  const pushes: Array<{ platform: string; token: string; title: string; kind: string }> = [];
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  let worker: Record<string, string> = {}; let cashier: Record<string, string> = {}; let accountant: Record<string, string> = {};
  let manager: Record<string, string> = {}; let otherCashier: Record<string, string> = {};
  let branchId = ''; let otherBranch = ''; let oil = ''; let receiptNumber = ''; let receiptId = '';
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  let plateNo = 30000;

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    const { Outbox_Relay } = await import('../../src/Common/Outbox/Outbox');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    (await import('../../src/Common/Notify/Push_Sender')).testPushSink.capture = (m) => { pushes.push(m); };
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    relay = app.get(Outbox_Relay);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `P8A${RUN}`, 'pro');
    B = await createTestStation(admin, crypto, `P8B${RUN}`);
    owner = await ownerSession(A);
    ownerB = await ownerSession(B);
    branchId = (await S().post('/v1/branches').set(owner).send({ name: 'Shuwaikh', receiptPrefix: 'SH', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    otherBranch = (await S().post('/v1/branches').set(owner).send({ name: 'Kaifan', receiptPrefix: 'KF', geofence: { lat: 29.33, lng: 47.97, radiusM: 100 } }).expect(201)).body.id;
    oil = (await S().post('/v1/services').set(owner).send({ nameEn: 'Oil change', priceFils: 12500 }).expect(201)).body.id;
    worker = (await staff('worker', 'Mechanic', '+96552220001', branchId)).auth;
    cashier = (await staff('cashier', 'Cashier', '+96552220002', branchId)).auth;
    otherCashier = (await staff('cashier', 'Kaifan Cashier', '+96552220003', otherBranch)).auth;
    accountant = (await staff('accountant', 'Accountant', '+96552220004', branchId)).auth;
    manager = (await staff('branch_manager', 'Manager', '+96552220005', branchId)).auth;
  }, 240_000);

  afterAll(async () => {
    if (admin) {
      for (const s of [A, B].filter(Boolean)) await eraseTestStation(admin, s.id).catch(() => admin.query('ROLLBACK'));
      await admin.end();
    }
    await app?.close();
  }, 180_000);

  async function ownerSession(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  async function staff(role: string, title: string, phone: string, branch: string) {
    const created = await S().post('/v1/workers').set(owner).set(key()).send({
      fullNameEn: `${title} ${RUN}`, phone, jobTitle: title, branchIds: [branch], primaryBranchId: branch, role,
    }).expect(201);
    // devices straight into the table: the bind endpoint allows 5 per minute per address (tested in Phase 1)
    const device = (await admin.query<{ id: string }>(
      `INSERT INTO app.devices (tenant_id, platform, model, os_version, app_version) VALUES ($1,'android',$2,'14','test') RETURNING id`,
      [A.id, `jest-${phone}`])).rows[0].id;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: device, username: created.body.worker.username, password: (await activateLink(S, created.body)) }).expect(200);
    const changed = await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, created.body)), newPassword: `${title.replace(/ /g, '')}-${RUN}-Own#7` }).expect(200);
    let token = changed.body.accessToken as string;
    if (changed.body.setup?.mfa) {
      const auth = { Authorization: `Bearer ${token}` };
      const setup = await S().post('/v1/auth/mfa/setup').set(auth).expect(200);
      token = (await S().post('/v1/auth/mfa/enable').set(auth).send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200)).body.accessToken;
    }
    return { id: created.body.worker.id as string, auth: { Authorization: `Bearer ${token}` } };
  }

  async function readyOrder(customerId?: string) {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: `5-${plateNo++}`, ...(customerId ? { customerId } : {}) }).expect(201);
    const o = await S().post('/v1/orders').set(worker).set(key()).send({ vehicleId: car.body.id, branchId, items: [{ serviceId: oil }] }).expect(201);
    for (const i of o.body.items) await S().post(`/v1/orders/${o.body.id}/items/${i.id}/done`).set(worker).send({}).expect(200);
    await S().post(`/v1/orders/${o.body.id}/ready`).set(worker).expect(200);
    return o.body.id as string;
  }
  const inbox = async (who: Record<string, string>) => (await S().get('/v1/notifications').set(who).expect(200)).body;

  /* -------------------------------------------------------------------------------------- notifications */

  it('order ready notifies who takes payments in that branch - not the actor, not the other branch; push via outbox', async () => {
    await S().put('/v1/me/push-token').set(cashier).send({ platform: 'ios', token: `apns-${'a'.repeat(40)}` }).expect(204);
    await S().put('/v1/me/push-token').set(cashier).send({ platform: 'ios', token: 'bad token with spaces and more chars' }).expect(400);
    const orderId = await readyOrder();
    const c = await inbox(cashier);
    expect(c.unread).toBe(1);
    expect(c.items[0]).toMatchObject({ kind: 'order.ready', data: { orderId } });
    expect(c.items[0].titleEn).toMatch(/is ready to pay$/);
    expect((await inbox(worker)).items).toHaveLength(0);            // the actor
    expect((await inbox(otherCashier)).items).toHaveLength(0);       // other branch
    expect((await inbox(owner)).items.some((n: { kind: string }) => n.kind === 'order.ready')).toBe(true);  // station-wide
    expect((await inbox(accountant)).items.some((n: { kind: string }) => n.kind === 'order.ready')).toBe(false); // no payments.record

    // deliver through the real outbox path; a stray dev server on the same database may grab a row first -> retry it
    for (let i = 0; i < 5 && !pushes.some((p) => p.kind === 'order.ready'); i++) {
      await admin.query(`UPDATE app.outbox SET status = 'pending', next_attempt_at = now(), locked_until = NULL WHERE tenant_id = $1 AND topic = 'push.send' AND status <> 'done'`, [A.id]).catch(() => undefined);
      await relay.drainOnce(50, A.id);
    }
    expect(pushes.find((p) => p.kind === 'order.ready' && p.token.startsWith('apns-'))).toMatchObject({ platform: 'ios' });

    // read: only your own; unread count drops
    const mine = c.items[0].id;
    expect((await S().post('/v1/notifications/read').set(otherCashier).send({ ids: [mine] }).expect(200)).body.marked).toBe(0);
    expect((await S().post('/v1/notifications/read').set(cashier).send({ ids: [mine] }).expect(200)).body.marked).toBe(1);
    expect((await S().get('/v1/notifications/unread-count').set(cashier).expect(200)).body.unread).toBe(0);
    expect((await S().post('/v1/notifications/read').set(cashier).send({}).expect(400)).body.code).toBe('VALIDATION_FAILED');

    // checkout so later tests have a receipt
    const paid = await S().post(`/v1/orders/${orderId}/checkout`).set(cashier).set(key()).send({ expectedTotalFils: 12500, payments: [{ method: 'cash', amountFils: 12500 }] }).expect(201);
    receiptId = paid.body.id; receiptNumber = paid.body.number;
  }, 120_000);

  it('refund notifies finance; a station preference switches a kind off', async () => {
    await S().post(`/v1/receipts/${receiptId}/refunds`).set(owner).set(key()).send({ amountFils: 1000, method: 'cash', reason: 'Goodwill' }).expect(201);
    const acc = await inbox(accountant);
    expect(acc.items.find((n: { kind: string }) => n.kind === 'receipt.refund')).toMatchObject({ data: { receiptId } });
    expect((await inbox(owner)).items.some((n: { kind: string }) => n.kind === 'receipt.refund')).toBe(false);  // the actor

    await S().patch('/v1/station/settings').set(worker).send({ notify: { orderReady: false } }).expect(403);
    const s = await S().patch('/v1/station/settings').set(owner).send({ notify: { orderReady: false } }).expect(200);
    expect(s.body.notify).toEqual({ orderReady: false, lateCheckIn: true, refunds: true, drawerReminder: true, aiModels: true });
    await readyOrder();
    expect((await inbox(cashier)).unread).toBe(0);
    await S().patch('/v1/station/settings').set(owner).send({ notify: { orderReady: true } }).expect(200);
  }, 120_000);

  it('drawer reminder: yesterday had sales and no close -> people who close it are told once', async () => {
    const { rows: [y] } = await admin.query<{ d: string }>(`SELECT ((now() AT TIME ZONE time_zone)::date - 1)::text AS d FROM app.tenants WHERE id = $1`, [A.id]);
    await admin.query(`INSERT INTO app.daily_sales (tenant_id, branch_id, day, receipts, gross_fils, cash_fils) VALUES ($1,$2,$3,4,50000,50000)`, [A.id, branchId, y.d]);
    const first = await inbox(manager);
    const reminders = first.items.filter((n: { kind: string }) => n.kind === 'drawer.not_closed');
    expect(reminders).toHaveLength(1);
    expect(reminders[0].data).toEqual({ branchId, date: y.d });
    expect((await inbox(manager)).items.filter((n: { kind: string }) => n.kind === 'drawer.not_closed')).toHaveLength(1);
    expect((await inbox(cashier)).items.filter((n: { kind: string }) => n.kind === 'drawer.not_closed')).toHaveLength(1);   // cash.close, same branch
    expect((await inbox(otherCashier)).items.filter((n: { kind: string }) => n.kind === 'drawer.not_closed')).toHaveLength(0);
    expect((await inbox(worker)).items.filter((n: { kind: string }) => n.kind === 'drawer.not_closed')).toHaveLength(0);
  }, 60_000);

  /* -------------------------------------------------------------------------------------- exports */

  it('exports: xlsx / csv with the right rows, masked phones for non-owners, no formula injection, audited, refused without permission', async () => {
    const cust = await S().post('/v1/customers').set(owner).set(key()).send({ name: '=HYPERLINK("http://evil")', phone: '+965 9876 5432' }).expect(201);
    expect(cust.body.id).toBeTruthy();

    const x = await S().get('/v1/exports/payments?format=xlsx').set(accountant).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    expect(x.headers['content-disposition']).toMatch(/attachment; filename="payments_\d{4}-\d{2}-01_\d{4}-\d{2}-\d{2}\.xlsx"/);
    const sheet = unzipEntry(x.body as Buffer, 'xl/worksheets/sheet1.xml')!;
    expect(sheet).toContain(receiptNumber);
    expect(sheet).toContain('<v>12.500</v>');
    expect(sheet).toContain('<v>-1.000</v>');                    // the refund
    expect(unzipEntry(x.body as Buffer, '[Content_Types].xml')).toContain('spreadsheetml.sheet.main+xml');

    const ar = await S().get('/v1/exports/customers?format=csv&lang=ar').set(accountant).expect(200);
    const text = ar.text.replace(/^﻿/, '');
    expect(text.split('\r\n')[0]).toContain('الاسم');
    expect(text).toContain(`"'=HYPERLINK(""http://evil"")"`);   // a text cell, never a formula
    expect(text).toContain('••••5432');
    expect(text).not.toContain('98765432');
    const full = await S().get('/v1/exports/customers?format=csv').set(owner).expect(200);
    expect(full.text).toContain('+96598765432');

    const j = await S().get('/v1/exports/journal?format=csv').set(accountant).expect(200);
    expect(j.text).toContain('4900');
    await S().get('/v1/exports/payments').set(worker).expect(403);
    await S().get('/v1/exports/payments').set(manager).expect(403);       // no data.export
    await S().get('/v1/exports/journal').set(cashier).expect(403);
    await S().get('/v1/exports/secrets').set(owner).expect(404);
    expect((await S().get('/v1/exports/orders?from=2026-12-05&to=2026-01-01').set(owner).expect(422)).body.code).toBe('RANGE_INVALID');
    const audit = await admin.query(`SELECT details FROM app.audit_logs WHERE tenant_id = $1 AND action = 'data.export' ORDER BY seq`, [A.id]);
    expect(audit.rows.map((r) => r.details.dataset)).toEqual(['payments', 'customers', 'customers', 'journal']);
    // IDOR: another station's owner exports only its own (empty) data
    const theirs = await S().get('/v1/exports/payments?format=csv').set(ownerB).expect(200);
    expect(theirs.text).not.toContain(receiptNumber);
  }, 120_000);

  it('finance PDF prints when Chrome is set up (503 otherwise); refused without reports.finance', async () => {
    const url = '/v1/exports/finance-summary.pdf?from=2026-12-01&to=2026-12-31';
    await S().get(url).set(cashier).expect(403);
    const r = await S().get(url).set(accountant);
    if (process.env.CHROME_PATH) {
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
    } else {
      expect(r.status).toBe(503);
    }
  }, 90_000);

  /* -------------------------------------------------------------------------------------- settings, plan, support, audit */

  it('settings readable by all, version-checked; plan usage for the owner only', async () => {
    const s = await S().get('/v1/station/settings').set(worker).expect(200);
    expect(s.body).toMatchObject({ receiptLogo: true, askRating: false, knet: { mode: 'manual_reference' } });
    expect((await S().patch('/v1/station/settings').set(owner).send({ version: s.body.version + 7, askRating: true }).expect(412)).body.code).toBe('VERSION_CONFLICT');
    expect((await S().patch('/v1/station/settings').set(owner).send({ version: s.body.version, askRating: true }).expect(200)).body.askRating).toBe(true);
    expect((await S().patch('/v1/station/settings').set(owner).send({ color: 'red' }).expect(400)).body.code).toBe('VALIDATION_FAILED');

    const p = await S().get('/v1/station/plan').set(owner).expect(200);
    expect(p.body).toMatchObject({ plan: { code: 'pro' }, usage: { branches: { used: 2 }, workers: { used: 5 } } });
    expect(p.body.usage.plateScansThisMonth.used).toBeGreaterThanOrEqual(0);
    await S().get('/v1/station/plan').set(manager).expect(403);
  });

  it('support access: owner only, one at a time, revocable, audited', async () => {
    await S().post('/v1/station/support-access').set(accountant).send({ minutes: 120 }).expect(403);
    const g = await S().post('/v1/station/support-access').set(owner).send({ minutes: 120, readOnly: true, includeMoney: false }).expect(201);
    expect(g.body.active).toMatchObject({ readOnly: true, includeMoney: false, revokedAt: null });
    expect(Date.parse(g.body.active.expiresAt) - Date.parse(g.body.active.grantedAt)).toBeCloseTo(7_200_000, -4);
    expect((await S().post('/v1/station/support-access').set(owner).send({ minutes: 30 }).expect(409)).body.code).toBe('SUPPORT_ACCESS_ACTIVE');
    await S().post('/v1/station/support-access').set(owner).send({ minutes: 999 }).expect(400);
    expect((await S().delete('/v1/station/support-access').set(owner).expect(200)).body.active).toBeNull();
    await S().delete('/v1/station/support-access').set(owner).expect(404);
    expect((await S().get('/v1/station/support-access').set(ownerB).expect(200)).body.history).toHaveLength(0);
  });

  it('activity log: category filter returns only that kind of action', async () => {
    const money = await S().get('/v1/audit?category=money').set(accountant).expect(200);
    expect(money.body.items.length).toBeGreaterThan(0);
    expect(money.body.items.every((a: { action: string }) => /^(receipt|cash|journal)\./.test(a.action))).toBe(true);
    const settings = await S().get('/v1/audit?category=settings').set(owner).expect(200);
    expect(settings.body.items.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(['support.access_grant', 'station.settings_update', 'data.export']));
    await S().get('/v1/audit?category=money').set(cashier).expect(403);
  });
});
