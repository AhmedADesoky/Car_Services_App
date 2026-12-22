import { Logger } from '@nestjs/common';

/**
 * Outgoing messages (SMS / WhatsApp / email). Mostafa's module will add the real providers
 * (WhatsApp Cloud API per station, a Kuwaiti SMS gateway, email).
 * Until then the "console" provider prints the message in the backend log - DEVELOPMENT ONLY.
 */
export interface Outgoing_Message {
  channel: 'sms' | 'whatsapp' | 'email';
  to: string;
  template: 'owner_invitation' | 'account_invitation' | 'password_link' | 'trial_notice' | 'billing_notice' | 'otp' | 'password_reset' | 'receipt';
  locale?: string;
  text: string;
  subject?: string;    // email only
  html?: string;       // email only (text is always sent too, for mail apps that show plain text)
  inlineImages?: Inline_Image[];   // email only: pictures the HTML shows with <img src="cid:...">
  outboxId?: string;   // set by the outbox relay: providers use it as their own duplicate-protection key
}

/** An image attached to the email and shown inside it (cid:), so it displays without loading anything from the web. */
export interface Inline_Image { cid: string; filename: string; type: string; contentBase64: string }

const logger = new Logger('Messaging');

export function maskEmail(email: string): string {
  const [user, domain = ''] = email.split('@');
  return `${user.slice(0, 2)}***@${domain}`;
}

function emailFrom(): string {
  const from = process.env.EMAIL_FROM ?? '';
  if (!from) throw new Error('EMAIL_FROM missing (for example: Warshtek <no-reply@your-domain.com>)');
  return from;
}

/** Resend (resend.com): EMAIL_PROVIDER=resend + RESEND_API_KEY + EMAIL_FROM (a sender on a domain verified in Resend). */
async function sendResend(message: Outgoing_Message): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY missing');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(message.outboxId ? { 'idempotency-key': message.outboxId } : {}) },
    body: JSON.stringify({ from: emailFrom(), to: [message.to], subject: message.subject ?? 'Warshtek', text: message.text, html: message.html,
      ...(message.inlineImages?.length ? { attachments: message.inlineImages.map((a) => ({ filename: a.filename, content: a.contentBase64, content_type: a.type, content_id: a.cid })) } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  logger.log(`[email] ${message.template} to ${maskEmail(message.to)} accepted`);
}

/** SendGrid: EMAIL_PROVIDER=sendgrid + SENDGRID_API_KEY + EMAIL_FROM (a verified sender). */
async function sendSendgrid(message: Outgoing_Message): Promise<void> {
  const key = process.env.SENDGRID_API_KEY;
  if (!key) throw new Error('SENDGRID_API_KEY missing');
  const raw = emailFrom();
  const m = /^(.*)<([^>]+)>\s*$/.exec(raw);
  const from = m ? { name: m[1].trim(), email: m[2].trim() } : { email: raw.trim() };
  const content = [{ type: 'text/plain', value: message.text }, ...(message.html ? [{ type: 'text/html', value: message.html }] : [])];
  const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ personalizations: [{ to: [{ email: message.to }] }], from, subject: message.subject ?? 'Warshtek', content,
      ...(message.inlineImages?.length ? { attachments: message.inlineImages.map((a) => ({ content: a.contentBase64, type: a.type, filename: a.filename, disposition: 'inline', content_id: a.cid })) } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`SendGrid ${res.status}: ${(await res.text()).slice(0, 200)}`);
  logger.log(`[email] ${message.template} to ${maskEmail(message.to)} accepted`);
}

/** Phone number in international form (+965XXXXXXXX). Kuwaiti local numbers (8 digits) get +965. */
export function toE164(phone: string): string {
  // Arabic-Indic (٠-٩) and Persian (۰-۹) digits -> 0-9
  const t = phone.trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  if (t.startsWith('+')) return '+' + t.slice(1).replace(/\D/g, '');
  const d = t.replace(/\D/g, '');
  if (d.startsWith('00')) return '+' + d.slice(2);
  if (d.length === 8) return '+965' + d;
  return '+' + d;
}

/**
 * Twilio SMS (SMS_PROVIDER=twilio). TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN, and either TWILIO_FROM (a Twilio number or an
 * approved sender name) or TWILIO_MESSAGING_SERVICE_SID. A trial account sends only to numbers verified in the Twilio console.
 */
async function sendTwilioSms(message: Outgoing_Message): Promise<void> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM;
  const service = process.env.TWILIO_MESSAGING_SERVICE_SID;
  if (!sid || !token || (!from && !service)) throw new Error('Twilio SMS needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID');
  const body = new URLSearchParams({ To: toE164(message.to), Body: message.text });
  if (service) body.set('MessagingServiceSid', service); else body.set('From', from!);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' },
    body, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // Twilio's error text can repeat the number: keep only its code and message
    const e = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new Error(`Twilio ${res.status} ${e.code ?? ''}: ${(e.message ?? '').replace(/\+?\d{7,}/g, '***').slice(0, 160)}`);
  }
  logger.log(`[sms] ${message.template} to ${maskPhone(message.to)} accepted`);
}

/**
 * kwtSMS (Kuwaiti gateway, SMS_PROVIDER=kwtsms). JSON API: POST https://www.kwtsms.com/API/send/ with the API username /
 * password from the kwtSMS "API information" page (not the website login) and KWTSMS_SENDER = the approved sender name
 * (case-sensitive; "KWT-SMS" is their shared test sender, slow and not delivered to every network).
 * Numbers go as digits with the country code (965XXXXXXXX). Arabic is detected by kwtSMS itself (70 characters per part).
 * KWTSMS_TEST=1 queues without delivering (credits are held, then returned). Non-Kuwait numbers need the country
 * activated by kwtSMS support (otherwise ERR026).
 */
async function sendKwtSms(message: Outgoing_Message): Promise<void> {
  const username = process.env.KWTSMS_USERNAME;
  const password = process.env.KWTSMS_PASSWORD;
  const sender = process.env.KWTSMS_SENDER;
  if (!username || !password || !sender) throw new Error('kwtSMS needs KWTSMS_USERNAME, KWTSMS_PASSWORD and KWTSMS_SENDER');
  const mobile = toE164(message.to).slice(1);
  // kwtSMS refuses emoji (ERR036) and HTML (ERR027): our texts have neither, but never let one block a code
  const text = message.text.replace(/<[^>]*>/g, '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');
  const res = await fetch('https://www.kwtsms.com/API/send/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ username, password, sender, mobile, message: text, test: process.env.KWTSMS_TEST === '1' ? '1' : '0' }),
    signal: AbortSignal.timeout(10_000),
  });
  const r = await res.json().catch(() => ({})) as { result?: string; code?: string; description?: string; 'balance-after'?: number; 'points-charged'?: number };
  if (r.result !== 'OK') {
    // the description can repeat the number: keep only the code and a cleaned message
    throw new Error(`kwtSMS ${res.status} ${r.code ?? ''}: ${(r.description ?? '').replace(/\d{7,}/g, '***').slice(0, 160)}`);
  }
  logger.log(`[sms] ${message.template} to ${maskPhone(message.to)} accepted by kwtSMS (${r['points-charged'] ?? '?'} credit(s), balance ${r['balance-after'] ?? '?'})${process.env.KWTSMS_TEST === '1' ? ' [test mode: not delivered]' : ''}`);
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length <= 4 ? '****' : `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

/** Tests only: receives every message instead of a provider (lets a test read an SMS code). */
export const testMessageSink: { capture?: (message: Outgoing_Message) => void } = {};

export async function sendMessage(message: Outgoing_Message): Promise<void> {
  if (testMessageSink.capture && process.env.NODE_ENV !== 'production') {
    testMessageSink.capture(message);
    return;
  }
  if (message.channel === 'whatsapp' && process.env.MESSAGING_PROVIDER === 'whatsapp_cloud') return sendWhatsappCloud(message);
  if (message.channel === 'sms' && process.env.SMS_PROVIDER === 'twilio') return sendTwilioSms(message);
  if (message.channel === 'sms' && process.env.SMS_PROVIDER === 'kwtsms') return sendKwtSms(message);
  if (message.channel === 'email') {
    const provider = process.env.EMAIL_PROVIDER ?? 'console';
    if (provider === 'resend') return sendResend(message);
    if (provider === 'sendgrid') return sendSendgrid(message);
    if (process.env.NODE_ENV === 'production') throw new Error('No email provider configured for production (EMAIL_PROVIDER)');
    if (process.env.NODE_ENV === 'test') return;
    logger.log(`[console email] to ${maskEmail(message.to)} (${message.template}) "${message.subject ?? ''}": ${message.text}`);
    return;
  }
  if (process.env.NODE_ENV === 'production' && (process.env.MESSAGING_PROVIDER ?? 'console') === 'console') {
    throw new Error('No real messaging provider configured for production (MESSAGING_PROVIDER)');
  }
  // Dev only: the text contains a one-time link / code so a developer can complete the flow locally.
  if (process.env.NODE_ENV === 'test') return;   // tests read codes from their own capture, never from logs
  logger.log(`[console ${message.channel}] to ${maskPhone(message.to)} (${message.template}): ${message.text}`);
}

/**
 * WhatsApp Cloud API (Meta). MESSAGING_PROVIDER=whatsapp_cloud with WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID.
 * A receipt is a business-initiated message: Meta requires an APPROVED template outside the 24 h service window.
 * Set WHATSAPP_RECEIPT_TEMPLATE (body with one {{1}} variable = the receipt text) + WHATSAPP_TEMPLATE_LANG_AR / _EN;
 * without a template the plain text is sent (works only inside the 24 h window - fine for tests with your own phone).
 */
async function sendWhatsappCloud(message: Outgoing_Message): Promise<void> {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) throw new Error('WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing');
  const to = message.to.replace(/\D/g, '');
  const template = message.template === 'receipt' ? process.env.WHATSAPP_RECEIPT_TEMPLATE : undefined;
  const lang = message.locale === 'en' ? process.env.WHATSAPP_TEMPLATE_LANG_EN ?? 'en' : process.env.WHATSAPP_TEMPLATE_LANG_AR ?? 'ar';
  const body = template
    ? { messaging_product: 'whatsapp', to, type: 'template',
        template: { name: template, language: { code: lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: message.text.replace(/\n+/g, ' | ') }] }] } }
    : { messaging_product: 'whatsapp', to, type: 'text', text: { body: message.text, preview_url: false } };
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`WhatsApp ${res.status}: ${(await res.text()).slice(0, 200)}`);   // the relay retries with back-off
  logger.log(`[whatsapp] ${message.template} to ${maskPhone(message.to)} accepted`);
}
