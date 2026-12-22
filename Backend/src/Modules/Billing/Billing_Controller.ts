import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Module, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { z } from 'zod';
import { Public, Requires } from '../../Common/Auth/Access_Decorators';
import { Gateway_Guard, gatewayFactory, PAYMENT_GATEWAY, Payment_Gateway } from '../../Common/Billing/Payment_Gateway';
import { APP_CONFIG, App_Config } from '../../Common/Config/App_Config';
import { Db_Client } from '../../Common/Database/Db_Client';
import { Api_Error } from '../../Common/Errors/Problem_Json_Filter';
import { escHtml, htmlToPdf } from '../../Common/Export/Html_Pdf';
import { parseBody } from '../../Common/Validation/Zod_Body';
import { Billing_Service } from './Billing_Service';

const Checkout_Schema = z.object({
  planCode: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/),
  features: z.array(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/)).max(30).default([]),
}).strict();
const Token = z.string().regex(/^[A-Za-z0-9_-]{20,60}\.[0-9a-f-]{36}$/);

/** The owner's "Choose a plan" screen (Android + iPhone): plans, checkout, invoices. */
@Controller('billing')
export class Billing_Controller {
  constructor(private readonly db: Db_Client, private readonly billing: Billing_Service, @Inject(APP_CONFIG) private readonly config: App_Config) {}

  @Get() @Requires('settings.manage')
  overview() {
    return this.db.inCurrentTenant((db) => this.billing.overview(db));
  }

  /**
   * POST /v1/billing/checkout {planCode, features} -> {paymentUrl} (open in the browser) or {switched:true} for the Free plan.
   * Not @Idempotent on purpose: the invoice must be committed before the gateway is called (no lock held during a network call);
   * a double tap is handled by the per-station lock + voiding the older unpaid invoice.
   */
  @Post('checkout') @Requires('settings.manage') @HttpCode(200) @Throttle({ default: { ttl: 60_000, limit: 10 } })
  checkout(@Body() body: unknown) {
    return this.billing.checkout(parseBody(Checkout_Schema, body));
  }

  @Get('invoices') @Requires('settings.manage')
  invoices() {
    return this.db.inCurrentTenant(async (db) => ({ items: await this.billing.invoices(db) }));
  }

  @Get('invoices/:id') @Requires('settings.manage')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.inCurrentTenant((db) => this.billing.invoice(db, id));
  }

  @Post('invoices/:id/pay') @Requires('settings.manage') @HttpCode(200) @Throttle({ default: { ttl: 60_000, limit: 10 } })
  pay(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.payInvoice(id);
  }

  /** The app calls this when the owner comes back from the payment page (the webhook may not have arrived yet). */
  @Post('payments/check') @Requires('settings.manage') @HttpCode(200)
  check(@Body() body: unknown) {
    const { token } = parseBody(z.object({ token: Token }).strict(), body);
    return this.billing.confirm(token);
  }

  @Get('invoices/:id/pdf') @Requires('settings.manage')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query('lang') lang: string | undefined, @Res() res: Response) {
    if (!this.config.CHROME_PATH) throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PDF_UNAVAILABLE', 'PDF printing is not set up on this server');
    const { html, number } = await this.db.inCurrentTenant(async (db) => {
      const inv = await this.billing.invoice(db, id);
      return { html: await this.billing.invoiceHtml(db, id, lang === 'ar'), number: inv.number };
    });
    const pdf = await htmlToPdf(this.config.CHROME_PATH, html);
    res.status(200).set({ 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length), 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${number}.pdf"`, 'X-Content-Type-Options': 'nosniff' }).end(pdf);
  }
}

/**
 * No sign-in: where the payment page sends the owner back, the gateway's webhook, and the practice checkout page.
 * None of them trusts what it receives: each one only triggers a fetch of the charge from the gateway.
 */
@Controller('public/billing')
@Public()
export class Billing_Public_Controller {
  constructor(private readonly billing: Billing_Service, @Inject(PAYMENT_GATEWAY) private readonly gateway: Payment_Gateway) {}

  @Get('return/:token') @Throttle({ default: { ttl: 60_000, limit: 30 } })
  async back(@Param('token') token: string, @Res() res: Response) {
    const r = Token.safeParse(token).success ? await this.billing.confirm(token) : { status: 'failed' as const, number: null };
    html(res, r.status === 'paid' ? ['Payment received', 'تم استلام الدفعة', `Invoice ${r.number ?? ''} is paid. Go back to the Warshtek app.`, `الفاتورة ${r.number ?? ''} مدفوعة. ارجع إلى تطبيق ورشتك.`, '#0E8A86']
      : r.status === 'pending' ? ['Payment in progress', 'الدفع قيد المعالجة', 'The bank has not confirmed yet. Go back to the app; it updates by itself.', 'لم يؤكد البنك بعد. ارجع إلى التطبيق وسيتحدث تلقائياً.', '#9A6B00']
      : ['Payment not completed', 'لم يكتمل الدفع', 'Nothing was charged. Go back to the app and try again.', 'لم يُخصم أي مبلغ. ارجع إلى التطبيق وحاول مرة أخرى.', '#B42318']);
  }

  /** Gateway webhook: the body only tells us WHICH charge changed; its state is fetched from the gateway. */
  @Post('webhook/:provider') @HttpCode(200) @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async webhook(@Param('provider') provider: string, @Body() body: unknown) {
    if (provider !== this.gateway.name) return { ok: true };
    const id = typeof body === 'object' && body && typeof (body as { id?: unknown }).id === 'string' ? (body as { id: string }).id : null;
    if (!id) return { ok: true };
    const charge = await this.gateway.fetchCharge(id).catch(() => null);
    if (charge?.token && Token.safeParse(charge.token).success) await this.billing.confirm(charge.token).catch(() => undefined);
    return { ok: true };
  }

  /** Practice checkout (PAYMENT_PROVIDER=test only; 404 in production). */
  @Get('test-pay/:token')
  async practice(@Param('token') token: string, @Res() res: Response) {
    const info = Token.safeParse(token).success ? await this.billing.practiceInfo(token) : null;
    if (!info) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found');
    const amount = (info.amountFils / 1000).toFixed(3);
    const t = escHtml(token);
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html><html><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>Practice payment</title><style>${CSS}</style></head><body><main>
      <div class="badge">PRACTICE · تجريبي</div><h1>${amount} KWD</h1><p>${escHtml(info.station)} · ${escHtml(info.number)}</p>
      <p class="muted">No real money moves. This page exists only on test servers.<br>لا تتحرك أموال حقيقية. هذه الصفحة على خوادم الاختبار فقط.</p>
      ${info.status === 'initiated' ? `<form method="post" action="${t}/result"><input type="hidden" name="result" value="captured"><input type="hidden" name="method" value="KNET"><button>Pay with KNET · ادفع بكي نت</button></form>
      <form method="post" action="${t}/result"><input type="hidden" name="result" value="captured"><input type="hidden" name="method" value="VISA"><button>Pay with card · ادفع بالبطاقة</button></form>
      <form method="post" action="${t}/result"><input type="hidden" name="result" value="failed"><input type="hidden" name="method" value="KNET"><button class="ghost">Cancel · إلغاء</button></form>`
      : `<p>Already ${escHtml(info.status)}.</p>`}</main></body></html>`);
  }

  @Post('test-pay/:token/result') @HttpCode(200)
  async practiceResult(@Param('token') token: string, @Body() body: unknown, @Res() res: Response) {
    if (!Token.safeParse(token).success) throw new Api_Error(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Not found');
    const b = parseBody(z.object({ result: z.enum(['captured', 'failed']), method: z.enum(['KNET', 'VISA']) }).strict(), body);
    await this.billing.practiceSettle(token, b.result, b.method);
    res.redirect(303, `../../return/${encodeURIComponent(token)}`);
  }
}

const CSS = `body{margin:0;font-family:'Segoe UI','Noto Kufi Arabic',Arial,sans-serif;background:#0B2545;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center}
  main{max-width:420px;padding:32px;text-align:center}h1{font-size:30px;margin:12px 0}p{line-height:1.6}.muted{opacity:.7;font-size:14px}
  .badge{display:inline-block;background:#F2B544;color:#0B2545;font-weight:700;border-radius:14px;padding:4px 12px}
  button{width:100%;margin:6px 0;padding:14px;border:0;border-radius:14px;background:#0E8A86;color:#fff;font-size:16px;font-weight:600}
  button.ghost{background:transparent;border:1px solid rgba(255,255,255,.4)}`;

function html(res: Response, [en, ar, textEn, textAr, colour]: [string, string, string, string, string]) {
  res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(`<!doctype html><html><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(en)}</title><style>${CSS} h1{color:${colour === '#0E8A86' ? '#5FE0D6' : '#fff'}}</style></head>
    <body><main><div class="badge" style="background:${colour};color:#fff">Warshtek · ورشتك</div><h1>${escHtml(en)}</h1><p>${escHtml(textEn)}</p>
    <h1 dir="rtl">${escHtml(ar)}</h1><p dir="rtl">${escHtml(textAr)}</p></main></body></html>`);
}

@Module({
  controllers: [Billing_Controller, Billing_Public_Controller],
  providers: [Billing_Service, Gateway_Guard, { provide: PAYMENT_GATEWAY, inject: [APP_CONFIG], useFactory: gatewayFactory }],
})
export class Billing_Module {}
