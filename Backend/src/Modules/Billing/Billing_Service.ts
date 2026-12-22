import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Station_Audit } from '../../Common/Audit/Station_Audit';
import { Gateway_Guard, PAYMENT_GATEWAY, Payment_Gateway, Test_Gateway } from '../../Common/Billing/Payment_Gateway';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { escHtml } from '../../Common/Export/Html_Pdf';
import { Outbox } from '../../Common/Outbox/Outbox';
import { paidDaysLeft, paidPhase, trialDaysLeft, trialPhase } from '../../Common/Plans/Trial';
import { currentTenant } from '../../Common/Tenant_Context/Tenant_Store';

export interface Checkout_Input { planCode: string; features: string[] }
interface Line { code: string; nameEn: string; nameAr: string; amountFils: number }
interface Invoice_Row {
  id: string; number: string; kind: string; plan_code: string; features: string[]; lines: Line[]; amount_fils: string; currency: string;
  period_start: Date; period_end: Date; status: string; due_at: Date; created_at: Date; paid_at: Date | null; paid_method: string | null;
}

const fils = (kwd: string | number) => Math.round(Number(kwd) * 1000);
const b64 = (t: string) => Buffer.from(t).toString('base64url');

/** A payment reference for the public return page / webhook: base64url(tenant id) "." payment id (the gateway charge proves the rest). */
export function paymentToken(tenantId: string, paymentId: string) { return `${b64(tenantId)}.${paymentId}`; }
export function readPaymentToken(token: string): { tenantId: string; paymentId: string } | null {
  const m = /^([A-Za-z0-9_-]{20,60})\.([0-9a-f-]{36})$/.exec(token);
  if (!m) return null;
  const tenantId = Buffer.from(m[1], 'base64url').toString();
  return /^[0-9a-f-]{36}$/.test(tenantId) ? { tenantId, paymentId: m[2] } : null;
}

/**
 * Subscriptions paid from the app (owner): choose a plan + features -> invoice (gap-free company number) -> the payment
 * gateway's hosted page -> we fetch the charge back and, when it is captured, the invoice is paid and the station is
 * switched to the plan at once (app.apply_paid_invoice). Renewal invoices are made by the company scheduler 7 days
 * before the paid month ends; the owner pays them from the same screen.
 */
@Injectable()
export class Billing_Service {
  constructor(private readonly db: Db_Client, private readonly audit: Station_Audit, private readonly outbox: Outbox,
              @Inject(PAYMENT_GATEWAY) private readonly gateway: Payment_Gateway, private readonly guard: Gateway_Guard,
              @Inject(APP_CONFIG) private readonly config: App_Config) {}

  /* ------------------------------------------------------------------------------------------ read */

  async overview(db: PoolClient) {
    const ctx = currentTenant();
    const t = await this.tenant(db, ctx.tenantId);
    const { rows: plans } = await db.query<{ code: string; name: string; name_ar: string | null; tagline_en: string | null; tagline_ar: string | null;
      price_monthly: string; limits: Record<string, unknown>; included_features: string[] }>(
      `SELECT code, name, name_ar, tagline_en, tagline_ar, price_monthly, limits, included_features FROM app.plans
        WHERE is_public OR code = $1 OR code = 'free' ORDER BY price_monthly, code`, [t.plan_code]);
    const { rows: features } = await db.query<{ code: string; name_en: string; name_ar: string; description_en: string; description_ar: string; price_monthly: string; needs_limit: string | null }>(
      `SELECT code, name_en, name_ar, description_en, description_ar, price_monthly, needs_limit FROM app.plan_features WHERE is_active ORDER BY sort_order, code`);
    const trial = trialPhase({ status: t.status, trial_ends_at: t.trial_ends_at, trial_grace_days: t.trial_grace_days });
    const paid = { paid_until: t.paid_until, billing_grace_days: t.billing_grace_days };
    return {
      current: {
        planCode: t.plan_code, features: t.features, status: t.status,
        trial: trial === 'none' ? null : { phase: trial, endsAt: t.trial_ends_at,
          daysLeft: trialDaysLeft({ status: t.status, trial_ends_at: t.trial_ends_at, trial_grace_days: t.trial_grace_days }) },
        paid: paidPhase(paid) === 'none' ? null : { phase: paidPhase(paid), paidUntil: t.paid_until, daysLeft: paidDaysLeft(paid) },
      },
      plans: plans.map((p) => ({ code: p.code, name: p.name, nameAr: p.name_ar, taglineEn: p.tagline_en, taglineAr: p.tagline_ar,
        priceMonthlyFils: fils(p.price_monthly), limits: p.limits, includedFeatures: p.included_features ?? [] })),
      features: features.map((f) => ({ code: f.code, nameEn: f.name_en, nameAr: f.name_ar, descriptionEn: f.description_en, descriptionAr: f.description_ar,
        priceMonthlyFils: fils(f.price_monthly), needsLimit: f.needs_limit })),
      openInvoices: (await this.invoices(db)).filter((i) => i.status === 'open'),
      payment: { provider: this.gateway.name, practice: this.gateway.name === 'test', methods: ['KNET', 'VISA', 'MASTERCARD'] },
      currency: 'KWD',
    };
  }

  async invoices(db: PoolClient) {
    const { rows } = await db.query<Invoice_Row>(`SELECT * FROM app.billing_invoices ORDER BY created_at DESC LIMIT 60`);
    return rows.map((r) => this.dto(r));
  }

  async invoice(db: PoolClient, id: string) {
    const { rows: [r] } = await db.query<Invoice_Row>(`SELECT * FROM app.billing_invoices WHERE id = $1`, [id]);
    if (!r) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Invoice not found');
    const { rows: pays } = await db.query<{ id: string; status: string; method: string | null; card_brand: string | null; card_last4: string | null; created_at: Date }>(
      `SELECT id, status, method, card_brand, card_last4, created_at FROM app.billing_payments WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]);
    return { ...this.dto(r), payments: pays.map((p) => ({ id: p.id, status: p.status, method: p.method, cardBrand: p.card_brand, last4: p.card_last4, at: p.created_at })) };
  }

  /* ------------------------------------------------------------------------------------- checkout */

  /** Choose a plan. Free: switched at once. Paid: an invoice + the payment page URL (open it in the browser). */
  async checkout(input: Checkout_Input) {
    const ctx = currentTenant();
    // own connection + commit (never the request-wide transaction): the invoice must exist before the gateway is called
    const prepared = await this.db.withTenant(ctx.tenantId, async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('billing:' || $1))`, [ctx.tenantId]);   // one plan change at a time
      const t = await this.tenant(db, ctx.tenantId);
      if (!['trial', 'active'].includes(t.status)) throw new Api_Error(HttpStatus.CONFLICT, 'STATION_NOT_ACTIVE', 'This station cannot change its plan now. Contact support.');
      if (input.planCode === 'free') {
        await db.query(`UPDATE app.billing_invoices SET status = 'void' WHERE status = 'open'`);
        await db.query(`SELECT app.switch_to_free_plan()`);
        await this.audit.record(db, ctx.tenantId, { action: 'billing.free_plan', targetType: 'station', targetId: null, details: { from: t.plan_code } });
        return null;
      }
      this.guard.assertUsable();
      const { plan, lines, features, amount } = await this.price(db, input);
      const paidPhaseNow = paidPhase({ paid_until: t.paid_until, billing_grace_days: t.billing_grace_days });
      const kind = t.status === 'trial' || t.plan_code === 'free' || paidPhaseNow === 'none' || paidPhaseNow === 'ended' ? 'subscribe' : 'change';
      // a new choice replaces an unpaid one (renewals stay: they are for the plan the station already has)
      await db.query(`UPDATE app.billing_invoices SET status = 'void' WHERE status = 'open' AND kind <> 'renewal'`);
      const { rows: [inv] } = await db.query<{ id: string; number: string }>(
        `INSERT INTO app.billing_invoices (tenant_id, number, kind, plan_code, features, lines, amount_fils, period_start, period_end, due_at, created_by)
         VALUES ($1, app.next_billing_number(), $2, $3, $4, $5, $6, now(), now() + interval '1 month', now() + interval '1 day', $7) RETURNING id, number`,
        [ctx.tenantId, kind, plan.code, features, JSON.stringify(lines), amount, ctx.userId]);
      await this.audit.record(db, ctx.tenantId, { action: 'billing.invoice', targetType: 'invoice', targetId: inv.id,
        details: { number: inv.number, plan: plan.code, features, amountFils: amount, kind } });
      return this.newPayment(db, inv.id, amount, ctx.userId);
    });
    if (!prepared) return { switched: true, planCode: 'free', paymentUrl: null };
    return this.openPaymentPage(prepared);
  }

  /** Pay an open invoice (a renewal, or one whose payment page was closed). */
  async payInvoice(id: string) {
    const ctx = currentTenant();
    this.guard.assertUsable();
    // own connection + commit (never the request-wide transaction): the invoice must exist before the gateway is called
    const prepared = await this.db.withTenant(ctx.tenantId, async (db) => {
      const { rows: [inv] } = await db.query<{ id: string; status: string; amount_fils: string }>(
        `SELECT id, status, amount_fils FROM app.billing_invoices WHERE id = $1 FOR UPDATE`, [id]);
      if (!inv) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Invoice not found');
      if (inv.status !== 'open') throw new Api_Error(HttpStatus.CONFLICT, 'INVOICE_NOT_OPEN', `This invoice is ${inv.status}`);
      return this.newPayment(db, inv.id, Number(inv.amount_fils), ctx.userId);
    });
    return this.openPaymentPage(prepared);
  }

  /**
   * The return page, the webhook and the app's "check payment" all end here. Idempotent: a captured payment is
   * applied once. The charge is fetched from the gateway with our secret key; nothing the browser sends is trusted.
   */
  async confirm(token: string): Promise<{ status: 'paid' | 'failed' | 'pending'; invoiceId: string | null; number: string | null }> {
    const ref = readPaymentToken(token);
    if (!ref) return { status: 'failed', invoiceId: null, number: null };
    return this.db.withTenant(ref.tenantId, async (db) => {
      const { rows: [p] } = await db.query<{ id: string; invoice_id: string; provider_ref: string | null; status: string; amount_fils: string; number: string; inv_status: string }>(
        `SELECT p.id, p.invoice_id, p.provider_ref, p.status, p.amount_fils, i.number, i.status AS inv_status
           FROM app.billing_payments p JOIN app.billing_invoices i ON i.id = p.invoice_id WHERE p.id = $1 FOR UPDATE OF p`, [ref.paymentId]);
      if (!p || !p.provider_ref) return { status: 'failed' as const, invoiceId: null, number: null };
      if (p.status === 'captured') return { status: 'paid' as const, invoiceId: p.invoice_id, number: p.number };
      if (p.status === 'failed') return { status: 'failed' as const, invoiceId: p.invoice_id, number: p.number };
      const c = await this.gateway.fetchCharge(p.provider_ref);
      if (c.status === 'pending') return { status: 'pending' as const, invoiceId: p.invoice_id, number: p.number };
      const genuine = c.token === token && c.amountFils === Number(p.amount_fils) && c.currency === 'KWD';
      if (c.status !== 'captured' || !genuine) {
        await db.query(`UPDATE app.billing_payments SET status = 'failed', method = $2, updated_at = now() WHERE id = $1`, [p.id, c.method]);
        await this.audit.record(db, ref.tenantId, { action: 'billing.payment_failed', targetType: 'invoice', targetId: p.invoice_id,
          details: { number: p.number, reason: genuine ? 'declined' : 'mismatch' }, actorKind: 'system', actorUserId: null, deviceId: null, ip: null });
        return { status: 'failed' as const, invoiceId: p.invoice_id, number: p.number };
      }
      await db.query(`UPDATE app.billing_payments SET status = 'captured', method = $2, card_brand = $3, card_last4 = $4, updated_at = now() WHERE id = $1`,
        [p.id, c.method, c.cardBrand, c.last4]);
      // paid even if a newer choice voided it meanwhile: the owner's money is never ignored
      await db.query(`UPDATE app.billing_invoices SET status = 'paid', paid_at = now(), paid_method = $2 WHERE id = $1 AND status <> 'paid'`, [p.invoice_id, c.method]);
      const { rows: [applied] } = await db.query<{ paid_until: Date }>(`SELECT app.apply_paid_invoice($1) AS paid_until`, [p.invoice_id]);
      await this.audit.record(db, ref.tenantId, { action: 'billing.paid', targetType: 'invoice', targetId: p.invoice_id,
        details: { number: p.number, amountFils: Number(p.amount_fils), method: c.method, paidUntil: applied.paid_until }, actorKind: 'system', actorUserId: null, deviceId: null, ip: null });
      await this.notifyPaid(db, ref.tenantId, p.invoice_id);
      return { status: 'paid' as const, invoiceId: p.invoice_id, number: p.number };
    });
  }

  /** The practice page's buttons (PAYMENT_PROVIDER=test, never production). */
  async practiceSettle(token: string, result: 'captured' | 'failed', method: 'KNET' | 'VISA') {
    if (!(this.gateway instanceof Test_Gateway) || this.config.NODE_ENV === 'production') throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found');
    const ref = readPaymentToken(token);
    if (!ref) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found');
    this.gateway.settle(`test_${ref.paymentId}`, result, method);
    return this.confirm(token);
  }

  async practiceInfo(token: string) {
    if (!(this.gateway instanceof Test_Gateway) || this.config.NODE_ENV === 'production') return null;
    const ref = readPaymentToken(token);
    if (!ref) return null;
    return this.db.withTenant(ref.tenantId, async (db) => {
      const { rows: [r] } = await db.query<{ number: string; amount_fils: string; station: string; status: string }>(
        `SELECT i.number, p.amount_fils, t.display_name AS station, p.status FROM app.billing_payments p JOIN app.billing_invoices i ON i.id = p.invoice_id
           JOIN app.tenants t ON t.id = p.tenant_id WHERE p.id = $1`, [ref.paymentId]);
      return r ? { number: r.number, amountFils: Number(r.amount_fils), station: r.station, status: r.status } : null;
    });
  }

  /* ------------------------------------------------------------------------------------- invoice PDF */

  async invoiceHtml(db: PoolClient, id: string, ar: boolean) {
    const ctx = currentTenant();
    const inv = await this.invoice(db, id);
    const { rows: [t] } = await db.query<{ display_name: string; station_code: string }>(`SELECT display_name, station_code FROM app.tenants WHERE id = $1`, [ctx.tenantId]);
    const tr = (en: string, a: string) => escHtml(ar ? a : en);
    const k = (f: number) => `${(f / 1000).toFixed(3)} ${ar ? 'د.ك' : 'KWD'}`;
    const d = (x: string | Date) => new Date(x).toISOString().slice(0, 10);
    const paid = inv.payments.find((p) => p.status === 'captured');
    return `<!doctype html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 18mm } body { font-family: 'Segoe UI', 'Noto Kufi Arabic', Arial, sans-serif; color: #0B2545; font-size: 12px }
      .top { display: flex; justify-content: space-between; align-items: flex-start } h1 { font-size: 24px; margin: 0; color: #0E8A86 } .muted { color: #5a6b80 }
      table { width: 100%; border-collapse: collapse; margin: 18px 0 } td, th { padding: 8px; border-bottom: 1px solid #e3e8ef; text-align: start }
      th { background: #F3F6FA } .n { text-align: end } tr.s td { font-weight: 700; border-top: 2px solid #0B2545 }
      .stamp { display: inline-block; padding: 4px 12px; border-radius: 12px; font-weight: 700; background: ${inv.status === 'paid' ? '#DDF5F3; color:#0E8A86' : '#FFF4DB; color:#9A6B00'} }
    </style></head><body>
      <div class="top"><div><h1>Warshtek · ورشتك</h1><div class="muted">${tr('Subscription invoice', 'فاتورة اشتراك')}</div></div>
        <div style="text-align:end"><b>${escHtml(inv.number)}</b><br><span class="muted">${tr('Issued', 'تاريخ الإصدار')} ${d(inv.createdAt)}</span><br>
        <span class="stamp">${inv.status === 'paid' ? tr('PAID', 'مدفوعة') : inv.status === 'open' ? tr('DUE', 'مستحقة') : escHtml(inv.status.toUpperCase())}</span></div></div>
      <p><b>${tr('Billed to', 'إلى')}</b><br>${escHtml(t.display_name)} · ${escHtml(t.station_code)}</p>
      <p class="muted">${tr('Period', 'الفترة')}: ${d(inv.periodStart)} → ${d(inv.periodEnd)}</p>
      <table><tr><th>${tr('Item', 'البند')}</th><th class="n">${tr('Amount', 'المبلغ')}</th></tr>
        ${inv.lines.map((l) => `<tr><td>${escHtml(ar ? l.nameAr : l.nameEn)}</td><td class="n">${k(l.amountFils)}</td></tr>`).join('')}
        <tr class="s"><td>${tr('Total', 'الإجمالي')}</td><td class="n">${k(inv.amountFils)}</td></tr></table>
      ${paid ? `<p>${tr('Paid on', 'دُفعت في')} ${d(inv.paidAt!)} · ${escHtml(paid.method ?? '')}${paid.last4 ? ` •••• ${escHtml(paid.last4)}` : ''}</p>` : ''}
      <p class="muted">${tr('No VAT is charged in Kuwait. Thank you for choosing Warshtek.', 'لا تُفرض ضريبة قيمة مضافة في الكويت. شكراً لاختيارك ورشتك.')}</p>
    </body></html>`;
  }

  /* ------------------------------------------------------------------------------------- internals */

  private async price(db: PoolClient, input: Checkout_Input) {
    const { rows: [plan] } = await db.query<{ code: string; name: string; name_ar: string | null; price_monthly: string; limits: Record<string, unknown>; included_features: string[] }>(
      `SELECT code, name, name_ar, price_monthly, limits, included_features FROM app.plans
        WHERE code = $1 AND is_active AND (is_public OR id = (SELECT plan_id FROM app.tenants WHERE id = $2))`, [input.planCode, currentTenant().tenantId]);
    if (!plan) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'PLAN_UNKNOWN', 'Unknown plan');
    const wanted = [...new Set([...(plan.included_features ?? []), ...input.features])];
    const { rows: cat } = await db.query<{ code: string; name_en: string; name_ar: string; price_monthly: string; needs_limit: string | null }>(
      `SELECT code, name_en, name_ar, price_monthly, needs_limit FROM app.plan_features WHERE is_active AND code = ANY($1::text[]) ORDER BY sort_order, code`, [wanted]);
    const unknown = wanted.filter((f) => !cat.some((c) => c.code === f));
    if (unknown.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FEATURE_UNKNOWN', 'Unknown feature', unknown);
    const blocked = cat.filter((c) => c.needs_limit && plan.limits?.[c.needs_limit] !== true).map((c) => c.code);
    if (blocked.length) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'FEATURE_NOT_IN_PLAN', 'These features need a bigger plan', blocked);
    const lines: Line[] = [{ code: `plan:${plan.code}`, nameEn: `${plan.name} plan · 1 month`, nameAr: `باقة ${plan.name_ar ?? plan.name} · شهر واحد`, amountFils: fils(plan.price_monthly) }];
    for (const c of cat) {
      const included = (plan.included_features ?? []).includes(c.code);
      const amount = included ? 0 : fils(c.price_monthly);
      if (amount > 0) lines.push({ code: `feature:${c.code}`, nameEn: c.name_en, nameAr: c.name_ar, amountFils: amount });
    }
    const amount = lines.reduce((s, l) => s + l.amountFils, 0);
    if (amount <= 0) throw new Api_Error(HttpStatus.UNPROCESSABLE_ENTITY, 'NOTHING_TO_PAY', 'This plan has no price. Choose the Free plan instead.');
    return { plan, lines, features: cat.map((c) => c.code), amount };
  }

  private async newPayment(db: PoolClient, invoiceId: string, amount: number, userId: string) {
    const ctx = currentTenant();
    const { rows: [p] } = await db.query<{ id: string }>(
      `INSERT INTO app.billing_payments (tenant_id, invoice_id, provider, amount_fils, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [ctx.tenantId, invoiceId, this.gateway.name, amount, userId]);
    const { rows: [i] } = await db.query<{ number: string; plan_code: string }>(`SELECT number, plan_code FROM app.billing_invoices WHERE id = $1`, [invoiceId]);
    const { rows: [u] } = await db.query<{ display_name: string; email: string | null; station: string }>(
      `SELECT u.display_name, u.email::text AS email, t.display_name AS station FROM app.users u JOIN app.tenants t ON t.id = u.tenant_id WHERE u.id = $1`, [userId]);
    return { tenantId: ctx.tenantId, paymentId: p.id, invoiceId, number: i.number, plan: i.plan_code, amount, name: u.station || u.display_name, email: u.email };
  }

  /** The gateway call happens AFTER the invoice transaction committed (no lock held during a network call). */
  private async openPaymentPage(p: { tenantId: string; paymentId: string; invoiceId: string; number: string; plan: string; amount: number; name: string; email: string | null }) {
    const token = paymentToken(p.tenantId, p.paymentId);
    const api = this.config.API_PUBLIC_URL.replace(/\/$/, '');
    const charge = await this.gateway.createCharge({
      token, amountFils: p.amount, invoiceNumber: p.number, description: `Warshtek ${p.plan} plan - ${p.number}`,
      customer: { name: p.name, email: p.email, phone: null },
      returnUrl: `${api}/v1/public/billing/return/${encodeURIComponent(token)}`, webhookUrl: `${api}/v1/public/billing/webhook/${this.gateway.name}`,
    });
    await this.db.withTenant(p.tenantId, (db) =>
      db.query(`UPDATE app.billing_payments SET provider_ref = $2, updated_at = now() WHERE id = $1`, [p.paymentId, charge.providerRef]));
    return { switched: false, invoiceId: p.invoiceId, number: p.number, amountFils: p.amount, paymentId: p.paymentId, paymentToken: token, paymentUrl: charge.url };
  }

  private async notifyPaid(db: PoolClient, tenantId: string, invoiceId: string) {
    const { rows: [r] } = await db.query<{ email: string | null; number: string; amount_fils: string; period_end: Date; station: string; locale: string }>(
      `SELECT u.email::text AS email, i.number, i.amount_fils, i.period_end, t.display_name AS station, t.default_locale AS locale
         FROM app.billing_invoices i JOIN app.tenants t ON t.id = i.tenant_id
         LEFT JOIN app.billing_payments p ON p.invoice_id = i.id AND p.status = 'captured'
         LEFT JOIN app.users u ON u.id = p.created_by WHERE i.id = $1 LIMIT 1`, [invoiceId]);
    if (!r?.email) return;
    const ar = r.locale === 'ar';
    const amount = (Number(r.amount_fils) / 1000).toFixed(3);
    const until = r.period_end.toISOString().slice(0, 10);
    const text = ar
      ? `شكراً لك. تم استلام دفعة اشتراك ورشتك.\nالفاتورة: ${r.number}\nالمبلغ: ${amount} د.ك\nالاشتراك فعّال حتى ${until}.\nيمكنك تنزيل الفاتورة من التطبيق: الإعدادات ← الباقة.`
      : `Thank you - your Warshtek subscription payment was received.\nInvoice: ${r.number}\nAmount: ${amount} KWD\nYour plan is active until ${until}.\nDownload the invoice in the app: Settings > Plan.`;
    await this.outbox.enqueue(db, tenantId, 'message.send', { channel: 'email', to: r.email, template: 'billing_notice', locale: ar ? 'ar' : 'en',
      subject: ar ? `تم الدفع · ${r.number}` : `Payment received · ${r.number}`, text, html: `<p>${escHtml(text).replace(/\n/g, '<br>')}</p>` }, `billing_paid:${invoiceId}`);
  }

  private async tenant(db: PoolClient, tenantId: string) {
    const { rows: [t] } = await db.query<{ status: string; features: string[]; trial_ends_at: Date | null; trial_grace_days: number; paid_until: Date | null;
      billing_grace_days: number; plan_code: string }>(
      `SELECT t.status::text AS status, t.features, t.trial_ends_at, t.trial_grace_days, t.paid_until, t.billing_grace_days, p.code AS plan_code
         FROM app.tenants t JOIN app.plans p ON p.id = t.plan_id WHERE t.id = $1`, [tenantId]);
    return t;
  }

  private dto(r: Invoice_Row) {
    return { id: r.id, number: r.number, kind: r.kind, planCode: r.plan_code, features: r.features, lines: r.lines, amountFils: Number(r.amount_fils),
      currency: r.currency, periodStart: r.period_start, periodEnd: r.period_end, status: r.status, dueAt: r.due_at, createdAt: r.created_at,
      paidAt: r.paid_at, paidMethod: r.paid_method };
  }
}
