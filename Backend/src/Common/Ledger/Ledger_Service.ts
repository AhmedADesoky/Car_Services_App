import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';

/** The station chart of accounts (seeded on first posting; Kuwait: tax 0 unless the station enables it). */
export const ACCOUNTS = [
  { code: '1000', en: 'Cash', ar: 'النقدية', kind: 'asset' },
  { code: '1010', en: 'KNET & card clearing', ar: 'تسويات كي نت والبطاقات', kind: 'asset' },
  { code: '2100', en: 'Tax payable', ar: 'ضريبة مستحقة', kind: 'liability' },
  { code: '4000', en: 'Service revenue', ar: 'إيراد الخدمات', kind: 'revenue' },
  { code: '4900', en: 'Refunds', ar: 'المرتجعات', kind: 'contra_revenue' },
  { code: '6900', en: 'Cash over / short', ar: 'عجز وزيادة النقدية', kind: 'expense' },
] as const;
export const ACCOUNT_CODES = ACCOUNTS.map((a) => a.code) as string[];
const ACCOUNTS_JSON = JSON.stringify(ACCOUNTS);

export interface Journal_Line { account: string; debitFils: number; creditFils: number }
export interface Entry_Input {
  tenantId: string; branchId: string | null; date: string; sourceType: 'receipt' | 'refund' | 'drawer' | 'correction';
  sourceId: string; memo: string; userId: string | null; reversesId?: string | null; lines: Journal_Line[];
}

/** Drop empty lines; the database still checks balance at commit (deferred trigger) - this only keeps rows clean. */
function clean(lines: Journal_Line[]) {
  return lines.filter((l) => l.debitFils > 0 || l.creditFils > 0);
}

/**
 * Double-entry posting (ACC-01). Each call is ONE statement: seeds the accounts if needed, writes the entry + lines and
 * updates the daily aggregates, inside the caller's transaction - a receipt and its accounting commit or roll back
 * together, and the checkout pays for one extra round trip only.
 */
@Injectable()
export class Ledger_Service {
  async post(db: PoolClient, e: Entry_Input): Promise<string> {
    const lines = clean(e.lines);
    const { rows: [r] } = await db.query<{ id: string }>(
      `WITH acc AS (
         INSERT INTO app.ledger_accounts (tenant_id, code, name_en, name_ar, kind)
         SELECT $1, a.code, a.en, a.ar, a.kind FROM jsonb_to_recordset($9::jsonb) AS a(code text, en text, ar text, kind text)
         ON CONFLICT DO NOTHING),
       e AS (
         INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo, created_by, reverses_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id),
       l AS (
         INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils)
         SELECT $1, e.id, x.code, x.d, x.c FROM e, unnest($10::text[], $11::bigint[], $12::bigint[]) AS x(code, d, c))
       SELECT id FROM e`,
      [e.tenantId, e.branchId, e.date, e.sourceType, e.sourceId, e.memo.slice(0, 300), e.userId, e.reversesId ?? null, ACCOUNTS_JSON,
        lines.map((l) => l.account), lines.map((l) => l.debitFils), lines.map((l) => l.creditFils)]);
    return r.id;
  }

  /** Receipt: Dr Cash / Dr Card clearing = Cr Revenue + Cr Tax; plus daily_sales and per-service sales of the day. */
  async postReceipt(db: PoolClient, r: {
    tenantId: string; branchId: string; date: string; receiptId: string; number: string; userId: string;
    totalFils: number; taxFils: number; cashFils: number; knetFils: number; cardFils: number;
    services: Array<{ serviceId: string; qty: number; revenueFils: number }>;
  }) {
    const lines = clean([
      { account: '1000', debitFils: r.cashFils, creditFils: 0 },
      { account: '1010', debitFils: r.knetFils + r.cardFils, creditFils: 0 },
      { account: '4000', debitFils: 0, creditFils: r.totalFils - r.taxFils },
      { account: '2100', debitFils: 0, creditFils: r.taxFils },
    ]);
    const byService = new Map<string, { qty: number; rev: number }>();
    for (const s of r.services) {
      const cur = byService.get(s.serviceId) ?? { qty: 0, rev: 0 };
      byService.set(s.serviceId, { qty: cur.qty + s.qty, rev: cur.rev + s.revenueFils });
    }
    const ids = [...byService.keys()];
    await db.query(
      `WITH acc AS (
         INSERT INTO app.ledger_accounts (tenant_id, code, name_en, name_ar, kind)
         SELECT $1, a.code, a.en, a.ar, a.kind FROM jsonb_to_recordset($7::jsonb) AS a(code text, en text, ar text, kind text)
         ON CONFLICT DO NOTHING),
       e AS (
         INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo, created_by)
         VALUES ($1,$2,$3,'receipt',$4,$5,$6) RETURNING id),
       l AS (
         INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils)
         SELECT $1, e.id, x.code, x.d, x.c FROM e, unnest($8::text[], $9::bigint[], $10::bigint[]) AS x(code, d, c)),
       ds AS (
         INSERT INTO app.daily_sales (tenant_id, branch_id, day, receipts, gross_fils, tax_fils, cash_fils, knet_fils, card_fils)
         VALUES ($1,$2,$3,1,$11,$12,$13,$14,$15)
         ON CONFLICT (tenant_id, branch_id, day) DO UPDATE SET receipts = app.daily_sales.receipts + 1,
           gross_fils = app.daily_sales.gross_fils + EXCLUDED.gross_fils, tax_fils = app.daily_sales.tax_fils + EXCLUDED.tax_fils,
           cash_fils = app.daily_sales.cash_fils + EXCLUDED.cash_fils, knet_fils = app.daily_sales.knet_fils + EXCLUDED.knet_fils,
           card_fils = app.daily_sales.card_fils + EXCLUDED.card_fils),
       ss AS (
         INSERT INTO app.daily_service_sales (tenant_id, branch_id, day, service_id, qty, revenue_fils)
         SELECT $1, $2, $3, x.s, x.q, x.r FROM unnest($16::uuid[], $17::int[], $18::bigint[]) AS x(s, q, r)
         ON CONFLICT (tenant_id, branch_id, day, service_id) DO UPDATE SET qty = app.daily_service_sales.qty + EXCLUDED.qty,
           revenue_fils = app.daily_service_sales.revenue_fils + EXCLUDED.revenue_fils)
       SELECT id FROM e`,
      [r.tenantId, r.branchId, r.date, r.receiptId, `Receipt ${r.number}`, r.userId, ACCOUNTS_JSON,
        lines.map((l) => l.account), lines.map((l) => l.debitFils), lines.map((l) => l.creditFils),
        r.totalFils, r.taxFils, r.cashFils, r.knetFils, r.cardFils,
        ids, ids.map((k) => byService.get(k)!.qty), ids.map((k) => byService.get(k)!.rev)]);
  }

  /** Refund: Dr Refunds (+ Dr Tax, the receipt's share) = Cr Cash or Card clearing; daily_sales refund columns. */
  async postRefund(db: PoolClient, f: {
    tenantId: string; branchId: string; date: string; refundId: string; number: string; userId: string;
    amountFils: number; method: 'cash' | 'knet' | 'card'; receiptTotalFils: number; receiptTaxFils: number;
  }) {
    const tax = f.receiptTotalFils === 0 ? 0 : Math.round((f.amountFils * f.receiptTaxFils) / f.receiptTotalFils);
    const lines = clean([
      { account: '4900', debitFils: f.amountFils - tax, creditFils: 0 },
      { account: '2100', debitFils: tax, creditFils: 0 },
      { account: f.method === 'cash' ? '1000' : '1010', debitFils: 0, creditFils: f.amountFils },
    ]);
    await db.query(
      `WITH acc AS (
         INSERT INTO app.ledger_accounts (tenant_id, code, name_en, name_ar, kind)
         SELECT $1, a.code, a.en, a.ar, a.kind FROM jsonb_to_recordset($7::jsonb) AS a(code text, en text, ar text, kind text)
         ON CONFLICT DO NOTHING),
       e AS (
         INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo, created_by)
         VALUES ($1,$2,$3,'refund',$4,$5,$6) RETURNING id),
       l AS (
         INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils)
         SELECT $1, e.id, x.code, x.d, x.c FROM e, unnest($8::text[], $9::bigint[], $10::bigint[]) AS x(code, d, c)),
       ds AS (
         INSERT INTO app.daily_sales (tenant_id, branch_id, day, refunds, refunds_fils, cash_refunds_fils)
         VALUES ($1,$2,$3,1,$11,$12)
         ON CONFLICT (tenant_id, branch_id, day) DO UPDATE SET refunds = app.daily_sales.refunds + 1,
           refunds_fils = app.daily_sales.refunds_fils + EXCLUDED.refunds_fils,
           cash_refunds_fils = app.daily_sales.cash_refunds_fils + EXCLUDED.cash_refunds_fils)
       SELECT id FROM e`,
      [f.tenantId, f.branchId, f.date, f.refundId, `Refund ${f.number}`, f.userId, ACCOUNTS_JSON,
        lines.map((l) => l.account), lines.map((l) => l.debitFils), lines.map((l) => l.creditFils),
        f.amountFils, f.method === 'cash' ? f.amountFils : 0]);
  }
}
