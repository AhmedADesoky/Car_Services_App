import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { execFile } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import * as QRCode from 'qrcode';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Outbox_Relay } from '../../Common/Outbox/Outbox';
import { Crypto_Service } from '../../Common/Security/Crypto_Service';
import { Storage_Service } from '../../Common/Storage/Storage_Service';
import { Checkout_Service, kwd } from './Checkout_Service';

const run = promisify(execFile);
const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const WHATSAPP_LINK_SECONDS = 7 * 24 * 3600;     // the customer's link to the PDF works for a week

type Receipt_View = Awaited<ReturnType<Checkout_Service['get']>>;

/**
 * Receipt PDF (CHK-03) + WhatsApp delivery (CHK-04/05). Runs from the outbox AFTER the receipt committed, so a slow
 * or failed render never blocks or undoes a payment, and a retry renders the same receipt again (numbers never change).
 *   1. read the receipt (station context from the outbox row)   2. print HTML -> PDF with headless Chrome
 *   3. store it privately in tenants/<station>/receipts/<year>/<number>.pdf   4. queue the WhatsApp message with a
 *      signed link (only when the customer agreed). Without Chrome (CHROME_PATH unset) the text receipt is still sent.
 */
@Injectable()
export class Receipt_Renderer implements OnModuleInit {
  private readonly logger = new Logger('Receipt_Renderer');

  constructor(@Inject(APP_CONFIG) private readonly config: App_Config, private readonly db: Db_Client, private readonly relay: Outbox_Relay,
              private readonly checkout: Checkout_Service, private readonly storage: Storage_Service, private readonly crypto: Crypto_Service) {}

  onModuleInit(): void {
    this.relay.register('receipt.render', (p: { receiptId: string; tenantId: string; resend?: string }) => this.handle(p.tenantId, p.receiptId, p.resend));
  }

  async handle(tenantId: string, receiptId: string, resend?: string): Promise<void> {
    // 1. read (short transaction)
    const ready = await this.db.withTenant(tenantId, async (db) => {
      const r = await this.checkout.get(db, receiptId);
      const doc = await db.query<{ storage_path: string }>(`SELECT storage_path FROM app.receipt_documents WHERE receipt_id = $1`, [receiptId]);
      const loc = await db.query<{ preferred_locale: string | null }>(
        `SELECT c.preferred_locale FROM app.receipts r LEFT JOIN app.customers c ON c.tenant_id = r.tenant_id AND c.id = r.customer_id WHERE r.id = $1`, [receiptId]);
      const verify = (await this.crypto.blindIndex(db, tenantId, 'receipt.verify', `${r.number}|${r.totalFils}|${new Date(r.issuedAt).toISOString()}`)).slice(0, 16);
      return { r, path: doc.rows[0]?.storage_path ?? null, locale: loc.rows[0]?.preferred_locale === 'en' ? 'en' : 'ar', verify };
    });
    let path = ready.path;
    // 2 + 3. render outside any transaction (Chrome takes ~1 s), then record it
    if (!path && this.config.CHROME_PATH && this.storage.enabled) {
      const pdf = await this.renderPdf(ready.r, ready.locale as 'ar' | 'en', ready.verify);
      const year = new Date(ready.r.issuedAt).getUTCFullYear();
      path = `tenants/${tenantId}/receipts/${year}/${ready.r.number}.pdf`;
      await this.storage.upload(path, pdf, 'application/pdf');
      await this.db.withTenant(tenantId, (db) => db.query(
        `INSERT INTO app.receipt_documents (receipt_id, tenant_id, locale, storage_path, size_bytes, verify_code) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (receipt_id) DO NOTHING`, [receiptId, tenantId, ready.locale, path, pdf.length, ready.verify]));
    }
    // 4. WhatsApp (consent checked again now: it may have been withdrawn meanwhile)
    if (ready.r.whatsappQueued || resend) {
      await this.db.withTenant(tenantId, async (db) => {
        const target = await this.checkout.whatsappTarget(db, tenantId, (await db.query<{ customer_id: string | null }>(
          `SELECT customer_id FROM app.receipts WHERE id = $1`, [receiptId])).rows[0]?.customer_id ?? null);
        if (!target) return;
        const link = path ? await this.storage.signDownload(path, WHATSAPP_LINK_SECONDS) : null;
        await this.checkout.queueWhatsapp(db, tenantId, ready.r, target, resend ?? 'receipt', link);
      });
    }
  }

  /** Headless Chrome prints the HTML (no network, own throw-away profile). 80 mm wide like a till receipt. */
  async renderPdf(r: Receipt_View, locale: 'ar' | 'en', verify: string): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), 'receipt-'));
    try {
      const html = join(dir, 'receipt.html');
      const out = join(dir, 'receipt.pdf');
      writeFileSync(html, await this.html(r, locale, verify), 'utf8');
      const args = ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--print-to-pdf-no-header', '--disable-extensions',
        '--disable-background-networking', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'profile')}`,
        `--print-to-pdf=${out}`, pathToFileURL(html).href];
      if (process.env.CHROME_NO_SANDBOX === '1') args.unshift('--no-sandbox');      // containers without user namespaces
      await run(this.config.CHROME_PATH!, args, { timeout: 30_000, windowsHide: true });
      const pdf = readFileSync(out);
      if (pdf.subarray(0, 4).toString() !== '%PDF') throw new Error('Chrome did not produce a PDF');
      return pdf;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async html(r: Receipt_View, locale: 'ar' | 'en', verify: string): Promise<string> {
    const ar = locale === 'ar';
    const t = (en: string, arText: string) => (ar ? arText : en);
    const money = (fils: number) => `${kwd(fils)}`;
    const method = (m: string) => (m === 'cash' ? t('Cash', 'نقدي') : m === 'knet' ? t('KNET', 'كي نت') : t('Card', 'بطاقة'));
    const when = new Intl.DateTimeFormat(ar ? 'ar-KW' : 'en-GB', { timeZone: 'Asia/Kuwait', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(r.issuedAt));
    const qr = await QRCode.toString(JSON.stringify({ n: r.number, t: r.totalFils, d: new Date(r.issuedAt).toISOString(), v: verify }),
      { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
    const heightMm = 120 + r.lines.length * 9 + r.payments.length * 7 + (r.taxFils > 0 ? 7 : 0);
    const rows = r.lines.map((l) => `<tr><td>${esc(ar ? l.nameAr ?? l.name : l.name)}${l.qty > 1 ? ` × ${l.qty}` : ''}</td><td class="n">${money(l.lineFils)}</td></tr>`).join('');
    const pays = r.payments.map((p) => `<tr><td>${method(p.method)}${p.reference ? ` · ${esc(p.reference)}` : ''}</td><td class="n">${money(p.amountFils)}</td></tr>`).join('');
    return `<!doctype html><html lang="${locale}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<style>
  @page { size: 80mm ${heightMm}mm; margin: 0 }
  * { box-sizing: border-box }
  body { margin: 0; padding: 5mm 4mm; width: 80mm; font: 10.5pt "Noto Naskh Arabic", "Noto Sans Arabic", Tahoma, "Segoe UI", Arial, sans-serif; color: #0b2545 }
  h1 { font-size: 13pt; margin: 0 0 1mm; text-align: center }
  .sub { text-align: center; color: #555; font-size: 9pt }
  .box { border-top: 1px dashed #999; margin-top: 3mm; padding-top: 2mm }
  table { width: 100%; border-collapse: collapse } td { padding: .6mm 0; vertical-align: top } .n { text-align: ${ar ? 'left' : 'right'}; white-space: nowrap; direction: ltr }
  .total td { font-weight: 700; font-size: 12pt; border-top: 1px solid #0b2545; padding-top: 1.5mm }
  .meta td { font-size: 9pt; color: #333 }
  .qr { width: 26mm; margin: 3mm auto 1mm } .qr svg { width: 26mm; height: 26mm }
  .foot { text-align: center; font-size: 8pt; color: #666 }
</style></head><body>
  <h1>${esc(r.station)}</h1>
  <div class="sub">${esc(r.branch)}</div>
  <div class="box"><table class="meta">
    <tr><td>${t('Receipt', 'إيصال')}</td><td class="n">${esc(r.number)}</td></tr>
    <tr><td>${t('Date', 'التاريخ')}</td><td class="n">${esc(when)}</td></tr>
    <tr><td>${t('Car', 'السيارة')}</td><td class="n">${esc(r.plateKey)}</td></tr>
    <tr><td>${t('Order', 'الطلب')}</td><td class="n">${esc(r.orderNumber)}</td></tr>
    ${r.customer ? `<tr><td>${t('Customer', 'العميل')}</td><td class="n">${esc(r.customer)}</td></tr>` : ''}
  </table></div>
  <div class="box"><table>${rows}
    ${r.taxFils > 0 ? `<tr><td>${t('Tax', 'الضريبة')}</td><td class="n">${money(r.taxFils)}</td></tr>` : ''}
    <tr class="total"><td>${t('Total (KWD)', 'الإجمالي (د.ك)')}</td><td class="n">${money(r.totalFils)}</td></tr>
  </table></div>
  <div class="box"><table class="meta">${pays}
    ${r.changeFils > 0 ? `<tr><td>${t('Change', 'الباقي')}</td><td class="n">${money(r.changeFils)}</td></tr>` : ''}
    ${r.cashier ? `<tr><td>${t('Cashier', 'الكاشير')}</td><td class="n">${esc(r.cashier)}</td></tr>` : ''}
  </table></div>
  <div class="qr">${qr}</div>
  <div class="foot">${t('Verification', 'رمز التحقق')} ${esc(verify)}<br>${t('Thank you for your visit', 'شكراً لزيارتكم')}</div>
</body></html>`;
  }
}
