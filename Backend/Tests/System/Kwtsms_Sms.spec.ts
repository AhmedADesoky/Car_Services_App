import { sendMessage, toE164 } from '../../src/Common/Messaging/Messaging';

describe('kwtSMS', () => {
  const env = { ...process.env };
  const setup = { NODE_ENV: 'development', SMS_PROVIDER: 'kwtsms', KWTSMS_USERNAME: 'apiuser', KWTSMS_PASSWORD: 'apipass', KWTSMS_SENDER: 'Warshtek' };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); });

  it('reads Arabic-Indic digits in phone numbers', () => {
    expect(toE164('٩٩٨٨٧٧٦٦')).toBe('+96599887766');
    expect(toE164('+٩٦٥ ٩٩٨٨ ٧٧٦٦')).toBe('+96599887766');
  });

  it('posts JSON with the number as digits and the country code', async () => {
    Object.assign(process.env, setup);
    delete process.env.KWTSMS_TEST;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ result: 'OK', 'msg-id': 'abc', numbers: 1, 'points-charged': 2, 'balance-after': 98 }), { status: 200 }));
    await sendMessage({ channel: 'sms', to: '+965 9988 7766', template: 'password_reset', text: 'رمزك 123456' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://www.kwtsms.com/API/send/');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ username: 'apiuser', password: 'apipass', sender: 'Warshtek', mobile: '96599887766', message: 'رمزك 123456', test: '0' });
  });

  it('sends test mode when KWTSMS_TEST=1 and strips emoji and HTML', async () => {
    Object.assign(process.env, setup, { KWTSMS_TEST: '1' });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ result: 'OK' }), { status: 200 }));
    await sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: '<b>Code</b> 1 ✅' });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.test).toBe('1');
    expect(body.message).toBe('Code 1 ');
  });

  it('reports a kwtSMS error code without the phone number', async () => {
    Object.assign(process.env, setup);
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ result: 'ERROR', code: 'ERR011', description: 'Insufficient balance for 96599887766' }), { status: 406 }));
    const p = sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' });
    await expect(p).rejects.toThrow(/ERR011/);
    await expect(sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' })).rejects.not.toThrow(/99887766/);
  });

  it('refuses to send without its settings', async () => {
    Object.assign(process.env, setup);
    delete process.env.KWTSMS_SENDER;
    await expect(sendMessage({ channel: 'sms', to: '99887766', template: 'otp', text: 'x' })).rejects.toThrow(/KWTSMS_SENDER/);
  });
});
