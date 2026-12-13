import { Logger } from '@nestjs/common';

/**
 * Outgoing messages (SMS / WhatsApp / email). Mostafa's module will add the real providers
 * (WhatsApp Cloud API per station, a Kuwaiti SMS gateway, email).
 * Until then the "console" provider prints the message in the backend log - DEVELOPMENT ONLY.
 */
export interface Outgoing_Message {
  channel: 'sms' | 'whatsapp' | 'email';
  to: string;
  template: 'owner_invitation' | 'otp' | 'password_reset' | 'receipt';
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
