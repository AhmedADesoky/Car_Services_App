import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Notifier } from '../../Common/Notify/Notifier';
import { Ledger_Service } from '../../Common/Ledger/Ledger_Service';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Outbox } from '../../Common/Outbox/Outbox';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

export type Pay_Method = 'cash' | 'knet' | 'card';
export interface Payment_Input { method: Pay_Method; amountFils: number; tenderedFils?: number; reference?: string }
export interface Checkout_Input { expectedTotalFils: number; payments: Payment_Input[]; sendWhatsapp?: boolean }
export interface Refund_Input { amountFils: number; method: Pay_Method; reason: string; reference?: string }

interface Receipt_Row {
  id: string; branch_id: string; order_id: string; number: string; customer_id: string | null; lines: Receipt_Line[];
  subtotal_fils: string; tax_fils: string; total_fils: string; paid_fils: string; change_fils: string; whatsapp_queued: boolean;
  issued_by: string; issued_at: Date;
}
interface Receipt_Line { name: string; nameAr: string | null; qty: number; unitFils: number; lineFils: number; taxFils: number }

/** "1.500" for 1500 fils */
export const kwd = (fils: number) => (fils / 1000).toFixed(3);

/** Looks like a card number (13-19 digits passing the Luhn check)? Card numbers are never stored (phase 5 gate). */
export function looksLikeCardNumber(text: string): boolean {
  for (const run of text.replace(/[\s-]/g, '').match(/\d{13,19}/g) ?? []) {
    let sum = 0;
    for (let i = 0; i < run.length; i++) {
      let d = Number(run[run.length - 1 - i]);
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

/**
 * Checkout (PAY-01..06). One transaction: lock the order, check the amounts against the SERVER total (the phone's
 * numbers are only a check: a tampered or stale total is refused), take the next receipt number of the branch and
 * year from a locked counter row (gap-free: a failed checkout rolls its number back), write the receipt + payments,
 * close the order and queue the WhatsApp receipt in the outbox (sent only if all of it commits).
 * Corrections are refunds with their own gap-free numbers; nothing is edited or deleted (database grants).
 */
@Injectable()
export class Checkout_Service {
  constructor(private readonly audit: Station_Audit, private readonly outbox: Outbox, private readonly crypto: Crypto_Service,
              private readonly storage: Storage_Service, private readonly ledger: Ledger_Service,
              private readonly notifier: Notifier) {}

  async checkout(db: PoolClient, orderId: string, input: Checkout_Input) {
    const ctx = currentTenant();
    const { rows: [o] } = await db.query<{ id: string; status: string; branch_id: string; number: string; total_fils: string; subtotal_fils: string;
      tax_fils: string; customer_id: string | null; prefix: string | null; tz: string }>(
      `SELECT o.id, o.status, o.branch_id, o.number, o.total_fils, o.subtotal_fils, o.tax_fils, o.customer_id, b.receipt_prefix AS prefix, t.time_zone AS tz
         FROM app.orders o JOIN app.branches b ON b.tenant_id = o.tenant_id AND b.id = o.branch_id JOIN app.tenants t ON t.id = o.tenant_id
        WHERE o.id = $1 FOR UPDATE OF o`, [orderId]);
    if (!o) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Order not found');
    if (o.status === 'closed') {
      const paid = await db.query<{ id: string; number: string }>(`SELECT id, number FROM app.receipts WHERE order_id = $1`, [orderId]);
      throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_ALREADY_PAID', 'This order is already paid', [{ receiptId: paid.rows[0]?.id, number: paid.rows[0]?.number }]);
    }
    if (o.status !== 'ready') throw new Api_Error(HttpStatus.CONFLICT, 'ORDER_STATE', 'Mark the order ready before checkout', [{ status: o.status }]);
    const total = Number(o.total_fils);
    if (input.expectedTotalFils !== total) {
      throw new Api_Error(HttpStatus.CONFLICT, 'TOTAL_CHANGED', 'The order total changed. Check the bill again.', [{ totalFils: total }]);
    }
    const payments = this.checkPayments(input.payments, total);
    const change = payments.reduce((s, p) => s + (p.tenderedFils !== undefined ? p.tenderedFils - p.amountFils : 0), 0);

    // everything that only READS happens before the receipt number is taken: the counter row stays locked until commit,
    // so checkouts of one branch queue behind each other only for the few writes below (gap-free numbers need that)
    const { rows: [meta] } = await db.query<{ y: number; d: string; station: string; branch: string; customer: string | null; cashier: string | null; plate_key: string }>(
      `SELECT extract(year FROM now() AT TIME ZONE t.time_zone)::int AS y, (now() AT TIME ZONE t.time_zone)::date::text AS d, t.display_name AS station, b.name AS branch, c.name AS customer,
              u.display_name AS cashier, v.plate_key
         FROM app.orders o JOIN app.tenants t ON t.id = o.tenant_id JOIN app.branches b ON b.tenant_id = o.tenant_id AND b.id = o.branch_id
         JOIN app.vehicles v ON v.tenant_id = o.tenant_id AND v.id = o.vehicle_id
         LEFT JOIN app.customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
         LEFT JOIN app.users u ON u.tenant_id = o.tenant_id AND u.id = $2 WHERE o.id = $1`, [orderId, ctx.userId]);
    const { rows: items } = await db.query<{ service_id: string; name_en: string; name_ar: string | null; qty: number; unit_price_fils: string; line_total_fils: string; tax_fils: string }>(
      `SELECT service_id, name_en, name_ar, qty, unit_price_fils, line_total_fils, tax_fils FROM app.order_items
        WHERE order_id = $1 AND status NOT IN ('removed','skipped') ORDER BY created_at, id`, [orderId]);
    const lines: Receipt_Line[] = items.map((i) => ({ name: i.name_en, nameAr: i.name_ar, qty: i.qty, unitFils: Number(i.unit_price_fils),
      lineFils: Number(i.line_total_fils), taxFils: Number(i.tax_fils) }));
    if (lines.reduce((s, l) => s + l.lineFils + l.taxFils, 0) !== total) {
      throw new Api_Error(HttpStatus.CONFLICT, 'TOTAL_CHANGED', 'The order lines changed. Reload the bill.', [{ totalFils: total }]);
    }
    const whatsapp = input.sendWhatsapp !== false && ctx.features.includes('whatsapp_receipts') ? await this.whatsappTarget(db, ctx.tenantId, o.customer_id) : null;

    const seq = await this.nextNumber(db, ctx.tenantId, o.branch_id, 'receipt', meta.y);
    const number = `${o.prefix ?? 'A'}-${meta.y}-${String(seq).padStart(6, '0')}`;
    // receipt + payments + closed order + timeline in ONE statement (one round trip while the number is held)
    const { rows: [r] } = await db.query<{ id: string; issued_at: Date }>(
      `WITH rc AS (
         INSERT INTO app.receipts (tenant_id, branch_id, order_id, number, year, seq, customer_id, lines, subtotal_fils, tax_fils, total_fils, paid_fils,
                                   change_fils, whatsapp_queued, issued_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14) RETURNING id, issued_at),
       pay AS (
         INSERT INTO app.payments (tenant_id, receipt_id, method, amount_fils, tendered_fils, reference, received_by)
         SELECT $1, rc.id, p.method, p.amount, p.tendered, p.reference, $14
           FROM rc, unnest($15::text[], $16::bigint[], $17::bigint[], $18::text[]) WITH ORDINALITY AS p(method, amount, tendered, reference, n)),
       ord AS (UPDATE app.orders SET status = 'closed', closed_at = now(), version = version + 1, updated_at = now() WHERE id = $3),
       ev AS (INSERT INTO app.order_events (tenant_id, order_id, kind, user_id, details) VALUES ($1,$3,'closed',$14,$19))
       SELECT id, issued_at FROM rc`,
      [ctx.tenantId, o.branch_id, orderId, number, meta.y, seq, o.customer_id, JSON.stringify(lines), Number(o.subtotal_fils), Number(o.tax_fils),
        total, change, !!whatsapp, ctx.userId,
        payments.map((p) => p.method), payments.map((p) => p.amountFils),
        payments.map((p) => (p.method === 'cash' ? p.tenderedFils ?? p.amountFils : null)), payments.map((p) => p.reference ?? null),
        JSON.stringify({ receipt: number, totalFils: total })]);
    const dto = {
      id: r.id, number, issuedAt: r.issued_at, orderId, orderNumber: o.number, plateKey: meta.plate_key, station: meta.station, branch: meta.branch,
      customer: meta.customer, cashier: meta.cashier, currency: 'KWD', lines, subtotalFils: Number(o.subtotal_fils), taxFils: Number(o.tax_fils),
      totalFils: total, changeFils: change,
      payments: payments.map((p) => ({ method: p.method, amountFils: p.amountFils, tenderedFils: p.method === 'cash' ? p.tenderedFils ?? p.amountFils : null,
        reference: p.reference ?? null, at: r.issued_at })),
      refunds: [] as unknown[], refundedFils: 0, refundableFils: total, whatsappQueued: !!whatsapp,
      permissions: { refund: ctx.permissions.includes('finance.correct') },
    };
    // accounting + daily aggregates in the same transaction (phase 7): the receipt never exists without its journal entry
    const sum = (m: Pay_Method) => payments.filter((p) => p.method === m).reduce((t, p) => t + p.amountFils, 0);
    await this.ledger.postReceipt(db, { tenantId: ctx.tenantId, branchId: o.branch_id, date: meta.d, receiptId: r.id, number, userId: ctx.userId,
      totalFils: total, taxFils: Number(o.tax_fils), cashFils: sum('cash'), knetFils: sum('knet'), cardFils: sum('card'),
      services: items.map((i) => ({ serviceId: i.service_id, qty: i.qty, revenueFils: Number(i.line_total_fils) })) });
    // PDF + WhatsApp happen after commit (outbox): a slow render never blocks or undoes the payment
    await this.outbox.enqueue(db, ctx.tenantId, 'receipt.render', { receiptId: r.id }, `render:${r.id}`);
    await this.audit.record(db, ctx.tenantId, { action: 'receipt.issue', targetType: 'receipt', targetId: r.id,
      details: { number, order: o.number, totalFils: total, methods: payments.map((p) => p.method) } });
    return dto;
  }

  async refund(db: PoolClient, receiptId: string, input: Refund_Input) {
    const ctx = currentTenant();
    const receipt = await this.row(db, receiptId);
    await db.query(`SELECT 1 FROM app.orders WHERE id = $1 FOR UPDATE`, [receipt.order_id]);   // one refund at a time per receipt
    const { rows: [done] } = await db.query<{ s: string }>(`SELECT coalesce(sum(amount_fils), 0) AS s FROM app.refunds WHERE receipt_id = $1`, [receiptId]);
    const refundable = Number(receipt.total_fils) - Number(done.s);
    if (input.amountFils > refundable) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'REFUND_TOO_LARGE', 'More than what is left to refund', [{ refundableFils: refundable }]);
    }
    this.checkReference(input.method, input.reference);
    const { rows: [meta] } = await db.query<{ prefix: string | null; y: number; d: string }>(
      `SELECT b.receipt_prefix AS prefix, extract(year FROM now() AT TIME ZONE t.time_zone)::int AS y, (now() AT TIME ZONE t.time_zone)::date::text AS d
         FROM app.branches b JOIN app.tenants t ON t.id = b.tenant_id WHERE b.id = $1`, [receipt.branch_id]);
    const seq = await this.nextNumber(db, ctx.tenantId, receipt.branch_id, 'refund', meta.y);
    const number = `R-${meta.prefix ?? 'A'}-${meta.y}-${String(seq).padStart(6, '0')}`;
    const { rows: [f] } = await db.query<{ id: string }>(
      `INSERT INTO app.refunds (tenant_id, receipt_id, branch_id, number, year, seq, method, amount_fils, reason, reference, refunded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [ctx.tenantId, receiptId, receipt.branch_id, number, meta.y, seq, input.method, input.amountFils, input.reason, input.reference ?? null, ctx.userId]);
    await this.ledger.postRefund(db, { tenantId: ctx.tenantId, branchId: receipt.branch_id, date: meta.d, refundId: f.id, number, userId: ctx.userId,
      amountFils: input.amountFils, method: input.method, receiptTotalFils: Number(receipt.total_fils), receiptTaxFils: Number(receipt.tax_fils) });
    await this.notifier.notify(db, ctx.tenantId, { kind: 'receipt.refund', permission: 'reports.finance', branchId: receipt.branch_id,
      titleEn: `Refund ${kwd(input.amountFils)} KWD on ${receipt.number}`, titleAr: `مرتجع ${kwd(input.amountFils)} د.ك على ${receipt.number}`,
      data: { receiptId, refundId: f.id }, dedupe: `refund:${f.id}`, exceptUserId: ctx.userId });
    await this.audit.record(db, ctx.tenantId, { action: 'receipt.refund', targetType: 'receipt', targetId: receiptId,
      details: { refund: number, receipt: receipt.number, amountFils: input.amountFils, method: input.method, reason: input.reason } });
    return this.get(db, receiptId);
  }

  async resendWhatsapp(db: PoolClient, receiptId: string) {
    const ctx = currentTenant();
    const receipt = await this.row(db, receiptId);
    const target = await this.whatsappTarget(db, ctx.tenantId, receipt.customer_id);
    if (!target) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'NO_WHATSAPP_CONSENT', 'The customer has no mobile number or did not agree to WhatsApp');
    await this.outbox.enqueue(db, ctx.tenantId, 'receipt.render', { receiptId, resend: `resend:${Date.now()}` });
    return { queued: true };
  }

  async get(db: PoolClient, id: string) {
    let permissions: string[] = [];
    try { permissions = currentTenant().permissions; } catch { /* outbox relay: no signed-in user */ }
    const r = await this.row(db, id);
    const payments = await db.query<{ method: string; amount_fils: string; tendered_fils: string | null; reference: string | null; received_at: Date }>(
      `SELECT method, amount_fils, tendered_fils, reference, received_at FROM app.payments WHERE receipt_id = $1 ORDER BY received_at, id`, [id]);
    const refunds = await db.query<{ number: string; method: string; amount_fils: string; reason: string; created_at: Date; by: string | null }>(
      `SELECT f.number, f.method, f.amount_fils, f.reason, f.created_at, u.display_name AS by FROM app.refunds f
         LEFT JOIN app.users u ON u.tenant_id = f.tenant_id AND u.id = f.refunded_by WHERE f.receipt_id = $1 ORDER BY f.created_at`, [id]);
    const { rows: [ctxRow] } = await db.query<{ order_number: string; plate_key: string; customer: string | null; branch: string; station: string; cashier: string | null }>(
      `SELECT o.number AS order_number, v.plate_key, c.name AS customer, b.name AS branch, t.display_name AS station, u.display_name AS cashier
         FROM app.receipts r JOIN app.orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
         JOIN app.vehicles v ON v.tenant_id = o.tenant_id AND v.id = o.vehicle_id
         JOIN app.branches b ON b.tenant_id = r.tenant_id AND b.id = r.branch_id JOIN app.tenants t ON t.id = r.tenant_id
         LEFT JOIN app.customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
         LEFT JOIN app.users u ON u.tenant_id = r.tenant_id AND u.id = r.issued_by WHERE r.id = $1`, [id]);
    const refunded = refunds.rows.reduce((s, f) => s + Number(f.amount_fils), 0);
    const delivery = await db.query<{ pdf: boolean; msg: string | null }>(
      `SELECT EXISTS (SELECT 1 FROM app.receipt_documents d WHERE d.receipt_id = $1) AS pdf,
              (SELECT o.status FROM app.outbox o WHERE o.topic = 'message.send' AND o.dedupe_key LIKE 'receipt:' || $1::text || ':%'
                ORDER BY o.created_at DESC LIMIT 1) AS msg`, [id]);
    return {
      id: r.id, number: r.number, issuedAt: r.issued_at, orderId: r.order_id, orderNumber: ctxRow.order_number, plateKey: ctxRow.plate_key,
      station: ctxRow.station, branch: ctxRow.branch, customer: ctxRow.customer, cashier: ctxRow.cashier, currency: 'KWD',
      lines: r.lines, subtotalFils: Number(r.subtotal_fils), taxFils: Number(r.tax_fils), totalFils: Number(r.total_fils), changeFils: Number(r.change_fils),
      payments: payments.rows.map((p) => ({ method: p.method, amountFils: Number(p.amount_fils), tenderedFils: p.tendered_fils === null ? null : Number(p.tendered_fils),
        reference: p.reference, at: p.received_at })),
      refunds: refunds.rows.map((f) => ({ number: f.number, method: f.method, amountFils: Number(f.amount_fils), reason: f.reason, at: f.created_at, by: f.by })),
      refundedFils: refunded, refundableFils: Number(r.total_fils) - refunded, whatsappQueued: r.whatsapp_queued,
      pdfReady: delivery.rows[0]?.pdf ?? false,
      // CHK-05 delivery status: sending (being rendered / queued) | sent | failed (support sees the dead outbox row) | none
      whatsappStatus: !r.whatsapp_queued && !delivery.rows[0]?.msg ? 'none'
        : delivery.rows[0]?.msg === 'done' ? 'sent' : delivery.rows[0]?.msg === 'dead' ? 'failed' : 'sending',
      permissions: { refund: permissions.includes('finance.correct') },
    };
  }

  /** CHK-03: signed 5-minute link to the PDF (409 PDF_NOT_READY while it is being rendered). */
  async pdf(db: PoolClient, id: string) {
    await this.row(db, id);
    const { rows } = await db.query<{ storage_path: string; locale: string }>(`SELECT storage_path, locale FROM app.receipt_documents WHERE receipt_id = $1`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.CONFLICT, 'PDF_NOT_READY', 'The PDF is being prepared. Try again in a few seconds.');
    return { url: await this.storage.signDownload(rows[0].storage_path, 300), locale: rows[0].locale, expiresInSeconds: 300 };
  }

  async byOrder(db: PoolClient, orderId: string) {
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM app.receipts WHERE order_id = $1`, [orderId]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'This order has no receipt yet');
    return this.get(db, rows[0].id);
  }

  /** Receipts of a period (accountant / owner): newest first, cursor paging, with the day's totals per method. */
  async list(db: PoolClient, q: { from?: string; to?: string; cursor?: string; limit: number }) {
    const params: unknown[] = [q.from ?? null, q.to ?? null];
    let where = `($1::timestamptz IS NULL OR r.issued_at >= $1) AND ($2::timestamptz IS NULL OR r.issued_at < $2)`;
    const filter = where;
    if (q.cursor) {
      const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|');
      if (!at || !id || Number.isNaN(Date.parse(at))) throw new Api_Error(HttpStatus.BAD_REQUEST, 'CURSOR_INVALID', 'Bad cursor');
      params.push(at, id); where += ` AND (r.issued_at, r.id) < ($3::timestamptz, $4::uuid)`;
    }
    params.push(q.limit + 1);
    const { rows } = await db.query<{ id: string; number: string; issued_at: Date; total_fils: string; customer: string | null; plate_key: string; refunded: string }>(
      `SELECT r.id, r.number, r.issued_at, r.total_fils, c.name AS customer, v.plate_key,
              (SELECT coalesce(sum(amount_fils), 0) FROM app.refunds f WHERE f.receipt_id = r.id) AS refunded
         FROM app.receipts r JOIN app.orders o ON o.tenant_id = r.tenant_id AND o.id = r.order_id
         JOIN app.vehicles v ON v.tenant_id = o.tenant_id AND v.id = o.vehicle_id
         LEFT JOIN app.customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id
        WHERE ${where} ORDER BY r.issued_at DESC, r.id DESC LIMIT $${params.length}`, params);
    const totals = await db.query<{ method: string; s: string }>(
      `SELECT p.method, sum(p.amount_fils) AS s FROM app.payments p JOIN app.receipts r ON r.tenant_id = p.tenant_id AND r.id = p.receipt_id
        WHERE ${filter} GROUP BY p.method`, [q.from ?? null, q.to ?? null]);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({ id: r.id, number: r.number, issuedAt: r.issued_at, totalFils: Number(r.total_fils), refundedFils: Number(r.refunded),
        customer: r.customer, plateKey: r.plate_key })),
      totalsByMethod: Object.fromEntries(totals.rows.map((t) => [t.method, Number(t.s)])),
      nextCursor: rows.length > q.limit && last ? Buffer.from(`${last.issued_at.toISOString()}|${last.id}`).toString('base64url') : null,
    };
  }

  /* ================================================================================== internals */

  private checkPayments(list: Payment_Input[], total: number) {
    if (total === 0 ? list.length !== 0 : list.length === 0) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'AMOUNT_MISMATCH', 'The payments must add up to the total', [{ totalFils: total, paidFils: 0 }]);
    }
    if (list.filter((p) => p.method === 'cash').length > 1) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'ONE_CASH_LINE', 'One cash line per payment');
    for (const p of list) {
      if (p.method === 'cash') {
        if (p.reference) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'VALIDATION_FAILED', 'Cash has no reference');
        if (p.tenderedFils !== undefined && p.tenderedFils < p.amountFils) {
          throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'TENDERED_TOO_LOW', 'Cash received is less than the cash amount');
        }
      } else {
        if (p.tenderedFils !== undefined) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'VALIDATION_FAILED', 'Only cash has a tendered amount');
        this.checkReference(p.method, p.reference);
      }
    }
    const paid = list.reduce((s, p) => s + p.amountFils, 0);
    if (paid !== total) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'AMOUNT_MISMATCH', 'The payments must add up to the total', [{ totalFils: total, paidFils: paid }]);
    return list;
  }

  private checkReference(method: Pay_Method, reference?: string) {
    if (method === 'cash') return;
    if (reference && looksLikeCardNumber(reference)) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'CARD_DATA_REFUSED', 'Never type the card number. Use the approval / reference number of the terminal receipt.');
    }
    if (!reference || !/^[A-Za-z0-9-]{3,40}$/.test(reference)) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'REFERENCE_REQUIRED', 'Type the reference number from the KNET / card terminal receipt');
    }
  }

  /** Locked counter row: the number is taken and written in the same transaction (gap-free per branch + year). */
  private async nextNumber(db: PoolClient, tenantId: string, branchId: string, kind: 'receipt' | 'refund', year: number): Promise<number> {
    const { rows: [c] } = await db.query<{ last_no: number }>(
      `INSERT INTO app.document_counters (tenant_id, branch_id, kind, year, last_no) VALUES ($1,$2,$3,$4,1)
       ON CONFLICT (tenant_id, branch_id, kind, year) DO UPDATE SET last_no = app.document_counters.last_no + 1 RETURNING last_no`,
      [tenantId, branchId, kind, year]);
    return c.last_no;
  }

  async whatsappTarget(db: PoolClient, tenantId: string, customerId: string | null) {
    if (!customerId) return null;
    const { rows } = await db.query<{ id: string; phone_e164: Buffer | null; whatsapp_opt_in: boolean; preferred_locale: string; anonymized_at: Date | null }>(
      `SELECT id, phone_e164, whatsapp_opt_in, preferred_locale, anonymized_at FROM app.customers WHERE id = $1`, [customerId]);
    const c = rows[0];
    if (!c || !c.whatsapp_opt_in || !c.phone_e164 || c.anonymized_at) return null;
    return { phone: await this.crypto.decrypt(db, tenantId, c.phone_e164, `customer.phone:${c.id}`), locale: c.preferred_locale };
  }

  /** WhatsApp text in the customer's language + the signed PDF link when there is one. Used by Receipt_Renderer. */
  async queueWhatsapp(db: PoolClient, tenantId: string,
                              r: { id: string; number: string; station: string; branch: string; plateKey: string; lines: Receipt_Line[]; taxFils: number; totalFils: number },
                      to: { phone: string; locale: string }, dedupe: string, pdfLink: string | null = null) {
    const ar = to.locale === 'ar';
    const lines = r.lines.map((l: Receipt_Line) => `${ar ? l.nameAr ?? l.name : l.name}${l.qty > 1 ? ` x${l.qty}` : ''}  ${kwd(l.lineFils)}`);
    const text = [
      `${r.station} · ${r.branch}`,
      `${ar ? 'إيصال' : 'Receipt'} ${r.number} · ${r.plateKey}`,
      ...lines,
      r.taxFils > 0 ? `${ar ? 'الضريبة' : 'Tax'} ${kwd(r.taxFils)}` : null,
      `${ar ? 'الإجمالي' : 'Total'} ${kwd(r.totalFils)} ${ar ? 'د.ك' : 'KWD'}`,
      pdfLink ? `${ar ? 'الإيصال PDF' : 'Receipt PDF'}: ${pdfLink}` : null,
      ar ? 'شكراً لزيارتكم' : 'Thank you for your visit',
    ].filter(Boolean).join('\n');
    await this.outbox.enqueue(db, tenantId, 'message.send', { channel: 'whatsapp', to: to.phone, template: 'receipt', text, locale: to.locale },
      `receipt:${r.id}:${dedupe}`);
  }

  private async row(db: PoolClient, id: string): Promise<Receipt_Row> {
    const { rows } = await db.query<Receipt_Row>(`SELECT * FROM app.receipts WHERE id = $1`, [id]);
    if (!rows[0]) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Receipt not found');
    return rows[0];
  }
}
