import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { ACCOUNT_CODES, Journal_Line, Ledger_Service } from '../../Common/Ledger/Ledger_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

export interface Close_Input { branchId: string; date?: string; countedFils: number; leftFils?: number; openingFloatFils?: number;
  counts?: Record<string, number>; note?: string }
export interface Reverse_Input { reason: string; lines?: Journal_Line[] }

/** Differences above 1.000 KWD need a note (S11). */
export const NOTE_ABOVE_FILS = 1000;

/** Station-local "today" and time zone. */
export async function stationDay(db: PoolClient, tenantId: string): Promise<{ today: string; tz: string }> {
  const { rows: [t] } = await db.query<{ today: string; tz: string }>(
    `SELECT (now() AT TIME ZONE time_zone)::date::text AS today, time_zone AS tz FROM app.tenants WHERE id = $1`, [tenantId]);
  return t;
}

/**
 * Money back office (phase 7): cash drawer close (S11), journal (ACC-01..05), month locks, trial balance and the
 * payments & refunds list (screen 24). Numbers always come from the payments / refunds rows - nothing typed by hand
 * except the counted cash.
 */
@Injectable()
export class Money_Service {
  constructor(private readonly ledger: Ledger_Service, private readonly audit: Station_Audit) {}

  /* ------------------------------------------------------------------------------------------- drawer (S11) */

  async drawer(db: PoolClient, branchId: string, date?: string) {
    const ctx = currentTenant();
    const { today, tz } = await stationDay(db, ctx.tenantId);
    const day = date ?? today;
    if (day > today) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'DATE_IN_FUTURE', 'That day has not started yet');
    await this.branch(db, branchId);
    const closed = await this.closeRow(db, branchId, day);
    if (closed) return { status: 'closed' as const, ...closed, today: day === today };
    return { status: 'open' as const, ...(await this.expected(db, branchId, day, tz)), today: day === today };
  }

  async closeDrawer(db: PoolClient, input: Close_Input) {
    const ctx = currentTenant();
    const { today, tz } = await stationDay(db, ctx.tenantId);
    const day = input.date ?? today;
    if (day > today) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'DATE_IN_FUTURE', 'That day has not started yet');
    await this.branch(db, input.branchId);
    // take the branch's receipt + refund counter rows: an in-flight checkout finishes first (and is counted), a later
    // one waits and is then refused by the database (DRAWER_CLOSED) - nothing lands after the count
    const year = Number(day.slice(0, 4));
    await db.query(
      `INSERT INTO app.document_counters (tenant_id, branch_id, kind, year, last_no) VALUES ($1,$2,'receipt',$3,0), ($1,$2,'refund',$3,0)
       ON CONFLICT (tenant_id, branch_id, kind, year) DO UPDATE SET last_no = app.document_counters.last_no`, [ctx.tenantId, input.branchId, year]);
    if (await this.closeRow(db, input.branchId, day)) throw new Api_Error(HttpStatus.CONFLICT, 'DRAWER_ALREADY_CLOSED', 'This drawer is already closed for that day');
    const e = await this.expected(db, input.branchId, day, tz);
    const opening = e.previousLeftFils ?? input.openingFloatFils ?? 0;
    const expected = opening + e.cashSalesFils - e.cashRefundsFils;
    const difference = input.countedFils - expected;
    const note = input.note?.trim() || null;
    if (Math.abs(difference) > NOTE_ABOVE_FILS && !note) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'NOTE_REQUIRED', 'Write a note for a difference over 1.000 KWD', [{ differenceFils: difference }]);
    }
    const left = input.leftFils ?? 0;
    if (left > input.countedFils) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'LEFT_TOO_HIGH', 'You cannot leave more than you counted');

    const id = randomUUID();
    let entryId: string | null = null;
    if (difference !== 0) {
      const d = Math.abs(difference);
      entryId = await this.ledger.post(db, { tenantId: ctx.tenantId, branchId: input.branchId, date: day, sourceType: 'drawer', sourceId: id,
        memo: `Drawer ${day} ${difference > 0 ? 'over' : 'short'}${note ? `: ${note}` : ''}`, userId: ctx.userId,
        lines: difference > 0
          ? [{ account: '1000', debitFils: d, creditFils: 0 }, { account: '6900', debitFils: 0, creditFils: d }]
          : [{ account: '6900', debitFils: d, creditFils: 0 }, { account: '1000', debitFils: 0, creditFils: d }] });
    }
    await db.query(
      `INSERT INTO app.drawer_closes (id, tenant_id, branch_id, business_date, opening_float_fils, cash_sales_fils, cash_refunds_fils, expected_fils,
          counted_fils, difference_fils, knet_fils, card_fils, left_fils, receipts, counts, note, closed_by, journal_entry_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [id, ctx.tenantId, input.branchId, day, opening, e.cashSalesFils, e.cashRefundsFils, expected, input.countedFils, difference,
        e.knetFils, e.cardFils, left, e.receipts, input.counts ? JSON.stringify(input.counts) : null, note, ctx.userId, entryId]);
    await this.audit.record(db, ctx.tenantId, { action: 'cash.drawer_close', targetType: 'branch', targetId: input.branchId,
      details: { date: day, expectedFils: expected, countedFils: input.countedFils, differenceFils: difference } });
    return { status: 'closed' as const, ...(await this.closeRow(db, input.branchId, day))!, today: day === today };
  }

  /** What should be in the drawer for one branch and business day, from the payments and refunds rows. */
  private async expected(db: PoolClient, branchId: string, day: string, tz: string) {
    const { rows: [m] } = await db.query<{ cash: string; knet: string; card: string; receipts: number; cash_ref: string; ref_n: number; ref_all: string;
      prev_left: string | null; prev_date: string | null }>(
      `WITH span AS (SELECT ($2::date)::timestamp AT TIME ZONE $3 AS f, ($2::date + 1)::timestamp AT TIME ZONE $3 AS t),
            pay AS (SELECT p.method, p.amount_fils, p.receipt_id FROM app.payments p JOIN app.receipts r ON r.tenant_id = p.tenant_id AND r.id = p.receipt_id, span
                     WHERE r.branch_id = $1 AND p.received_at >= span.f AND p.received_at < span.t),
            ref AS (SELECT f.method, f.amount_fils FROM app.refunds f, span WHERE f.branch_id = $1 AND f.created_at >= span.f AND f.created_at < span.t),
            prev AS (SELECT left_fils, business_date FROM app.drawer_closes WHERE branch_id = $1 AND business_date < $2::date ORDER BY business_date DESC LIMIT 1)
       SELECT coalesce((SELECT sum(amount_fils) FROM pay WHERE method = 'cash'), 0) AS cash,
              coalesce((SELECT sum(amount_fils) FROM pay WHERE method = 'knet'), 0) AS knet,
              coalesce((SELECT sum(amount_fils) FROM pay WHERE method = 'card'), 0) AS card,
              (SELECT count(DISTINCT receipt_id)::int FROM pay) AS receipts,
              coalesce((SELECT sum(amount_fils) FROM ref WHERE method = 'cash'), 0) AS cash_ref,
              (SELECT count(*)::int FROM ref) AS ref_n,
              coalesce((SELECT sum(amount_fils) FROM ref), 0) AS ref_all,
              (SELECT left_fils FROM prev) AS prev_left, (SELECT business_date::text FROM prev) AS prev_date`, [branchId, day, tz]);
    const opening = m.prev_left === null ? null : Number(m.prev_left);
    const cash = Number(m.cash);
    const cashRef = Number(m.cash_ref);
    return {
      branchId, date: day, previousCloseDate: m.prev_date, previousLeftFils: opening,
      openingFloatFils: opening ?? 0, cashSalesFils: cash, cashRefundsFils: cashRef, expectedFils: (opening ?? 0) + cash - cashRef,
      knetFils: Number(m.knet), cardFils: Number(m.card), receipts: m.receipts, refunds: m.ref_n, refundsFils: Number(m.ref_all),
      noteAboveFils: NOTE_ABOVE_FILS,
    };
  }

  private async closeRow(db: PoolClient, branchId: string, day: string) {
    const { rows: [c] } = await db.query<{ id: string; opening_float_fils: string; cash_sales_fils: string; cash_refunds_fils: string; expected_fils: string;
      counted_fils: string; difference_fils: string; knet_fils: string; card_fils: string; left_fils: string; receipts: number; note: string | null;
      closed_at: Date; closed_by: string | null; journal_entry_id: string | null }>(
      `SELECT c.*, u.display_name AS closed_by FROM app.drawer_closes c LEFT JOIN app.users u ON u.tenant_id = c.tenant_id AND u.id = c.closed_by
        WHERE c.branch_id = $1 AND c.business_date = $2`, [branchId, day]);
    if (!c) return null;
    return {
      id: c.id, branchId, date: day, openingFloatFils: Number(c.opening_float_fils), cashSalesFils: Number(c.cash_sales_fils),
      cashRefundsFils: Number(c.cash_refunds_fils), expectedFils: Number(c.expected_fils), countedFils: Number(c.counted_fils),
      differenceFils: Number(c.difference_fils), knetFils: Number(c.knet_fils), cardFils: Number(c.card_fils), leftFils: Number(c.left_fils),
      receipts: c.receipts, note: c.note, closedAt: c.closed_at, closedBy: c.closed_by, journalEntryId: c.journal_entry_id,
    };
  }

  async drawerHistory(db: PoolClient, branchId: string | undefined, limit: number) {
    const { rows } = await db.query<{ branch_id: string; branch: string; business_date: string; expected_fils: string; counted_fils: string; difference_fils: string; closed_at: Date }>(
      `SELECT c.branch_id, b.name AS branch, c.business_date::text, c.expected_fils, c.counted_fils, c.difference_fils, c.closed_at
         FROM app.drawer_closes c JOIN app.branches b ON b.tenant_id = c.tenant_id AND b.id = c.branch_id
        WHERE ($1::uuid IS NULL OR c.branch_id = $1) ORDER BY c.business_date DESC, b.name LIMIT $2`, [branchId ?? null, limit]);
    return { items: rows.map((r) => ({ branchId: r.branch_id, branch: r.branch, date: r.business_date, expectedFils: Number(r.expected_fils),
      countedFils: Number(r.counted_fils), differenceFils: Number(r.difference_fils), closedAt: r.closed_at })) };
  }

  private async branch(db: PoolClient, id: string) {
    const { rows } = await db.query(`SELECT 1 FROM app.branches WHERE id = $1`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Branch not found');
  }

  /* ------------------------------------------------------------------------------------------- journal (ACC) */

  async accounts(db: PoolClient) {
    const { rows } = await db.query<{ code: string; name_en: string; name_ar: string; kind: string }>(
      `SELECT code, name_en, name_ar, kind FROM app.ledger_accounts ORDER BY code`);
    return rows.map((a) => ({ code: a.code, nameEn: a.name_en, nameAr: a.name_ar, kind: a.kind }));
  }

  async journal(db: PoolClient, q: { from?: string; to?: string; source?: string; status?: string; cursor?: string; limit: number }) {
    const params: unknown[] = [q.from ?? null, q.to ?? null, q.source ?? null, q.status ?? null];
    let where = `($1::date IS NULL OR e.entry_date >= $1) AND ($2::date IS NULL OR e.entry_date <= $2) AND ($3::text IS NULL OR e.source_type = $3)
                 AND ($4::text IS NULL OR e.status = $4)`;
    if (q.cursor) {
      const [d, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d ?? '') || !id) throw new Api_Error(HttpStatus.BAD_REQUEST, 'CURSOR_INVALID', 'Bad cursor');
      params.push(d, id);
      where += ` AND (e.entry_date, e.id) < ($5::date, $6::uuid)`;
    }
    params.push(q.limit + 1);
    const { rows } = await db.query<{ id: string; entry_date: string; source_type: string; source_id: string; memo: string; status: string; reverses_id: string | null;
      reversed_by: string | null; branch: string | null; created_at: Date; by: string | null; lines: Array<{ account: string; name_en: string; name_ar: string; d: number; c: number }> }>(
      `SELECT e.id, e.entry_date::text, e.source_type, e.source_id, e.memo, e.status, e.reverses_id, b.name AS branch, e.created_at, u.display_name AS by,
              (SELECT r.id FROM app.journal_entries r WHERE r.tenant_id = e.tenant_id AND r.reverses_id = e.id) AS reversed_by,
              (SELECT json_agg(json_build_object('account', l.account_code, 'name_en', a.name_en, 'name_ar', a.name_ar, 'd', l.debit_fils, 'c', l.credit_fils)
                        ORDER BY l.debit_fils DESC, l.account_code)
                 FROM app.journal_lines l JOIN app.ledger_accounts a ON a.tenant_id = l.tenant_id AND a.code = l.account_code
                WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id) AS lines
         FROM app.journal_entries e LEFT JOIN app.branches b ON b.tenant_id = e.tenant_id AND b.id = e.branch_id
         LEFT JOIN app.users u ON u.tenant_id = e.tenant_id AND u.id = e.created_by
        WHERE ${where} ORDER BY e.entry_date DESC, e.id DESC LIMIT $${params.length}`, params);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((e) => ({
        id: e.id, date: e.entry_date, source: e.source_type, sourceId: e.source_id, memo: e.memo, status: e.status, branch: e.branch,
        reversesId: e.reverses_id, reversedById: e.reversed_by, createdAt: e.created_at, createdBy: e.by,
        lines: (e.lines ?? []).map((l) => ({ account: l.account, nameEn: l.name_en, nameAr: l.name_ar, debitFils: Number(l.d), creditFils: Number(l.c) })),
        totalFils: (e.lines ?? []).reduce((s, l) => s + Number(l.d), 0),
      })),
      nextCursor: rows.length > q.limit && last ? Buffer.from(`${last.entry_date}|${last.id}`).toString('base64url') : null,
    };
  }

  async confirm(db: PoolClient, id: string) {
    const ctx = currentTenant();
    const { rows: [e] } = await db.query<{ status: string }>(`SELECT status FROM app.journal_entries WHERE id = $1 FOR UPDATE`, [id]);
    if (!e) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Journal entry not found');
    if (e.status === 'confirmed') throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_CONFIRMED', 'This entry is already confirmed');
    await db.query(`UPDATE app.journal_entries SET status = 'confirmed', confirmed_by = $2, confirmed_at = now() WHERE id = $1`, [id, ctx.userId]);
    await this.audit.record(db, ctx.tenantId, { action: 'journal.confirm', targetType: 'journal_entry', targetId: id, details: {} });
    return { id, status: 'confirmed' };
  }

  /** ACC correction: a reversing entry (same lines, sides swapped) dated today, plus an optional replacement entry. */
  async reverse(db: PoolClient, id: string, input: Reverse_Input) {
    const ctx = currentTenant();
    const { today } = await stationDay(db, ctx.tenantId);
    const { rows: [e] } = await db.query<{ id: string; branch_id: string | null; memo: string; reversed: boolean }>(
      `SELECT e.id, e.branch_id, e.memo, EXISTS (SELECT 1 FROM app.journal_entries r WHERE r.tenant_id = e.tenant_id AND r.reverses_id = e.id) AS reversed
         FROM app.journal_entries e WHERE e.id = $1 FOR UPDATE`, [id]);
    if (!e) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Journal entry not found');
    if (e.reversed) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_REVERSED', 'This entry was already reversed');
    if (input.lines) this.checkLines(input.lines);
    const { rows: lines } = await db.query<{ account_code: string; debit_fils: string; credit_fils: string }>(
      `SELECT account_code, debit_fils, credit_fils FROM app.journal_lines WHERE entry_id = $1`, [id]);
    const reversal = await this.ledger.post(db, { tenantId: ctx.tenantId, branchId: e.branch_id, date: today, sourceType: 'correction', sourceId: randomUUID(),
      memo: `Reversal of "${e.memo}": ${input.reason}`, userId: ctx.userId, reversesId: id,
      lines: lines.map((l) => ({ account: l.account_code, debitFils: Number(l.credit_fils), creditFils: Number(l.debit_fils) })) });
    let replacement: string | null = null;
    if (input.lines?.length) {
      replacement = await this.ledger.post(db, { tenantId: ctx.tenantId, branchId: e.branch_id, date: today, sourceType: 'correction', sourceId: randomUUID(),
        memo: `Correction of "${e.memo}": ${input.reason}`, userId: ctx.userId, lines: input.lines });
    }
    await this.audit.record(db, ctx.tenantId, { action: 'journal.correct', targetType: 'journal_entry', targetId: id,
      details: { reversal, replacement, reason: input.reason } });
    return { reversedId: id, reversalId: reversal, replacementId: replacement };
  }

  private checkLines(lines: Journal_Line[]) {
    const d = lines.reduce((s, l) => s + l.debitFils, 0);
    const c = lines.reduce((s, l) => s + l.creditFils, 0);
    const bad = lines.some((l) => !ACCOUNT_CODES.includes(l.account) || (l.debitFils > 0) === (l.creditFils > 0));
    if (lines.length < 2 || d !== c || bad) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'JOURNAL_UNBALANCED', 'Each line has one side, accounts must exist, and debits must equal credits',
        [{ debitFils: d, creditFils: c }]);
    }
  }

  async periods(db: PoolClient) {
    const ctx = currentTenant();
    const { today } = await stationDay(db, ctx.tenantId);
    const { rows } = await db.query<{ period: string; locked_at: Date; by: string | null }>(
      `SELECT p.period, p.locked_at, u.display_name AS by FROM app.period_locks p LEFT JOIN app.users u ON u.tenant_id = p.tenant_id AND u.id = p.locked_by
        ORDER BY p.period DESC`);
    return { currentPeriod: today.slice(0, 7), locked: rows.map((r) => ({ period: r.period, lockedAt: r.locked_at, lockedBy: r.by })) };
  }

  /** Lock a FINISHED month: no posting can be dated in it afterwards (PERIOD_LOCKED, checked by the database). */
  async lockPeriod(db: PoolClient, period: string) {
    const ctx = currentTenant();
    const { today } = await stationDay(db, ctx.tenantId);
    if (period >= today.slice(0, 7)) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PERIOD_NOT_FINISHED', 'Only finished months can be locked');
    const { rowCount } = await db.query(`INSERT INTO app.period_locks (tenant_id, period, locked_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
      [ctx.tenantId, period, ctx.userId]);
    if (!rowCount) throw new Api_Error(HttpStatus.CONFLICT, 'ALREADY_LOCKED', 'This month is already locked');
    await this.audit.record(db, ctx.tenantId, { action: 'journal.period_lock', targetType: 'period', targetId: null, details: { period } });
    return this.periods(db);
  }

  async trialBalance(db: PoolClient, to?: string) {
    const { rows } = await db.query<{ code: string; name_en: string; name_ar: string; kind: string; d: string; c: string }>(
      `SELECT a.code, a.name_en, a.name_ar, a.kind, coalesce(sum(l.debit_fils), 0) AS d, coalesce(sum(l.credit_fils), 0) AS c
         FROM app.ledger_accounts a
         LEFT JOIN app.journal_lines l ON l.tenant_id = a.tenant_id AND l.account_code = a.code
         LEFT JOIN app.journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
        WHERE l.id IS NULL OR $1::date IS NULL OR e.entry_date <= $1
        GROUP BY a.code, a.name_en, a.name_ar, a.kind ORDER BY a.code`, [to ?? null]);
    const accounts = rows.map((r) => ({ code: r.code, nameEn: r.name_en, nameAr: r.name_ar, kind: r.kind, debitFils: Number(r.d), creditFils: Number(r.c),
      balanceFils: Number(r.d) - Number(r.c) }));
    const debit = accounts.reduce((s, a) => s + a.debitFils, 0);
    const credit = accounts.reduce((s, a) => s + a.creditFils, 0);
    return { to: to ?? null, accounts, totalDebitFils: debit, totalCreditFils: credit, balanced: debit === credit };
  }

  /* ------------------------------------------------------------------------------------------- 24 payments & refunds */

  async movements(db: PoolClient, q: { from?: string; to?: string; kind: 'all' | 'cash' | 'knet' | 'card' | 'refunds'; branchId?: string; cursor?: string; limit: number }) {
    const params: unknown[] = [q.from ?? null, q.to ?? null, q.branchId ?? null, q.kind];
    let page = '';
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!at || !id || Number.isNaN(Date.parse(at))) throw new Api_Error(HttpStatus.BAD_REQUEST, 'CURSOR_INVALID', 'Bad cursor');
      params.push(at, id);
      page = `WHERE (m.at, m.id) < ($5::timestamptz, $6::uuid)`;
    }
    params.push(q.limit + 1);
    const { rows } = await db.query<{ id: string; kind: string; method: string; amount_fils: string; at: Date; receipt_id: string; receipt: string;
      number: string | null; reason: string | null; by: string | null; branch: string; plate_key: string }>(
      `WITH m AS (
         SELECT p.id, 'payment' AS kind, p.method, p.amount_fils, p.received_at AS at, r.id AS receipt_id, r.number AS receipt, NULL::text AS number,
                NULL::text AS reason, p.received_by AS by_id, r.branch_id, r.order_id
           FROM app.payments p JOIN app.receipts r ON r.tenant_id = p.tenant_id AND r.id = p.receipt_id
          WHERE $4 <> 'refunds' AND ($4 = 'all' OR p.method = $4)
            AND ($1::timestamptz IS NULL OR p.received_at >= $1) AND ($2::timestamptz IS NULL OR p.received_at < $2) AND ($3::uuid IS NULL OR r.branch_id = $3)
         UNION ALL
         SELECT f.id, 'refund', f.method, f.amount_fils, f.created_at, r.id, r.number, f.number, f.reason, f.refunded_by, f.branch_id, r.order_id
           FROM app.refunds f JOIN app.receipts r ON r.tenant_id = f.tenant_id AND r.id = f.receipt_id
          WHERE $4 IN ('all','refunds')
            AND ($1::timestamptz IS NULL OR f.created_at >= $1) AND ($2::timestamptz IS NULL OR f.created_at < $2) AND ($3::uuid IS NULL OR f.branch_id = $3))
       SELECT m.id, m.kind, m.method, m.amount_fils, m.at, m.receipt_id, m.receipt, m.number, m.reason, u.display_name AS by, b.name AS branch, v.plate_key
         FROM m JOIN app.branches b ON b.id = m.branch_id
         JOIN app.orders o ON o.id = m.order_id JOIN app.vehicles v ON v.id = o.vehicle_id
         LEFT JOIN app.users u ON u.id = m.by_id
         ${page} ORDER BY m.at DESC, m.id DESC LIMIT $${params.length}`, params);
    const items = rows.slice(0, q.limit);
    const last = items[items.length - 1];
    return {
      items: items.map((r) => ({ id: r.id, kind: r.kind, method: r.method, amountFils: Number(r.amount_fils), at: r.at, receiptId: r.receipt_id,
        receipt: r.receipt, refundNumber: r.number, reason: r.reason, by: r.by, branch: r.branch, plateKey: r.plate_key })),
      nextCursor: rows.length > q.limit && last ? Buffer.from(`${last.at.toISOString()}|${last.id}`).toString('base64url') : null,
    };
  }
}
