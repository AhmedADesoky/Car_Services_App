export interface Outgoing_Message {
  channel: 'sms' | 'whatsapp' | 'email';
  to: string;
  template: 'owner_invitation' | 'otp';
  text: string;
}

/** Delivery requires a provider. Message contents and destinations stay out of logs. */
export async function sendMessage(_message: Outgoing_Message): Promise<void> {
  throw new Error('Message delivery is unavailable');
}
