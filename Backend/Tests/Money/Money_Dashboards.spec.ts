/**
 * Money_Dashboards.spec.ts - Phase 7 gate:
 *   functional  every receipt / refund posts a balanced journal entry in the same transaction; drawer close matches the
 *               payments rows to the fils (opening float + cash sales - cash refunds); difference posted to cash over/short;
 *               after the close no money can be taken on that branch that day (DRAWER_CLOSED, enforced by the database);
 *               corrections are reversing entries (once); finished months can be locked (PERIOD_LOCKED)
 *   security    journal append-only (grants + trigger); reports respect role scopes (worker 403, branch manager only his
 *               branches, accountant station-wide); another station gets 404 everywhere
 *   performance dashboards p95 < 800 ms over one year of data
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

describeDb('Phase 7: journal, cash drawer, dashboards, reports', () => {
  let app: INestApplication;
  let admin: Client;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let crypto: any; let totpCode: (s: string, step: number) => string; let currentStep: () => number;
  let A: Test_Station; let B: Test_Station;
  let owner: Record<string, string> = {}; let ownerB: Record<string, string> = {};
  let worker: Record<string, string> = {}; let manager: Record<string, string> = {}; let accountant: Record<string, string> = {};
  let branchId = ''; let otherBranch = ''; let workerId = ''; let oil = ''; let wash = ''; let today = '';
  const S = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  let plateNo = 20000;
  const receipts: string[] = [];

  beforeAll(async () => {
    const { App_Module } = await import('../../src/App_Module');
    const { Problem_Json_Filter } = await import('../../src/Common/Errors/Problem_Json_Filter');
    const { configureApp } = await import('../../src/Main_Setup');
    const { Crypto_Service } = await import('../../src/Common/Security/Crypto_Service');
    ({ totpCode, currentStep } = await import('../../src/Common/Security/Totp'));
    app = (await Test.createTestingModule({ imports: [App_Module] }).compile()).createNestApplication();
    configureApp(app);
    app.useGlobalFilters(new Problem_Json_Filter());
    await app.init();
    crypto = app.get(Crypto_Service);
    const { migrationConfig } = await import('../../Database/Scripts/Db_Env');
    admin = new Client(migrationConfig());
    await admin.connect();
    A = await createTestStation(admin, crypto, `P7A${RUN}`, 'pro');
    B = await createTestStation(admin, crypto, `P7B${RUN}`);
    owner = await ownerSession(A);
    ownerB = await ownerSession(B);
    today = (await admin.query<{ d: string }>(`SELECT (now() AT TIME ZONE time_zone)::date::text AS d FROM app.tenants WHERE id = $1`, [A.id])).rows[0].d;
    branchId = (await S().post('/v1/branches').set(owner).send({ name: 'Shuwaikh', receiptPrefix: 'SH', geofence: { lat: 29.34, lng: 47.93, radiusM: 100 } }).expect(201)).body.id;
    oil = (await S().post('/v1/services').set(owner).send({ nameEn: 'Oil change', partIds: ['eng'], priceFils: 12500 }).expect(201)).body.id;
    wash = (await S().post('/v1/services').set(owner).send({ nameEn: 'Full wash', priceFils: 3500 }).expect(201)).body.id;
    const w = await staff('worker', 'Cashier', '+96551110001');
    workerId = w.id; worker = w.auth;
    manager = (await staff('branch_manager', 'Manager', '+96551110002')).auth;
    accountant = (await staff('accountant', 'Accountant', '+96551110003')).auth;
  }, 240_000);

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

  async function ownerSession(st: Test_Station) {
    const deviceId = (await S().post('/v1/devices/bind').send({ stationCode: st.code, platform: 'android', model: 'jest' }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: st.code, deviceId, username: 'owner.test', password: TEST_OWNER_PASSWORD }).expect(200);
    const ok = await S().post('/v1/auth/mfa/verify').send({ mfaToken: first.body.mfaToken, code: totpCode(st.secret, currentStep()) }).expect(200);
    return { Authorization: `Bearer ${ok.body.accessToken}` };
  }

  /** A staff account in branch SH, signed in with its own password (and 2FA for the accountant). */
  async function staff(role: string, title: string, phone: string) {
    const created = await S().post('/v1/workers').set(owner).set(key()).send({
      fullNameEn: `${title} ${RUN}`, phone, jobTitle: title, branchIds: [branchId], primaryBranchId: branchId, role,
    }).expect(201);
    const device = (await S().post('/v1/devices/bind').send({ stationCode: A.code, platform: 'android', model: `jest-${role}` }).expect(200)).body.deviceId;
    const first = await S().post('/v1/auth/login').send({ stationCode: A.code, deviceId: device, username: created.body.worker.username, password: (await activateLink(S, created.body)) }).expect(200);
    const changed = await S().post('/v1/auth/password').set({ Authorization: `Bearer ${first.body.accessToken}` })
      .send({ currentPassword: (await activateLink(S, created.body)), newPassword: `${title}-${RUN}-Own#7` }).expect(200);
    let token = changed.body.accessToken as string;
    if (changed.body.setup?.mfa) {
      const auth = { Authorization: `Bearer ${token}` };
      const setup = await S().post('/v1/auth/mfa/setup').set(auth).expect(200);
      token = (await S().post('/v1/auth/mfa/enable').set(auth).send({ code: totpCode(setup.body.secret, currentStep()) }).expect(200)).body.accessToken;
    }
    return { id: created.body.worker.id as string, auth: { Authorization: `Bearer ${token}` } };
  }

  /** Oil (12.500) + wash (3.500) = 16.000, done by the cashier, ready to pay. */
  async function readyOrder() {
    const car = await S().post('/v1/vehicles').set(owner).set(key()).send({ plate: `9-${plateNo++}` }).expect(201);
    const o = await S().post('/v1/orders').set(owner).set(key())
      .send({ vehicleId: car.body.id, branchId, items: [{ serviceId: oil, assigneeId: workerId }, { serviceId: wash, assigneeId: workerId }] }).expect(201);
    for (const i of o.body.items) await S().post(`/v1/orders/${o.body.id}/items/${i.id}/done`).set(owner).send({}).expect(200);
    await S().post(`/v1/orders/${o.body.id}/ready`).set(owner).expect(200);
    return o.body.id as string;
  }
  const pay = (orderId: string, payments: object[]) =>
    S().post(`/v1/orders/${orderId}/checkout`).set(worker).set(key()).send({ expectedTotalFils: 16000, payments });

  /* -------------------------------------------------------------------------------------- journal */

  it('every receipt and refund posts a balanced journal entry; trial balance balances', async () => {
    receipts.push((await pay(await readyOrder(), [{ method: 'cash', amountFils: 16000, tenderedFils: 20000 }]).expect(201)).body.id);
    receipts.push((await pay(await readyOrder(), [{ method: 'knet', amountFils: 16000, reference: 'K700001' }]).expect(201)).body.id);
    receipts.push((await pay(await readyOrder(), [{ method: 'cash', amountFils: 9000 }, { method: 'card', amountFils: 7000, reference: 'C700002' }]).expect(201)).body.id);
    await S().post(`/v1/receipts/${receipts[0]}/refunds`).set(owner).set(key()).send({ amountFils: 3500, method: 'cash', reason: 'Wash not done' }).expect(201);

    const j = await S().get('/v1/journal-entries').set(accountant).expect(200);
    expect(j.body.items).toHaveLength(4);
    for (const e of j.body.items) {
      const d = e.lines.reduce((s: number, l: { debitFils: number }) => s + l.debitFils, 0);
      const c = e.lines.reduce((s: number, l: { creditFils: number }) => s + l.creditFils, 0);
      expect(d).toBe(c);
      expect(d).toBeGreaterThan(0);
    }
    const refund = j.body.items.find((e: { source: string }) => e.source === 'refund');
    expect(refund.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: '4900', debitFils: 3500 }), expect.objectContaining({ account: '1000', creditFils: 3500 })]));
    const tb = await S().get('/v1/ledger/trial-balance').set(accountant).expect(200);
    expect(tb.body.balanced).toBe(true);
    const acc = (code: string) => tb.body.accounts.find((a: { code: string }) => a.code === code);
    expect(acc('4000').creditFils).toBe(48000);
    expect(acc('1000').balanceFils).toBe(16000 + 9000 - 3500);
    expect(acc('1010').balanceFils).toBe(16000 + 7000);
    expect(acc('4900').debitFils).toBe(3500);
  }, 120_000);

  it('journal is append-only: grants refuse edits, the database refuses an unbalanced entry', async () => {
    const g = await admin.query<{ upd_lines: boolean; del_lines: boolean; del_entries: boolean; memo: boolean; status: boolean; upd_close: boolean }>(
      `SELECT has_table_privilege('app_rw', 'app.journal_lines', 'UPDATE') AS upd_lines, has_table_privilege('app_rw', 'app.journal_lines', 'DELETE') AS del_lines,
              has_table_privilege('app_rw', 'app.journal_entries', 'DELETE') AS del_entries,
              has_column_privilege('app_rw', 'app.journal_entries', 'memo', 'UPDATE') AS memo,
              has_column_privilege('app_rw', 'app.journal_entries', 'status', 'UPDATE') AS status,
              has_table_privilege('app_rw', 'app.drawer_closes', 'UPDATE') AS upd_close`);
    expect(g.rows[0]).toEqual({ upd_lines: false, del_lines: false, del_entries: false, memo: false, status: true, upd_close: false });
    await admin.query('BEGIN');
    try {
      const { rows: [e] } = await admin.query<{ id: string }>(
        `INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo) VALUES ($1,$2,$3,'correction',$4,'bad') RETURNING id`,
        [A.id, branchId, today, randomUUID()]);
      await admin.query(`INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils) VALUES ($1,$2,'1000',500,0)`, [A.id, e.id]);
      await expect(admin.query('COMMIT')).rejects.toThrow(/JOURNAL_UNBALANCED/);
    } finally {
      await admin.query('ROLLBACK').catch(() => undefined);
    }
  });

  it('confirm once; correction = reversing entry (+ replacement), only once, must balance', async () => {
    const j = await S().get('/v1/journal-entries?source=receipt').set(accountant).expect(200);
    // the all-cash receipt (16.000 cash)
    const target = j.body.items.find((e: { lines: Array<{ account: string; debitFils: number }> }) =>
      e.lines.some((l) => l.account === '1000' && l.debitFils === 16000)).id;
    await S().post(`/v1/journal-entries/${target}/confirm`).set(worker).set(key()).expect(403);
    await S().post(`/v1/journal-entries/${target}/confirm`).set(manager).set(key()).expect(403);
    expect((await S().post(`/v1/journal-entries/${target}/confirm`).set(accountant).set(key()).expect(200)).body.status).toBe('confirmed');
    expect((await S().post(`/v1/journal-entries/${target}/confirm`).set(accountant).set(key()).expect(409)).body.code).toBe('ALREADY_CONFIRMED');

    const bad = await S().post(`/v1/journal-entries/${target}/reverse`).set(accountant).set(key())
      .send({ reason: 'Wrong split', lines: [{ account: '1000', debitFils: 100, creditFils: 0 }, { account: '4000', debitFils: 0, creditFils: 90 }] }).expect(422);
    expect(bad.body.code).toBe('JOURNAL_UNBALANCED');
    const fixed = await S().post(`/v1/journal-entries/${target}/reverse`).set(accountant).set(key()).send({
      reason: 'Recorded as cash, was KNET',
      lines: [{ account: '1010', debitFils: 16000, creditFils: 0 }, { account: '4000', debitFils: 0, creditFils: 16000 }],
    }).expect(201);
    expect(fixed.body.reversalId).toBeTruthy();
    expect(fixed.body.replacementId).toBeTruthy();
    expect((await S().post(`/v1/journal-entries/${target}/reverse`).set(accountant).set(key()).send({ reason: 'again' }).expect(409)).body.code).toBe('ALREADY_REVERSED');
    const tb = await S().get('/v1/ledger/trial-balance').set(accountant).expect(200);
    expect(tb.body.balanced).toBe(true);
    // the receipts' own rows never changed
    const lines = await admin.query(`SELECT count(*)::int AS n FROM app.journal_lines WHERE entry_id = $1`, [target]);
    expect(lines.rows[0].n).toBeGreaterThanOrEqual(2);
    const audit = await admin.query(`SELECT count(*)::int AS n FROM app.audit_logs WHERE tenant_id = $1 AND action IN ('journal.confirm','journal.correct')`, [A.id]);
    expect(audit.rows[0].n).toBe(2);
  }, 60_000);

  it('periods: only finished months can be locked, once; nothing can be posted into a locked month', async () => {
    const current = today.slice(0, 7);
    const d = new Date(`${current}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
    const previous = d.toISOString().slice(0, 7);
    expect((await S().post(`/v1/periods/${current}/lock`).set(accountant).set(key()).expect(422)).body.code).toBe('PERIOD_NOT_FINISHED');
    await S().post(`/v1/periods/${previous}/lock`).set(manager).set(key()).expect(403);
    expect((await S().post(`/v1/periods/2026-13/lock`).set(accountant).set(key()).expect(400)).body.code).toBe('PERIOD_INVALID');
    const locked = await S().post(`/v1/periods/${previous}/lock`).set(accountant).set(key()).expect(200);
    expect(locked.body.locked[0].period).toBe(previous);
    expect((await S().post(`/v1/periods/${previous}/lock`).set(accountant).set(key()).expect(409)).body.code).toBe('ALREADY_LOCKED');
    await admin.query('BEGIN');
    try {
      await expect(admin.query(
        `INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo) VALUES ($1,$2,$3,'correction',$4,'late')`,
        [A.id, branchId, `${previous}-15`, randomUUID()])).rejects.toThrow(/PERIOD_LOCKED/);
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  /* -------------------------------------------------------------------------------------- scopes + IDOR */

  it('role scopes: worker refused, branch manager limited to his branches, accountant station-wide', async () => {
    otherBranch = (await S().post('/v1/branches').set(owner).send({ name: 'Kaifan', receiptPrefix: 'KF', geofence: { lat: 29.33, lng: 47.97, radiusM: 100 } }).expect(201)).body.id;
    await S().get('/v1/dashboard/owner').set(worker).expect(403);
    await S().get(`/v1/dashboard/finance?from=${today}&to=${today}`).set(worker).expect(403);
    await S().get('/v1/journal-entries').set(worker).expect(403);
    await S().get(`/v1/cash-drawer?branchId=${branchId}`).set(worker).expect(403);
    await S().get('/v1/money/movements').set(worker).expect(403);

    const m = await S().get('/v1/dashboard/owner?range=today').set(manager).expect(200);
    expect(m.body).toMatchObject({ revenueFils: 48000, receipts: 3, refundsFils: 3500, averageTicketFils: 16000 });
    expect((await S().get(`/v1/dashboard/owner?branchId=${otherBranch}`).set(manager).expect(404)).body.code).toBe('NOT_FOUND');
    await S().get(`/v1/cash-drawer?branchId=${otherBranch}`).set(manager).expect(404);
    await S().get(`/v1/dashboard/finance?from=${today}&to=${today}`).set(manager).expect(403);
    await S().get('/v1/journal-entries').set(manager).expect(403);

    const f = await S().get(`/v1/dashboard/finance?from=${today}&to=${today}`).set(accountant).expect(200);
    expect(f.body).toMatchObject({ receipts: 3, grossFils: 48000, refundsFils: 3500, netAfterRefundsFils: 44500,
      byMethod: { cashFils: 25000, knetFils: 16000, cardFils: 7000, cashRefundsFils: 3500 } });
    expect((await S().get(`/v1/dashboard/owner?branchId=${otherBranch}`).set(accountant).expect(403)).body.code).toBeDefined(); // no reports.operations

    const mv = await S().get(`/v1/money/movements?kind=all`).set(accountant).expect(200);
    expect(mv.body.items).toHaveLength(5);                     // 4 payments + 1 refund
    expect((await S().get(`/v1/money/movements?kind=refunds`).set(accountant).expect(200)).body.items[0]).toMatchObject({ kind: 'refund', amountFils: 3500 });

    // performance: own numbers for the worker; anyone in scope for the manager
    const own = await S().get(`/v1/workers/${workerId}/performance?from=${today}&to=${today}`).set(worker).expect(200);
    expect(own.body).toMatchObject({ userId: workerId, servicesDone: 6, serviceRevenueFils: 48000 });
    await S().get(`/v1/workers/${A.ownerId}/performance?from=${today}&to=${today}`).set(worker).expect(403);
    const team = await S().get(`/v1/reports/performance?from=${today}&to=${today}`).set(manager).expect(200);
    expect(team.body.workers[0]).toMatchObject({ userId: workerId, servicesDone: 6 });
  }, 60_000);

  it('IDOR: another station gets 404 for every Phase 7 id', async () => {
    const j = await S().get('/v1/journal-entries').set(accountant).expect(200);
    const entry = j.body.items[0].id;
    const calls = [
      S().get(`/v1/cash-drawer?branchId=${branchId}`).set(ownerB),
      S().post('/v1/cash-drawer/close').set(ownerB).set(key()).send({ branchId, countedFils: 0 }),
      S().post(`/v1/journal-entries/${entry}/confirm`).set(ownerB).set(key()),
      S().post(`/v1/journal-entries/${entry}/reverse`).set(ownerB).set(key()).send({ reason: 'hacked' }),
      S().get(`/v1/dashboard/owner?branchId=${branchId}`).set(ownerB),
      S().get(`/v1/workers/${workerId}/performance?from=${today}&to=${today}`).set(ownerB),
    ];
    for (const r of await Promise.all(calls)) expect(r.status).toBe(404);
    const theirs = await S().get('/v1/journal-entries').set(ownerB).expect(200);
    expect(theirs.body.items).toHaveLength(0);
  }, 60_000);

  /* -------------------------------------------------------------------------------------- drawer */

  it('drawer close matches the payments rows to the fils; then no money can be taken there today', async () => {
    const waiting = await readyOrder();                     // paid AFTER the close -> refused
    const preview = await S().get(`/v1/cash-drawer?branchId=${branchId}`).set(manager).expect(200);
    const truth = await admin.query<{ cash: string; ref: string }>(
      `SELECT (SELECT coalesce(sum(p.amount_fils), 0) FROM app.payments p JOIN app.receipts r ON r.id = p.receipt_id WHERE r.branch_id = $1 AND p.method = 'cash') AS cash,
              (SELECT coalesce(sum(amount_fils), 0) FROM app.refunds WHERE branch_id = $1 AND method = 'cash') AS ref`, [branchId]);
    expect(preview.body).toMatchObject({ status: 'open', date: today, cashSalesFils: Number(truth.rows[0].cash), cashRefundsFils: Number(truth.rows[0].ref),
      knetFils: 16000, cardFils: 7000, receipts: 3, previousLeftFils: null });
    expect(preview.body.cashSalesFils - preview.body.cashRefundsFils).toBe(21500);

    const opening = 20000;
    const expected = opening + 21500;
    const close = (body: object) => S().post('/v1/cash-drawer/close').set(manager).set(key()).send({ branchId, openingFloatFils: opening, ...body });
    expect((await close({ countedFils: expected + 5000 }).expect(422)).body.code).toBe('NOTE_REQUIRED');
    expect((await close({ countedFils: expected, leftFils: expected + 1 }).expect(422)).body.code).toBe('LEFT_TOO_HIGH');
    const closed = await close({ countedFils: expected - 250, leftFils: 20000, counts: { '20000': 2, '1000': 1, '250': 1 } }).expect(201);
    expect(closed.body).toMatchObject({ status: 'closed', openingFloatFils: opening, cashSalesFils: 25000, cashRefundsFils: 3500,
      expectedFils: expected, countedFils: expected - 250, differenceFils: -250, leftFils: 20000 });
    const entry = await admin.query<{ account_code: string; debit_fils: string; credit_fils: string }>(
      `SELECT account_code, debit_fils, credit_fils FROM app.journal_lines WHERE entry_id = $1 ORDER BY account_code`, [closed.body.journalEntryId]);
    expect(entry.rows.map((l) => [l.account_code, Number(l.debit_fils), Number(l.credit_fils)])).toEqual([['1000', 0, 250], ['6900', 250, 0]]);
    // the ledger's cash for the day agrees with the drawer: float aside, sales - refunds - shortage
    const tb = await S().get('/v1/ledger/trial-balance').set(accountant).expect(200);
    expect(tb.body.accounts.find((a: { code: string }) => a.code === '1000').balanceFils).toBe(21500 - 16000 /* reversed cash receipt */ - 250);

    expect((await close({ countedFils: expected }).expect(409)).body.code).toBe('DRAWER_ALREADY_CLOSED');
    const late = await pay(waiting, [{ method: 'cash', amountFils: 16000 }]).expect(409);
    expect(late.body.code).toBe('DRAWER_CLOSED');
    await S().post(`/v1/receipts/${receipts[1]}/refunds`).set(owner).set(key()).send({ amountFils: 1000, method: 'knet', reference: 'K700009', reason: 'Late refund' }).expect(409);
    const after = await S().get(`/v1/cash-drawer?branchId=${branchId}`).set(manager).expect(200);
    expect(after.body).toMatchObject({ status: 'closed', closedBy: expect.any(String), differenceFils: -250 });
    const audit = await admin.query(`SELECT count(*)::int AS n FROM app.audit_logs WHERE tenant_id = $1 AND action = 'cash.drawer_close'`, [A.id]);
    expect(audit.rows[0].n).toBe(1);
  }, 120_000);

  /* -------------------------------------------------------------------------------------- performance */

  it('dashboards p95 < 800 ms over one year of data', async () => {
    // a year of history for both branches (the shape the checkout writes: one row per branch and day)
    await admin.query(
      `INSERT INTO app.daily_sales (tenant_id, branch_id, day, receipts, gross_fils, tax_fils, cash_fils, knet_fils, card_fils, refunds, refunds_fils, cash_refunds_fils)
       SELECT $1, b, $2::date - g, 40, 640000, 0, 300000, 240000, 100000, 1, 3500, 3500
         FROM generate_series(1, 365) g, unnest($3::uuid[]) b ON CONFLICT DO NOTHING`, [A.id, today, [branchId, otherBranch]]);
    await admin.query(
      `INSERT INTO app.daily_service_sales (tenant_id, branch_id, day, service_id, qty, revenue_fils)
       SELECT $1, b, $2::date - g, s, 20, 320000 FROM generate_series(1, 365) g, unnest($3::uuid[]) b, unnest($4::uuid[]) s ON CONFLICT DO NOTHING`,
      [A.id, today, [branchId, otherBranch], [oil, wash]]);
    const yearAgo = new Date(`${today}T00:00:00Z`); yearAgo.setUTCDate(yearAgo.getUTCDate() - 365);
    const from = yearAgo.toISOString().slice(0, 10);
    const calls: Array<[string, Record<string, string>]> = [
      ['/v1/dashboard/owner?range=today', owner], ['/v1/dashboard/owner?range=month', owner], ['/v1/dashboard/owner?range=week', manager],
      [`/v1/dashboard/finance?from=${from}&to=${today}`, accountant], [`/v1/reports/performance?from=${from}&to=${today}`, owner],
    ];
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      for (const [url, who] of calls) {
        const t0 = performance.now();
        await S().get(url).set(who).expect(200);
        times.push(performance.now() - t0);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1];
    // eslint-disable-next-line no-console
    console.log(`dashboard p50 ${times[Math.floor(times.length / 2)].toFixed(0)} ms, p95 ${p95.toFixed(0)} ms over ${times.length} calls`);
    const year = await S().get(`/v1/dashboard/finance?from=${from}&to=${today}`).set(accountant).expect(200);
    expect(year.body.byMonth.length).toBeGreaterThanOrEqual(12);
    expect(year.body.grossFils).toBe(48000 + 2 * 365 * 640000);
    expect(p95).toBeLessThan(800);
  }, 180_000);
});
