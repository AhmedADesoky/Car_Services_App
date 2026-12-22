import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, App_Config } from '../Config/App_Config';
import { Api_Error } from '../Errors/Problem_Json_Filter';

/**
 * Subscription payments go through a payment gateway's HOSTED page: the owner types the card / chooses KNET on the
 * gateway's page, so card numbers and CVV never touch our apps, servers or database (PCI DSS SAQ A). We keep only the
 * gateway's charge id, the method and the last 4 digits it reports.
 *
 * A payment is trusted ONLY after we fetch the charge back from the gateway with our secret key (never from what the
 * browser or a webhook body claims): amount, currency and our own reference must match.
 */
export interface Charge_Request {
  token: string;            // our reference (tenant + payment id), sent back to us in the return URL and metadata
  amountFils: number;
  description: string;
  invoiceNumber: string;
  customer: { name: string; email: string | null; phone: string | null };
  returnUrl: string;
  webhookUrl: string;
}
export interface Charge_State {
  status: 'captured' | 'failed' | 'pending';
  amountFils: number;
  currency: string;
  token: string | null;     // our reference as the gateway stored it
  method: string | null;    // KNET, VISA, MASTERCARD ...
  cardBrand: string | null;
  last4: string | null;
}
export interface Payment_Gateway {
  readonly name: 'test' | 'tap';
  createCharge(req: Charge_Request): Promise<{ providerRef: string; url: string }>;
  fetchCharge(providerRef: string): Promise<Charge_State>;
}

/* ------------------------------------------------------------------------------------------ test */

/** Practice checkout (development, demos, tests): a page on this API with "Pay" / "Fail" buttons. Never in production. */
export class Test_Gateway implements Payment_Gateway {
  readonly name = 'test' as const;
  private readonly charges = new Map<string, Charge_State>();
  constructor(private readonly apiUrl: string) {}

  async createCharge(req: Charge_Request) {
    const providerRef = `test_${req.token.split('.')[1]}`;
    this.charges.set(providerRef, { status: 'pending', amountFils: req.amountFils, currency: 'KWD', token: req.token, method: null, cardBrand: null, last4: null });
    return { providerRef, url: `${this.apiUrl}/v1/public/billing/test-pay/${encodeURIComponent(req.token)}` };
  }

  async fetchCharge(providerRef: string): Promise<Charge_State> {
    return this.charges.get(providerRef) ?? { status: 'pending', amountFils: 0, currency: 'KWD', token: null, method: null, cardBrand: null, last4: null };
  }

  /** What the practice page's buttons do. */
  settle(providerRef: string, result: 'captured' | 'failed', method: 'KNET' | 'VISA') {
    const c = this.charges.get(providerRef);
    if (!c || c.status !== 'pending') return false;
    this.charges.set(providerRef, { ...c, status: result, method, cardBrand: method === 'VISA' ? 'VISA' : null, last4: method === 'VISA' ? '4242' : null });
    return true;
  }
}

/* ------------------------------------------------------------------------------------------- tap */

interface Tap_Charge {
  id: string; status: string; amount: number; currency: string;
  metadata?: Record<string, string>; reference?: { order?: string };
  source?: { payment_method?: string }; card?: { brand?: string; last_four?: string };
  transaction?: { url?: string };
}

/**
 * Tap Payments (Kuwait: KNET, Visa, Mastercard, Apple Pay) - Charges API v2, hosted page ("src_all").
 * Written to Tap's published API; it needs a test-mode secret key to be checked end to end.
 */
export class Tap_Gateway implements Payment_Gateway {
  readonly name = 'tap' as const;
  private static readonly API = 'https://api.tap.company/v2';
  constructor(private readonly secretKey: string) {}

  private async call(path: string, init: RequestInit = {}): Promise<Tap_Charge> {
    let res: Response;
    try {
      res = await fetch(`${Tap_Gateway.API}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.secretKey}`, 'content-type': 'application/json', accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Api_Error(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_DOWN', 'The payment page did not answer. Try again in a minute.');
    }
    if (!res.ok) throw new Api_Error(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_ERROR', 'The payment page refused the request. Try again or contact support.');
    return (await res.json()) as Tap_Charge;
  }

  async createCharge(req: Charge_Request) {
    const phone = req.customer.phone?.replace(/\D/g, '').replace(/^965/, '') ?? '';
    const charge = await this.call('/charges', {
      method: 'POST',
      body: JSON.stringify({
        amount: Number((req.amountFils / 1000).toFixed(3)), currency: 'KWD', threeDSecure: true, save_card: false, customer_initiated: true,
        description: req.description, statement_descriptor: 'Warshtek',
        reference: { transaction: req.invoiceNumber, order: req.token.split('.')[1] },
        metadata: { token: req.token, invoice: req.invoiceNumber },
        receipt: { email: false, sms: false },
        customer: {
          first_name: req.customer.name.slice(0, 50),
          ...(req.customer.email ? { email: req.customer.email } : {}),
          ...(phone ? { phone: { country_code: '965', number: phone } } : {}),
        },
        source: { id: 'src_all' },
        post: { url: req.webhookUrl },
        redirect: { url: req.returnUrl },
      }),
    });
    if (!charge.id || !charge.transaction?.url) throw new Api_Error(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_ERROR', 'The payment page could not be opened');
    return { providerRef: charge.id, url: charge.transaction.url };
  }

  async fetchCharge(providerRef: string): Promise<Charge_State> {
    if (!/^chg_[A-Za-z0-9_]{6,80}$/.test(providerRef)) return { status: 'failed', amountFils: 0, currency: '', token: null, method: null, cardBrand: null, last4: null };
    const c = await this.call(`/charges/${providerRef}`);
    const status = c.status === 'CAPTURED' ? 'captured'
      : ['INITIATED', 'IN_PROGRESS', 'AUTHORIZED'].includes(c.status) ? 'pending' : 'failed';
    const last4 = c.card?.last_four && /^\d{4}$/.test(c.card.last_four) ? c.card.last_four : null;
    return { status, amountFils: Math.round(Number(c.amount) * 1000), currency: c.currency, token: c.metadata?.token ?? null,
      method: c.source?.payment_method ?? null, cardBrand: c.card?.brand ?? null, last4 };
  }
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

export function gatewayFactory(config: App_Config): Payment_Gateway {
  if (config.PAYMENT_PROVIDER === 'tap') {
    if (!config.TAP_SECRET_KEY) throw new Error('PAYMENT_PROVIDER=tap needs TAP_SECRET_KEY');
    return new Tap_Gateway(config.TAP_SECRET_KEY);
  }
  return new Test_Gateway(config.API_PUBLIC_URL.replace(/\/$/, ''));
}

@Injectable()
export class Gateway_Guard {
  constructor(@Inject(APP_CONFIG) private readonly config: App_Config) {}
  /** The practice gateway never takes real money: refuse it on a production server. */
  assertUsable() {
    if (this.config.PAYMENT_PROVIDER === 'test' && this.config.NODE_ENV === 'production') {
      throw new Api_Error(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_NOT_SET_UP', 'Online payment is not set up yet. Contact Warshtek support.');
    }
  }
}
