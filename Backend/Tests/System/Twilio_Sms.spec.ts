import { sendMessage, toE164 } from '../../src/Common/Messaging/Messaging';

describe('Twilio SMS', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); });

  it('turns phone numbers into international form', () => {
    expect(toE164('99887766')).toBe('+96599887766');
    expect(toE164('+965 9988 7766')).toBe('+96599887766');
    expect(toE164('0096599887766')).toBe('+96599887766');
  });

  it('sends an SMS through Twilio with the right fields', async () => {
    Object.assign(process.env, { NODE_ENV: 'development', SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15550001111' });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"sid":"SM1"}', { status: 201 }));
    await sendMessage({ channel: 'sms', to: '99887766', template: 'password_reset', text: 'code 123456' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('To')).toBe('+96599887766');
    expect(body.get('From')).toBe('+15550001111');
    expect(body.get('Body')).toBe('code 123456');
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('AC123:tok').toString('base64')}`);
  });

  it('reports a Twilio error without the phone number', async () => {
    Object.assign(process.env, { NODE_ENV: 'development', SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15550001111' });
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ code: 21608, message: 'The number +96599887766 is unverified.' }), { status: 400 }));
    await expect(sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' })).rejects.toThrow(/21608.*\*\*\*/);
    await expect(sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' })).rejects.not.toThrow(/99887766/);
  });

  it('refuses to start without its keys', async () => {
    Object.assign(process.env, { NODE_ENV: 'development', SMS_PROVIDER: 'twilio' });
    delete process.env.TWILIO_ACCOUNT_SID;
    await expect(sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' })).rejects.toThrow(/TWILIO_ACCOUNT_SID/);
  });
});
