import { Controller, Get, HttpStatus, Inject, Module, Param, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { PoolClient } from 'pg';
import { z } from 'zod';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Any_User } from '../../Common/Auth/Access_Decorators';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { Cell, csv, Sheet, xlsx } from '../../Common/Export/Xlsx_Writer';
import { escHtml, htmlToPdf } from '../../Common/Export/Html_Pdf';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Dashboard_Service } from '../Money/Dashboard_Service';
import { Money_Module } from '../Money/Money_Controller';
import { Money_Service } from '../Money/Money_Service';
import { buildStatements, sheetHtml, statementsHtml, statementsSheet, statementsXbrl } from './Accounting_Statements';
import { Feature } from '../../Common/Plans/Plan_Features';

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Invalid date');
const Export_Query = z.object({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  lang: z.enum(['en', 'ar']).default('en'),
  from: Day.optional(), to: Day.optional(),
  branchId: z.string().uuid().optional(),
  archived: z.enum(['true', 'false']).default('false'),
}).strict();
const Pdf_Query = z.object({ from: Day, to: Day, lang: z.enum(['en', 'ar']).default('en'), branchId: z.string().uuid().optional() }).strict();

const Report_Query = z.object({
  format: z.enum(['pdf', 'xlsx', 'xbrl']).default('pdf'),
  lang: z.enum(['en', 'ar']).default('en'),
  from: Day, to: Day,
  branchId: z.string().uuid().optional(),
}).strict();

/** Accounting reports (owner / accountant) and the formats each one comes in. XBRL is for financial statements only. */
export const REPORTS = {
  'financial-statements': { formats: ['pdf', 'xlsx', 'xbrl'], perm: 'reports.finance' },
  'sales-summary': { formats: ['pdf', 'xlsx'], perm: 'reports.finance' },
  'trial-balance': { formats: ['pdf', 'xlsx'], perm: 'reports.finance' },
  journal: { formats: ['pdf', 'xlsx'], perm: 'reports.finance' },
  payments: { formats: ['pdf', 'xlsx'], perm: 'payments.view' },
  orders: { formats: ['pdf', 'xlsx'], perm: 'orders.view' },
} as const;
type Report = keyof typeof REPORTS;

const MAX_ROWS = 50_000;

/** Which permission (besides data.export) each dataset needs, and whether it is limited to the user's branches. */
const DATASETS = {
  customers: { perm: 'customers.view', dated: false },
  services: { perm: 'data.export', dated: false },
  workers: { perm: 'workers.view', dated: false },
  payments: { perm: 'payments.view', dated: true },
  orders: { perm: 'orders.view', dated: true },
  journal: { perm: 'reports.finance', dated: true },
} as const;
type Dataset = keyof typeof DATASETS;

type Q = z.infer<typeof Export_Query> & { from: string; to: string };

/**
 * Excel export (screen 25) and the accountant's finance PDF. Files are built in memory, sent once and never stored;
 * every export is written to the audit log (who, what, how many rows). Money is KWD with 3 decimals.
 */
@Controller('exports')
export class Exports_Controller {
  constructor(private readonly db: Db_Client, private readonly audit: Station_Audit, private readonly dash: Dashboard_Service,
              private readonly crypto: Crypto_Service, @Inject(APP_CONFIG) private readonly config: App_Config,
              private readonly money: Money_Service) {}

  /**
   * GET /v1/exports/reports/{report}?format=pdf|xlsx|xbrl&from&to&lang&branchId - the accounting reports screen.
   * Same rules as every export: permission check, branch scope, built in memory, never stored, written to the audit log.
   */
  @Get('reports/:report') @Any_User() @Feature('accounting')
  async report(@Param('report') report: string, @Query() query: unknown, @Res() res: Response) {
    if (!(report in REPORTS)) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Unknown report');
    const r = report as Report;
    const q = parseBody(Report_Query, query);
    if (!(REPORTS[r].formats as readonly string[]).includes(q.format)) {
      throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FORMAT_NOT_AVAILABLE', `This report comes as ${REPORTS[r].formats.join(', ')}`);
    }
    need(['data.export', 'reports.finance', REPORTS[r].perm]);
    if (q.from > q.to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_INVALID', '"from" must not be after "to"');
    if (Date.parse(q.to) - Date.parse(q.from) > 400 * 86_400_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_TOO_LONG', 'At most 400 days');
    if (q.format === 'pdf' && !this.config.CHROME_PATH) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PDF_UNAVAILABLE', 'PDF printing is not set up on this server');
    const ar = q.lang === 'ar';
    const ctx = currentTenant();
    const file = `${r}_${q.from}_${q.to}`;
    const out = await this.db.inCurrentTenant(async (db) => {
      const { rows: [st] } = await db.query<{ display_name: string }>(`SELECT display_name FROM app.tenants WHERE id = $1`, [ctx.tenantId]);
      const title = (en: string, a: string) => `${escHtml(st.display_name)} · ${escHtml(ar ? a : en)}`;
      const sub = `${q.from} → ${q.to}`;
      let result: { kind: 'xlsx'; sheet: Sheet } | { kind: 'html'; html: string } | { kind: 'xbrl'; text: string };
      if (r === 'financial-statements') {
        const s = await buildStatements(db, ctx.tenantId, q.from, q.to);
        result = q.format === 'xbrl' ? { kind: 'xbrl', text: statementsXbrl(s) }
          : q.format === 'xlsx' ? { kind: 'xlsx', sheet: statementsSheet(s, ar) } : { kind: 'html', html: statementsHtml(s, ar) };
      } else {
        const names: Record<Exclude<Report, 'financial-statements'>, [string, string]> = {
          'sales-summary': ['Sales summary', 'ملخص المبيعات'], 'trial-balance': ['Trial balance', 'ميزان المراجعة'],
          journal: ['Journal', 'دفتر اليومية'], payments: ['Payments & refunds', 'المدفوعات والمرتجعات'], orders: ['Orders & car times', 'الطلبات وأوقات السيارات'],
        };
        let sheet: Sheet;
        if (r === 'sales-summary') sheet = salesSheet(await this.dash.finance(db, q.from, q.to, q.branchId), ar);
        else if (r === 'trial-balance') sheet = trialBalanceSheet(await this.money.trialBalance(db, q.to), ar);
        else {
          const branches = r === 'journal' ? null : await this.dash.scope(db, q.branchId);
          sheet = await this.build(db, r, { format: 'xlsx', lang: q.lang, from: q.from, to: q.to, branchId: q.branchId, archived: 'false' }, branches);
        }
        if (sheet.rows.length > MAX_ROWS) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'EXPORT_TOO_LARGE', `More than ${MAX_ROWS} rows - choose a shorter period`);
        const [en, a] = names[r as Exclude<Report, 'financial-statements'>];
        result = q.format === 'xlsx' ? { kind: 'xlsx', sheet }
          : { kind: 'html', html: sheetHtml(title(en, a), r === 'trial-balance' ? `${ar ? 'حتى' : 'At'} ${q.to}` : sub, sheet, ar, sheet.headers.length > 7) };
      }
      await this.audit.record(db, ctx.tenantId, { action: 'data.export', targetType: 'report', targetId: null,
        details: { dataset: r, format: q.format, from: q.from, to: q.to } });
      return result;
    });
    if (out.kind === 'xbrl') send(res, Buffer.from(out.text, 'utf8'), 'application/xml; charset=utf-8', `${file}.xbrl`);
    else if (out.kind === 'xlsx') send(res, xlsx(out.sheet), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${file}.xlsx`);
    else send(res, await htmlToPdf(this.config.CHROME_PATH!, out.html), 'application/pdf', `${file}.pdf`);
  }

  /** GET /v1/exports/finance-summary.pdf?from&to&lang - month-end pack for the accountant. */
  @Get('finance-summary.pdf') @Any_User() @Feature('accounting')
  async financePdf(@Query() query: unknown, @Res() res: Response) {
    const q = parseBody(Pdf_Query, query);
    need(['data.export', 'reports.finance']);
    if (!this.config.CHROME_PATH) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PDF_UNAVAILABLE', 'PDF printing is not set up on this server');
    const ctx = currentTenant();
    const { html, name } = await this.db.inCurrentTenant(async (db) => {
      const f = await this.dash.finance(db, q.from, q.to, q.branchId);
      const { rows: [st] } = await db.query<{ display_name: string }>(`SELECT display_name FROM app.tenants WHERE id = $1`, [ctx.tenantId]);
      await this.audit.record(db, ctx.tenantId, { action: 'data.export', targetType: 'report', targetId: null,
        details: { dataset: 'finance_summary', format: 'pdf', from: q.from, to: q.to } });
      return { html: financeHtml(st.display_name, f, q.lang), name: `finance_${q.from}_${q.to}.pdf` };
    });
    const pdf = await htmlToPdf(this.config.CHROME_PATH, html);
    send(res, pdf, 'application/pdf', name);
  }

  /** GET /v1/exports/{dataset}?format=xlsx|csv&lang=en|ar&from&to&branchId&archived */
  @Get(':dataset') @Any_User() @Feature('excel')
  async export(@Param('dataset') dataset: string, @Query() query: unknown, @Res() res: Response) {
    if (!(dataset in DATASETS)) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Unknown export');
    const d = dataset as Dataset;
    const raw = parseBody(Export_Query, query);
    need(['data.export', DATASETS[d].perm]);
    const ctx = currentTenant();
    const sheet = await this.db.inCurrentTenant(async (db) => {
      const { rows: [t] } = await db.query<{ today: string }>(`SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM app.tenants WHERE id = $1`, [ctx.tenantId]);
      const to = raw.to ?? t.today;
      const from = raw.from ?? to.slice(0, 8) + '01';
      if (from > to) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_INVALID', '"from" must not be after "to"');
      if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'RANGE_TOO_LONG', 'At most 400 days');
      const q: Q = { ...raw, from, to };
      const branches = DATASETS[d].dated && d !== 'journal' ? await this.dash.scope(db, q.branchId) : null;
      const s = await this.build(db, d, q, branches);
      if (s.rows.length > MAX_ROWS) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'EXPORT_TOO_LARGE', `More than ${MAX_ROWS} rows - choose a shorter period`);
      await this.audit.record(db, ctx.tenantId, { action: 'data.export', targetType: 'dataset', targetId: null,
        details: { dataset: d, format: q.format, rows: s.rows.length, ...(DATASETS[d].dated ? { from, to } : {}) } });
      return { ...s, file: `${d}${DATASETS[d].dated ? `_${from}_${to}` : ''}` };
    });
    if (raw.format === 'csv') send(res, csv(sheet), 'text/csv; charset=utf-8', `${sheet.file}.csv`);
    else send(res, xlsx(sheet), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${sheet.file}.xlsx`);
  }

  private async build(db: PoolClient, d: Dataset, q: Q, branches: string[] | null): Promise<Sheet> {
    const ar = q.lang === 'ar';
    const h = (pairs: Array<[string, string]>) => pairs.map(([en, a]) => (ar ? a : en));
    const ctx = currentTenant();
    const limit = MAX_ROWS + 1;
    switch (d) {
      case 'customers': {
        const fullPhones = ctx.permissions.includes('settings.manage');   // owners; everyone else gets the last 4 digits
        const { rows } = await db.query<{ id: string; name: string; phone_e164: Buffer | null; preferred_locale: string; whatsapp_opt_in: boolean;
          plates: string | null; visits: number; created_at: Date; anonymized_at: Date | null }>(
          `SELECT c.id, c.name, c.phone_e164, c.preferred_locale, c.whatsapp_opt_in, c.created_at, c.anonymized_at,
                  (SELECT string_agg(v.plate_key, ' · ' ORDER BY v.plate_key) FROM app.vehicle_ownerships o JOIN app.vehicles v ON v.id = o.vehicle_id
                    WHERE o.customer_id = c.id AND o.to_at IS NULL) AS plates,
                  (SELECT count(*)::int FROM app.orders x WHERE x.customer_id = c.id AND x.status = 'closed') AS visits
             FROM app.customers c WHERE c.merged_into_id IS NULL AND ($1 OR c.anonymized_at IS NULL) ORDER BY c.name LIMIT $2`,
          [q.archived === 'true', limit]);
        const out: Cell[][] = [];
        for (const c of rows) {
          let phone: string | null = null;
          if (c.phone_e164) {
            const p = await this.crypto.decrypt(db, ctx.tenantId, c.phone_e164, `customer.phone:${c.id}`);
            phone = fullPhones ? p : `••••${p.slice(-4)}`;
          }
          out.push([c.name, phone, c.plates, c.visits, c.whatsapp_opt_in ? (ar ? 'نعم' : 'Yes') : (ar ? 'لا' : 'No'), c.preferred_locale, day(c.created_at)]);
        }
        return { name: ar ? 'العملاء' : 'Customers', rtl: ar, rows: out,
          headers: h([['Name', 'الاسم'], ['Mobile', 'الهاتف'], ['Plates', 'اللوحات'], ['Visits', 'الزيارات'], ['WhatsApp', 'واتساب'], ['Language', 'اللغة'], ['Since', 'منذ']]) };
      }
      case 'services': {
        const { rows } = await db.query<{ code: string; name_en: string; name_ar: string | null; duration_min: number; price: string | null; retired: boolean }>(
          `SELECT s.code, s.name_en, s.name_ar, s.duration_min, s.retired_at IS NOT NULL AS retired,
                  (SELECT p.price_fils FROM app.service_prices p WHERE p.service_id = s.id AND p.branch_id IS NULL AND p.effective_from <= now()
                      AND (p.effective_to IS NULL OR p.effective_to > now()) ORDER BY p.effective_from DESC LIMIT 1) AS price
             FROM app.services s WHERE ($1 OR s.retired_at IS NULL) AND s.system_kind IS NULL ORDER BY s.name_en LIMIT $2`, [q.archived === 'true', limit]);
        return { name: ar ? 'قائمة الأسعار' : 'Price list', rtl: ar,
          headers: h([['Code', 'الرمز'], ['Name (EN)', 'الاسم (EN)'], ['Name (AR)', 'الاسم (AR)'], ['Price (KWD)', 'السعر (د.ك)'], ['Minutes', 'الدقائق'], ['Retired', 'موقوفة']]),
          rows: rows.map((s) => [s.code, s.name_en, s.name_ar, s.price === null ? null : { fils: Number(s.price) }, s.duration_min, s.retired ? (ar ? 'نعم' : 'Yes') : '']) };
      }
      case 'workers': {
        const { rows } = await db.query<{ employee_code: string; full_name_en: string; full_name_ar: string | null; username: string; job_title: string | null;
          roles: string | null; branches: string | null; status: string; last_login_at: Date | null }>(
          `SELECT wp.employee_code, wp.full_name_en, wp.full_name_ar, u.username::text, wp.job_title, u.status::text,  u.last_login_at,
                  (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM app.user_roles ur JOIN app.roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roles,
                  (SELECT string_agg(b.name, ', ' ORDER BY b.name) FROM app.worker_branches wb JOIN app.branches b ON b.id = wb.branch_id WHERE wb.user_id = u.id) AS branches
             FROM app.worker_profiles wp JOIN app.users u ON u.tenant_id = wp.tenant_id AND u.id = wp.user_id
            WHERE ($1 OR u.status <> 'deactivated') ORDER BY wp.full_name_en LIMIT $2`, [q.archived === 'true', limit]);
        return { name: ar ? 'العمال' : 'Workers', rtl: ar,
          headers: h([['Code', 'الرمز'], ['Name', 'الاسم'], ['Name (AR)', 'الاسم (AR)'], ['Username', 'اسم المستخدم'], ['Job', 'الوظيفة'], ['Roles', 'الأدوار'],
            ['Branches', 'الفروع'], ['Status', 'الحالة'], ['Last sign-in', 'آخر دخول']]),
          rows: rows.map((w) => [w.employee_code, w.full_name_en, w.full_name_ar, w.username, w.job_title, w.roles, w.branches, w.status,
            w.last_login_at ? w.last_login_at.toISOString().slice(0, 16).replace('T', ' ') : null]) };
      }
      case 'payments': {
        const { rows } = await db.query<{ at: Date; kind: string; receipt: string; refund: string | null; method: string; amount: string; branch: string;
          plate: string; by: string | null; reason: string | null; reference: string | null }>(
          `WITH z AS (SELECT time_zone AS tz FROM app.tenants WHERE id = $5),
                span AS (SELECT ($1::date)::timestamp AT TIME ZONE z.tz AS f, ($2::date + 1)::timestamp AT TIME ZONE z.tz AS t FROM z),
                m AS (
             SELECT p.received_at AS at, 'payment' AS kind, r.number AS receipt, NULL::text AS refund, p.method, p.amount_fils AS amount, r.branch_id,
                    r.order_id, p.received_by AS by_id, NULL::text AS reason, p.reference
               FROM span, app.payments p JOIN app.receipts r ON r.id = p.receipt_id
              WHERE p.received_at >= span.f AND p.received_at < span.t AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3))
             UNION ALL
             SELECT f.created_at, 'refund', r.number, f.number, f.method, -f.amount_fils, f.branch_id, r.order_id, f.refunded_by, f.reason, f.reference
               FROM span, app.refunds f JOIN app.receipts r ON r.id = f.receipt_id
              WHERE f.created_at >= span.f AND f.created_at < span.t AND ($3::uuid[] IS NULL OR f.branch_id = ANY($3)))
           SELECT m.at, m.kind, m.receipt, m.refund, m.method, m.amount, b.name AS branch, v.plate_key AS plate, u.display_name AS by, m.reason, m.reference
             FROM m JOIN app.branches b ON b.id = m.branch_id JOIN app.orders o ON o.id = m.order_id JOIN app.vehicles v ON v.id = o.vehicle_id
             LEFT JOIN app.users u ON u.id = m.by_id ORDER BY m.at LIMIT $4`, [q.from, q.to, branches, limit, ctx.tenantId]);
        return { name: ar ? 'المدفوعات' : 'Payments', rtl: ar,
          headers: h([['Date & time', 'التاريخ والوقت'], ['Type', 'النوع'], ['Receipt', 'الفاتورة'], ['Refund no.', 'رقم المرتجع'], ['Method', 'الطريقة'],
            ['Amount (KWD)', 'المبلغ (د.ك)'], ['Branch', 'الفرع'], ['Plate', 'اللوحة'], ['By', 'بواسطة'], ['Reference', 'المرجع'], ['Reason', 'السبب']]),
          rows: rows.map((r) => [stamp(r.at), r.kind, r.receipt, r.refund, r.method, { fils: Number(r.amount) }, r.branch, r.plate, r.by, r.reference, r.reason]) };
      }
      case 'orders': {
        const { rows } = await db.query<{ number: string; branch: string; status: string; opened_at: Date; closed_at: Date | null; plate: string;
          customer: string | null; items: number; total: string; receipt: string | null; car_in_at: Date; started_at: Date | null; ready_at: Date | null;
          car_out_at: Date | null; worked: number; stay_fils: string | null }>(
          `WITH z AS (SELECT time_zone AS tz FROM app.tenants WHERE id = $5)
           SELECT o.number, b.name AS branch, o.status, o.opened_at, o.closed_at, v.plate_key AS plate, c.name AS customer, o.total_fils AS total,
                  o.car_in_at, o.started_at, o.ready_at, o.car_out_at,
                  (SELECT coalesce(sum(i.worked_seconds), 0)::int FROM app.order_items i WHERE i.order_id = o.id AND i.kind = 'service' AND i.status = 'done') AS worked,
                  (SELECT i.line_total_fils + i.tax_fils FROM app.order_items i WHERE i.order_id = o.id AND i.kind = 'stay_time' AND i.status <> 'removed') AS stay_fils,
                  (SELECT count(*)::int FROM app.order_items i WHERE i.order_id = o.id AND i.status <> 'removed' AND i.kind = 'service') AS items,
                  (SELECT r.number FROM app.receipts r WHERE r.order_id = o.id) AS receipt
             FROM z, app.orders o JOIN app.branches b ON b.id = o.branch_id JOIN app.vehicles v ON v.id = o.vehicle_id
             LEFT JOIN app.customers c ON c.id = o.customer_id
            WHERE o.opened_at >= ($1::date)::timestamp AT TIME ZONE z.tz AND o.opened_at < ($2::date + 1)::timestamp AT TIME ZONE z.tz
              AND ($3::uuid[] IS NULL OR o.branch_id = ANY($3)) ORDER BY o.opened_at LIMIT $4`, [q.from, q.to, branches, limit, ctx.tenantId]);
        return { name: ar ? 'الطلبات' : 'Orders', rtl: ar,
          headers: h([['Order', 'الطلب'], ['Branch', 'الفرع'], ['Status', 'الحالة'], ['Plate', 'اللوحة'], ['Customer', 'العميل'],
            ['Car in', 'دخول السيارة'], ['Work started', 'بدء العمل'], ['Work finished', 'انتهاء العمل'], ['Car out', 'خروج السيارة'], ['Paid', 'الدفع'],
            ['Waiting (min)', 'الانتظار (د)'], ['Repair (min)', 'الإصلاح (د)'], ['Worked (min)', 'وقت العمل (د)'], ['At station (min)', 'في المحطة (د)'],
            ['Services', 'الخدمات'], ['Time charge (KWD)', 'رسوم الوقت (د.ك)'], ['Total (KWD)', 'الإجمالي (د.ك)'], ['Receipt', 'الفاتورة']]),
          rows: rows.map((o) => {
            const mins = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000)) : null);
            return [o.number, o.branch, o.status, o.plate, o.customer, stamp(o.car_in_at), o.started_at ? stamp(o.started_at) : null,
              o.ready_at ? stamp(o.ready_at) : null, o.car_out_at ? stamp(o.car_out_at) : null, o.closed_at ? stamp(o.closed_at) : null,
              mins(o.car_in_at, o.started_at), mins(o.started_at, o.ready_at), Math.round(o.worked / 60), mins(o.car_in_at, o.car_out_at ?? o.ready_at ?? o.closed_at),
              o.items, o.stay_fils === null ? null : { fils: Number(o.stay_fils) }, { fils: Number(o.total) }, o.receipt];
          }) };
      }
      case 'journal': {
        const { rows } = await db.query<{ entry_date: string; id: string; source_type: string; memo: string; status: string; account_code: string;
          name_en: string; name_ar: string; debit_fils: string; credit_fils: string; branch: string | null }>(
          `SELECT e.entry_date::text, e.id, e.source_type, e.memo, e.status, l.account_code, a.name_en, a.name_ar, l.debit_fils, l.credit_fils, b.name AS branch
             FROM app.journal_entries e JOIN app.journal_lines l ON l.entry_id = e.id
             JOIN app.ledger_accounts a ON a.tenant_id = l.tenant_id AND a.code = l.account_code
             LEFT JOIN app.branches b ON b.id = e.branch_id
            WHERE e.entry_date BETWEEN $1 AND $2 ORDER BY e.entry_date, e.id, l.debit_fils DESC, l.account_code LIMIT $3`, [q.from, q.to, limit]);
        return { name: ar ? 'دفتر اليومية' : 'Journal', rtl: ar,
          headers: h([['Date', 'التاريخ'], ['Entry', 'القيد'], ['Source', 'المصدر'], ['Memo', 'البيان'], ['Branch', 'الفرع'], ['Account', 'الحساب'],
            ['Account name', 'اسم الحساب'], ['Debit (KWD)', 'مدين (د.ك)'], ['Credit (KWD)', 'دائن (د.ك)'], ['Status', 'الحالة']]),
          rows: rows.map((r) => [r.entry_date, r.id.slice(-12), r.source_type, r.memo, r.branch, r.account_code, ar ? r.name_ar : r.name_en,
            Number(r.debit_fils) ? { fils: Number(r.debit_fils) } : null, Number(r.credit_fils) ? { fils: Number(r.credit_fils) } : null, r.status]) };
      }
    }
  }
}

type Finance = Awaited<ReturnType<Dashboard_Service['finance']>>;
function salesSheet(f: Finance, ar: boolean): Sheet {
  const t = (en: string, a: string) => (ar ? a : en);
  const rows: Cell[][] = [
    [t('Receipts', 'الفواتير'), f.receipts], [t('Gross sales', 'إجمالي المبيعات'), { fils: f.grossFils }], [t('Tax', 'الضريبة'), { fils: f.taxFils }],
    [t('Net sales', 'صافي المبيعات'), { fils: f.netSalesFils }], [t('Refunds', 'المرتجعات'), { fils: f.refundsFils }],
    [t('Net after refunds', 'الصافي بعد المرتجعات'), { fils: f.netAfterRefundsFils }],
    [t('Cash', 'نقدي'), { fils: f.byMethod.cashFils }], [t('KNET', 'كي نت'), { fils: f.byMethod.knetFils }], [t('Card', 'بطاقة'), { fils: f.byMethod.cardFils }],
    [t('Cash refunds', 'مرتجعات نقدية'), { fils: f.byMethod.cashRefundsFils }],
    ...f.byBranch.map((b): Cell[] => [`${t('Branch', 'الفرع')}: ${b.branch}`, { fils: b.revenueFils }]),
    ...f.byMonth.map((m): Cell[] => [`${t('Month', 'الشهر')}: ${m.period}`, { fils: m.revenueFils }]),
    [t('Drawer closes', 'إغلاقات الخزينة'), f.drawer.closes], [t('Drawer short', 'عجز الخزينة'), { fils: Math.abs(f.drawer.shortFils) }],
    [t('Drawer over', 'زيادة الخزينة'), { fils: f.drawer.overFils }],
  ];
  return { name: t('Sales summary', 'ملخص المبيعات'), rtl: ar, headers: [t('Line', 'البند'), t('Value', 'القيمة')], rows };
}

function trialBalanceSheet(tb: Awaited<ReturnType<Money_Service['trialBalance']>>, ar: boolean): Sheet {
  const t = (en: string, a: string) => (ar ? a : en);
  return { name: t('Trial balance', 'ميزان المراجعة'), rtl: ar,
    headers: [t('Account', 'الحساب'), t('Name', 'الاسم'), t('Debit (KWD)', 'مدين (د.ك)'), t('Credit (KWD)', 'دائن (د.ك)'), t('Balance (KWD)', 'الرصيد (د.ك)')],
    rows: [
      ...tb.accounts.map((a): Cell[] => [a.code, ar ? a.nameAr : a.nameEn, { fils: a.debitFils }, { fils: a.creditFils }, { fils: a.balanceFils }]),
      [t('Total', 'الإجمالي'), tb.balanced ? t('balanced', 'متوازن') : t('NOT balanced', 'غير متوازن'), { fils: tb.totalDebitFils }, { fils: tb.totalCreditFils }, null],
    ] };
}

function need(perms: string[]) {
  const ctx = currentTenant();
  if (!perms.every((p) => ctx.permissions.includes(p))) throw new Api_Error(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'You do not have permission for this export');
}

function send(res: Response, body: Buffer, type: string, name: string) {
  res.status(200).set({
    'Content-Type': type, 'Content-Length': String(body.length), 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="${name}"`, 'X-Content-Type-Options': 'nosniff',
  }).end(body);
}

const day = (d: Date) => d.toISOString().slice(0, 10);
/** Kuwait is UTC+3 all year (no daylight saving). */
const stamp = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');

function financeHtml(station: string, f: Awaited<ReturnType<Dashboard_Service['finance']>>, lang: 'en' | 'ar'): string {
  const ar = lang === 'ar';
  const t = (en: string, a: string) => escHtml(ar ? a : en);
  const k = (fils: number) => `${(fils / 1000).toFixed(3)} ${ar ? 'د.ك' : 'KWD'}`;
  const row = (label: string, v: string, strong = false) => `<tr${strong ? ' class="s"' : ''}><td>${label}</td><td class="n">${escHtml(v)}</td></tr>`;
  return `<!doctype html><html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 18mm }
    body { font-family: 'Segoe UI', 'Noto Kufi Arabic', Arial, sans-serif; color: #0B2545; font-size: 12px }
    h1 { font-size: 20px; margin: 0 } .sub { color: #5a6b80; margin: 4px 0 18px }
    table { width: 100%; border-collapse: collapse; margin-bottom: 16px } td, th { padding: 6px 8px; border-bottom: 1px solid #e3e8ef; text-align: start }
    th { background: #F3F6FA; font-weight: 600 } .n { text-align: end; font-variant-numeric: tabular-nums } tr.s td { font-weight: 700; border-top: 2px solid #0B2545 }
    h2 { font-size: 14px; margin: 18px 0 6px; color: #0E8A86 }
  </style></head><body>
  <h1>${escHtml(station)} · ${t('Finance summary', 'الملخص المالي')}</h1>
  <div class="sub">${escHtml(f.from)} → ${escHtml(f.to)}</div>
  <h2>${t('Sales', 'المبيعات')}</h2><table>
    ${row(t('Receipts', 'الفواتير'), String(f.receipts))}
    ${row(t('Gross sales', 'إجمالي المبيعات'), k(f.grossFils))}
    ${row(t('Tax', 'الضريبة'), k(f.taxFils))}
    ${row(t('Refunds', 'المرتجعات'), `${f.refunds} · ${k(f.refundsFils)}`)}
    ${row(t('Net after refunds', 'الصافي بعد المرتجعات'), k(f.netAfterRefundsFils), true)}
  </table>
  <h2>${t('By payment method', 'حسب طريقة الدفع')}</h2><table>
    ${row(t('Cash', 'نقدي'), k(f.byMethod.cashFils))}${row(t('KNET', 'كي نت'), k(f.byMethod.knetFils))}${row(t('Card', 'بطاقة'), k(f.byMethod.cardFils))}
    ${row(t('Cash refunds', 'مرتجعات نقدية'), k(f.byMethod.cashRefundsFils))}
  </table>
  <h2>${t('By branch', 'حسب الفرع')}</h2><table><tr><th>${t('Branch', 'الفرع')}</th><th class="n">${t('Receipts', 'الفواتير')}</th><th class="n">${t('Revenue', 'الإيراد')}</th><th class="n">${t('Refunds', 'المرتجعات')}</th></tr>
    ${f.byBranch.map((b) => `<tr><td>${escHtml(b.branch)}</td><td class="n">${b.receipts}</td><td class="n">${k(b.revenueFils)}</td><td class="n">${k(b.refundsFils)}</td></tr>`).join('')}
  </table>
  <h2>${t('Cash drawer', 'الخزينة')}</h2><table>
    ${row(t('Closes', 'الإغلاقات'), String(f.drawer.closes))}${row(t('Short', 'العجز'), k(Math.abs(f.drawer.shortFils)))}${row(t('Over', 'الزيادة'), k(f.drawer.overFils))}
  </table>
  </body></html>`;
}

@Module({ imports: [Money_Module], controllers: [Exports_Controller] })
export class Exports_Module {}
