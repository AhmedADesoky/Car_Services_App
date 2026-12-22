/** The website chatbot stops at its daily spending cap, before any call to the AI provider. */
import { Assistant_Controller } from '../../src/Modules/Public/Assistant_Controller';

describe('website assistant daily cap', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('answers "busy" once the daily limit is used, without calling the AI', async () => {
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'test-key', ASSISTANT_DAILY_LIMIT: '2' });
    const c = new Assistant_Controller({} as never);
    const create = jest.fn().mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'hi' }] });
    (c as unknown as { client: unknown }).client = { beta: { messages: { create } } };
    (c as unknown as { liveCatalog: () => Promise<string> }).liveCatalog = async () => 'catalog';
    const ask = () => c.ask({ messages: [{ role: 'user', content: 'price?' }] });
    await expect(ask()).resolves.toEqual({ reply: 'hi' });
    await expect(ask()).resolves.toEqual({ reply: 'hi' });
    await expect(ask()).rejects.toMatchObject({ code: 'ASSISTANT_BUSY' });
    expect(create).toHaveBeenCalledTimes(2);
  });
});
