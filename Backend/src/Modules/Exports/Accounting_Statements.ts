import { PoolClient } from 'pg';
import { Cell, Sheet } from '../../Common/Export/Xlsx_Writer';
import { escHtml } from '../../Common/Export/Html_Pdf';

/**
 * Financial statements built from the station's journal (double entry, phase 7):
 *   - Statement of profit or loss for a period (from..to)
 *   - Statement of financial position at the end date (to)
 * and their XBRL version (IFRS taxonomy concepts). Amounts are fils (KWD x 1000).
 *
 * Station chart of accounts -> statement lines:
 *   4000 Service revenue (credit) - 4900 Refunds (debit)  = Revenue (net, IFRS 15 presents revenue after refunds)
 *   6900 Cash over / short                                  = Other gains (losses)
 *   1000 Cash                                              = Cash and cash equivalents
 *   1010 KNET & card clearing                              = Other current receivables (money the bank still owes)
 *   2100 Tax payable                                       = Other current liabilities
 *   retained earnings = every profit since the start (the station takes no owner drawings in this ledger)
 */
export interface Statements {
  from: string; to: string; station: string; stationCode: string;
  pnl: { serviceRevenueFils: number; refundsFils: number; revenueFils: number; otherGainsLossesFils: number; profitFils: number };
  position: {
    cashFils: number; receivablesFils: number; currentAssetsFils: number; assetsFils: number;
    taxPayableFils: number; liabilitiesFils: number; retainedEarningsFils: number; equityFils: number; equityAndLiabilitiesFils: number;
    balanced: boolean; differenceFils: number;
  };
  entries: number;
}

export async function buildStatements(db: PoolClient, tenantId: string, from: string, to: string): Promise<Statements> {
  const { rows } = await db.query<{ code: string; pd: string; pc: string; cd: string; cc: string }>(
    `SELECT l.account_code AS code,
            coalesce(sum(l.debit_fils) FILTER (WHERE e.entry_date >= $1), 0) AS pd, coalesce(sum(l.credit_fils) FILTER (WHERE e.entry_date >= $1), 0) AS pc,
            coalesce(sum(l.debit_fils), 0) AS cd, coalesce(sum(l.credit_fils), 0) AS cc
       FROM app.journal_lines l JOIN app.journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      WHERE e.entry_date <= $2 GROUP BY l.account_code`, [from, to]);
  const { rows: [meta] } = await db.query<{ station: string; code: string; entries: number }>(
    `SELECT t.display_name AS station, t.station_code AS code,
            (SELECT count(*)::int FROM app.journal_entries WHERE entry_date BETWEEN $2 AND $3) AS entries
       FROM app.tenants t WHERE t.id = $1`, [tenantId, from, to]);
  const acc = new Map(rows.map((r) => [r.code, { pd: Number(r.pd), pc: Number(r.pc), cd: Number(r.cd), cc: Number(r.cc) }]));
  const a = (code: string) => acc.get(code) ?? { pd: 0, pc: 0, cd: 0, cc: 0 };

  const serviceRevenue = a('4000').pc - a('4000').pd;
  const refunds = a('4900').pd - a('4900').pc;
  const otherGains = a('6900').pc - a('6900').pd;
  const revenue = serviceRevenue - refunds;
  const cash = a('1000').cd - a('1000').cc;
  const receivables = a('1010').cd - a('1010').cc;
  const tax = a('2100').cc - a('2100').cd;
  const retained = (a('4000').cc - a('4000').cd) - (a('4900').cd - a('4900').cc) + (a('6900').cc - a('6900').cd);
  const assets = cash + receivables;
  const equityAndLiabilities = tax + retained;
  return {
    from, to, station: meta.station, stationCode: meta.code, entries: meta.entries,
    pnl: { serviceRevenueFils: serviceRevenue, refundsFils: refunds, revenueFils: revenue, otherGainsLossesFils: otherGains, profitFils: revenue + otherGains },
    position: {
      cashFils: cash, receivablesFils: receivables, currentAssetsFils: assets, assetsFils: assets,
      taxPayableFils: tax, liabilitiesFils: tax, retainedEarningsFils: retained, equityFils: retained, equityAndLiabilitiesFils: equityAndLiabilities,
      balanced: assets === equityAndLiabilities, differenceFils: assets - equityAndLiabilities,
    },
  };
}

const T = (ar: boolean, en: string, a: string) => (ar ? a : en);

/** One workbook sheet: section, line, amount. */
export function statementsSheet(s: Statements, ar: boolean): Sheet {
  const r = (section: string, label: string, fils: number | null): Cell[] => [section, label, fils === null ? null : { fils }];
  const pl = T(ar, 'Profit or loss', 'الأرباح والخسائر');
  const fp = T(ar, 'Financial position', 'المركز المالي');
  return {
    name: T(ar, 'Financial statements', 'القوائم المالية'), rtl: ar,
    headers: [T(ar, 'Statement', 'القائمة'), T(ar, 'Line', 'البند'), T(ar, 'Amount (KWD)', 'المبلغ (د.ك)')],
    rows: [
      r(pl, T(ar, `Period ${s.from} to ${s.to}`, `الفترة ${s.from} إلى ${s.to}`), null),
      r(pl, T(ar, 'Service revenue', 'إيراد الخدمات'), s.pnl.serviceRevenueFils),
      r(pl, T(ar, 'Less: refunds', 'ناقص: المرتجعات'), -s.pnl.refundsFils),
      r(pl, T(ar, 'Revenue', 'الإيرادات'), s.pnl.revenueFils),
      r(pl, T(ar, 'Other gains (losses) - cash over / short', 'أرباح (خسائر) أخرى - عجز وزيادة النقدية'), s.pnl.otherGainsLossesFils),
      r(pl, T(ar, 'Profit for the period', 'ربح الفترة'), s.pnl.profitFils),
      r(fp, T(ar, `At ${s.to}`, `في ${s.to}`), null),
      r(fp, T(ar, 'Cash', 'النقدية'), s.position.cashFils),
      r(fp, T(ar, 'KNET & card money due from the bank', 'مبالغ كي نت والبطاقات المستحقة من البنك'), s.position.receivablesFils),
      r(fp, T(ar, 'Total assets', 'إجمالي الأصول'), s.position.assetsFils),
      r(fp, T(ar, 'Tax payable', 'ضريبة مستحقة'), s.position.taxPayableFils),
      r(fp, T(ar, 'Total liabilities', 'إجمالي الالتزامات'), s.position.liabilitiesFils),
      r(fp, T(ar, 'Retained earnings', 'الأرباح المحتجزة'), s.position.retainedEarningsFils),
      r(fp, T(ar, 'Total equity', 'إجمالي حقوق الملكية'), s.position.equityFils),
      r(fp, T(ar, 'Total equity and liabilities', 'إجمالي حقوق الملكية والالتزامات'), s.position.equityAndLiabilitiesFils),
    ],
  };
}

const kwd = (fils: number) => (fils / 1000).toFixed(3);

export function statementsHtml(s: Statements, ar: boolean): string {
  const t = (en: string, a: string) => escHtml(T(ar, en, a));
  const row = (label: string, fils: number, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="n">${kwd(fils)}</td></tr>`;
  return page(ar, `${escHtml(s.station)} · ${t('Financial statements', 'القوائم المالية')}`, `${escHtml(s.from)} → ${escHtml(s.to)} · KWD`, `
    <h2>${t('Statement of profit or loss', 'قائمة الأرباح أو الخسائر')}</h2>
    <table>
      ${row(t('Service revenue', 'إيراد الخدمات'), s.pnl.serviceRevenueFils)}
      ${row(t('Less: refunds', 'ناقص: المرتجعات'), -s.pnl.refundsFils)}
      ${row(t('Revenue', 'الإيرادات'), s.pnl.revenueFils, 's')}
      ${row(t('Other gains (losses): cash over / short', 'أرباح (خسائر) أخرى: عجز وزيادة النقدية'), s.pnl.otherGainsLossesFils)}
      ${row(t('Profit for the period', 'ربح الفترة'), s.pnl.profitFils, 's')}
    </table>
    <h2>${t('Statement of financial position', 'قائمة المركز المالي')} · ${escHtml(s.to)}</h2>
    <table>
      ${row(t('Cash', 'النقدية'), s.position.cashFils)}
      ${row(t('KNET & card money due from the bank', 'مبالغ كي نت والبطاقات المستحقة من البنك'), s.position.receivablesFils)}
      ${row(t('Total assets', 'إجمالي الأصول'), s.position.assetsFils, 's')}
      ${row(t('Tax payable', 'ضريبة مستحقة'), s.position.taxPayableFils)}
      ${row(t('Total liabilities', 'إجمالي الالتزامات'), s.position.liabilitiesFils, 's')}
      ${row(t('Retained earnings', 'الأرباح المحتجزة'), s.position.retainedEarningsFils)}
      ${row(t('Total equity', 'إجمالي حقوق الملكية'), s.position.equityFils, 's')}
      ${row(t('Total equity and liabilities', 'إجمالي حقوق الملكية والالتزامات'), s.position.equityAndLiabilitiesFils, 's')}
    </table>
    <p class="note">${s.position.balanced ? t('The statement balances (assets = equity + liabilities).', 'القائمة متوازنة (الأصول = حقوق الملكية + الالتزامات).')
      : t(`Warning: out of balance by ${kwd(s.position.differenceFils)} KWD - check the journal.`, `تنبيه: فرق ${kwd(s.position.differenceFils)} د.ك - راجع القيود.`)}
      ${t(`Built from ${s.entries} journal entries. Not audited.`, `مبنية على ${s.entries} قيداً. غير مدققة.`)}</p>`);
}

/** Any table report (journal, payments, orders, trial balance, sales summary) as a printable page. */
export function sheetHtml(title: string, subtitle: string, sheet: Sheet, ar: boolean, landscape = false): string {
  const cell = (c: Cell) => (c === null ? '' : typeof c === 'object' ? `<span class="n">${kwd(c.fils)}</span>` : escHtml(c));
  const isNum = (c: Cell) => c !== null && (typeof c === 'number' || typeof c === 'object');
  return page(ar, title, subtitle, `
    <table class="grid"><thead><tr>${sheet.headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${sheet.rows.map((r) => `<tr>${r.map((c) => `<td${isNum(c) ? ' class="n"' : ''}>${cell(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="note">${escHtml(T(ar, `${sheet.rows.length} rows · amounts in KWD`, `${sheet.rows.length} سطر · المبالغ بالدينار الكويتي`))}</p>`, landscape);
}

function page(ar: boolean, title: string, subtitle: string, body: string, landscape = false): string {
  return `<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
    @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 14mm }
    body { font-family: 'Segoe UI', 'Noto Kufi Arabic', Arial, sans-serif; color: #0B2545; font-size: 11px }
    h1 { font-size: 18px; margin: 0 } .sub { color: #5a6b80; margin: 4px 0 14px } h2 { font-size: 13px; margin: 16px 0 6px; color: #0E8A86 }
    table { width: 100%; border-collapse: collapse; margin-bottom: 10px } td, th { padding: 5px 7px; border-bottom: 1px solid #e3e8ef; text-align: start; vertical-align: top }
    th { background: #F3F6FA; font-weight: 600 } .n { text-align: end; font-variant-numeric: tabular-nums; white-space: nowrap }
    tr.s td { font-weight: 700; border-top: 2px solid #0B2545 } .grid td, .grid th { font-size: 9.5px } .note { color: #5a6b80; font-size: 10px }
    thead { display: table-header-group } tr { page-break-inside: avoid }
  </style></head><body><h1>${title}</h1><div class="sub">${subtitle}</div>${body}</body></html>`;
}

/* ===================================================================================== XBRL */

/** IFRS Accounting Taxonomy used for the concepts (change both together when moving to a newer release). */
export const IFRS_NS = 'https://xbrl.ifrs.org/taxonomy/2024-03-27/ifrs-full';
export const IFRS_ENTRY_POINT = 'https://xbrl.ifrs.org/taxonomy/2024-03-27/full_ifrs_entry_point_2024-03-27.xsd';

const xml = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * XBRL 2.1 instance document with the statements above: one duration context (the period) for profit or loss, one
 * instant context (the end date) for the financial position, unit KWD with 3 decimals. The entity is identified by
 * the station code (a commercial registration number can replace it when a regulator asks for one).
 */
export function statementsXbrl(s: Statements): string {
  const fact = (concept: string, ctx: 'D' | 'I', fils: number) =>
    `  <ifrs-full:${concept} contextRef="${ctx}" unitRef="KWD" decimals="3">${kwd(fils)}</ifrs-full:${concept}>`;
  const entity = `<xbrli:entity><xbrli:identifier scheme="https://warshtek.com/station-code">${xml(s.stationCode)}</xbrli:identifier></xbrli:entity>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${xml(s.station)} - financial statements ${s.from} to ${s.to}, generated by Warshtek. Not audited. -->
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase"
  xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:ifrs-full="${IFRS_NS}">
  <link:schemaRef xlink:type="simple" xlink:href="${IFRS_ENTRY_POINT}"/>
  <xbrli:context id="D">${entity}<xbrli:period><xbrli:startDate>${s.from}</xbrli:startDate><xbrli:endDate>${s.to}</xbrli:endDate></xbrli:period></xbrli:context>
  <xbrli:context id="I">${entity}<xbrli:period><xbrli:instant>${s.to}</xbrli:instant></xbrli:period></xbrli:context>
  <xbrli:unit id="KWD"><xbrli:measure>iso4217:KWD</xbrli:measure></xbrli:unit>
  <ifrs-full:NameOfReportingEntityOrOtherMeansOfIdentification contextRef="D">${xml(s.station)}</ifrs-full:NameOfReportingEntityOrOtherMeansOfIdentification>
  <ifrs-full:DescriptionOfPresentationCurrency contextRef="D">KWD</ifrs-full:DescriptionOfPresentationCurrency>
${fact('Revenue', 'D', s.pnl.revenueFils)}
${fact('OtherGainsLosses', 'D', s.pnl.otherGainsLossesFils)}
${fact('ProfitLoss', 'D', s.pnl.profitFils)}
${fact('CashAndCashEquivalents', 'I', s.position.cashFils)}
${fact('OtherCurrentReceivables', 'I', s.position.receivablesFils)}
${fact('CurrentAssets', 'I', s.position.currentAssetsFils)}
${fact('Assets', 'I', s.position.assetsFils)}
${fact('OtherCurrentLiabilities', 'I', s.position.taxPayableFils)}
${fact('CurrentLiabilities', 'I', s.position.liabilitiesFils)}
${fact('Liabilities', 'I', s.position.liabilitiesFils)}
${fact('RetainedEarnings', 'I', s.position.retainedEarningsFils)}
${fact('Equity', 'I', s.position.equityFils)}
${fact('EquityAndLiabilities', 'I', s.position.equityAndLiabilitiesFils)}
</xbrli:xbrl>
`;
}
