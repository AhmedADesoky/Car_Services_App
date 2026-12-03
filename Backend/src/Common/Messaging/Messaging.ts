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
  outboxId?: string;   // set by the outbox relay: providers use it as their own duplicate-protection key
}

const logger = new Logger('Messaging');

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
