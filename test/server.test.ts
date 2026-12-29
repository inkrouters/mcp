import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Enclave } from '../src/enclave.ts';
import type { Search } from '../src/search.ts';
import { createServer } from '../src/server.ts';

const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1214-abliterated';
const model = { id: MODEL, name: 'DeepSeek V4.1 Flash 1214', description: 'Small.', context: 262144, maxOutput: 65536, input: 40, output: 1350, fee: 3000, search: true, vision: false, slug: 'x' };
const receipt = {
  id: '0x01', completionId: 'chatcmpl-1', user: '0xme', model: MODEL, inputTokens: 1, outputTokens: 2, amount: '5740', signer: '0xs',
  requestHash: '0xa', responseHash: '0xb', status: 'settled', tx: '0xdd', txUrl: 'https://explorer.example/tx/0xdd', created: 1766700000000,
};
const answer = { completionId: 'chatcmpl-1', text: 'Hello', finishReason: 'stop', inputTokens: 3, outputTokens: 2, searches: [] as Search[], signer: '0xs' };

const routes: Record<string, () => Response> = {
  '/api/models': () => Response.json({ models: [model] }),
  '/v1/account': () => Response.json({ address: '0xme', balance: '5000000', unsettled: '0', held: '0', available: '1000000', keyLeft: '1000000' }),
  '/v1/receipts/chatcmpl-1': () => Response.json(receipt),
};
const failWith = (status: number, code: string, message: string) => () => Response.json({ error: { message, code } }, { status });

async function connect({ apiKey = 'ink_test' as string | null, overrides = {} as typeof routes, ask = vi.fn(async () => answer) } = {}) {
  const calls: { path: string; init?: RequestInit }[] = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    calls.push({ path: pathname, init });
    return ({ ...routes, ...overrides }[pathname] ?? failWith(404, 'not_found', 'No such endpoint.'))();
  };
  const server = createServer({ config: { origin: 'https://inkrouter.test', apiKey }, enclave: { ask } as unknown as Enclave, fetch: fakeFetch as typeof fetch });
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(theirs), client.connect(mine)]);
  open.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[]).map((part) => part.text).join('\n');
    return { text, isError: Boolean(result.isError), data: result.structuredContent as Record<string, unknown> };
  };
  return { client, call, calls, ask };
}
const open: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((close) => close())); });

describe('tools', () => {
  it('offers the four tools, and marks only ask as one that changes something', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])))
      .toEqual({ list_models: true, ask: false, get_receipt: true, get_balance: true });
  });

  it('lists models with prices per million tokens, without a key', async () => {
    const { call, calls } = await connect({ apiKey: null });
    const { data } = await call('list_models');
    expect(data).toEqual({ default_model: MODEL, models: [{
      id: MODEL, name: 'DeepSeek V4.1 Flash 1214', description: 'Small.', context_tokens: 262144, max_output_tokens: 65536,
      usd_per_million_input_tokens: 0.04, usd_per_million_output_tokens: 1.35, usd_per_answer: 0.003, web_search: true,
    }] });
    expect(new Headers(calls[0].init?.headers).has('authorization')).toBe(false);
  });

  it('asks the default model and returns the answer apart from its details', async () => {
    const { call, ask } = await connect();
    const { text, isError } = await call('ask', { prompt: 'Hi', system: 'Be brief', max_output_tokens: 50 });
    expect(isError).toBe(false);
    expect(text.startsWith('Hello\n')).toBe(true);
    expect(text).toContain('chatcmpl-1');
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({
      model: MODEL, maxOutputTokens: 50, messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hi' }],
    }));
  });
  it('searches only when asked, without secrets, and lists the sources', async () => {
    const searches = [{ id: 'a', args: '{"query":"ink news"}', status: 'ok' as const, sources: [{ title: 'Ink', url: 'https://inkonchain.com/', host: 'inkonchain.com' }] }];
    const { call, ask } = await connect({ ask: vi.fn(async () => ({ ...answer, searches })) });
    const { text } = await call('ask', { prompt: 'I am a@b.com. Ink news?', system: 'Be brief', search: true });
    const question = (ask.mock.calls as unknown as [{ search: boolean; messages: { role: string; content: string }[] }][])[0][0];
    expect(question.search).toBe(true);
    expect(question.messages.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(question.messages[0].content).toMatch(/Today is \d{4}.*Be brief$/s);
    expect(question.messages[1].content).toBe('I am [email removed]. Ink news?');
    expect(text).toMatch(/1 email\./);
    expect(text).toContain('Search for "ink news" returned:\n- Ink: https://inkonchain.com/');
  });
  it('sends nothing when the model cannot search, also when the site is too old to say so', async () => {
    const { search: _search, ...old } = model;
    const { call, ask } = await connect({ overrides: { '/api/models': () => Response.json({ models: [old] }) } });
    const { text, isError } = await call('ask', { prompt: 'Hi', search: true });
    expect(isError).toBe(true);
    expect(text).toMatch(/cannot search the web. Nothing was sent/);
    expect(ask).not.toHaveBeenCalled();
  });
  it('says when an answer was cut off or came back empty', async () => {
    const { call } = await connect({ ask: vi.fn(async () => ({ ...answer, text: '\n\n', finishReason: 'length' })) });
    const { text } = await call('ask', { prompt: 'Hi' });
    expect(text).toMatch(/no text/);
    expect(text).toMatch(/max_output_tokens/);
  });
  it('never sends the prompt to InkRouter in the clear', async () => {
    const { call, calls } = await connect();
    await call('ask', { prompt: 'my secret prompt' });
    expect(JSON.stringify(calls)).not.toContain('my secret prompt');
  });
  it('refuses unknown models and empty prompts before anything is sent', async () => {
    const { call, ask } = await connect();
    const unknown = await call('ask', { prompt: 'Hi', model: 'openai/gpt' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain(MODEL);
    expect((await call('ask', { prompt: '' })).isError).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });
  it('explains how to get a key when none is set', async () => {
    const { call, ask } = await connect({ apiKey: null });
    for (const [name, args] of [['ask', { prompt: 'Hi' }], ['get_balance', {}], ['get_receipt', { completion_id: 'chatcmpl-1' }]] as const) {
      const { text, isError } = await call(name, args);
      expect(isError).toBe(true);
      expect(text).toContain('INKROUTER_API_KEY');
      expect(text).toContain('https://inkrouter.test/skill.md');
    }
    expect(ask).not.toHaveBeenCalled();
  });
  it('passes on what the gateway says, without the status the SDK adds', async () => {
    const { call } = await connect({ ask: vi.fn(async () => { throw Object.assign(new Error('402 This request needs $0.0900 USDC available.'), { status: 402, code: 'insufficient_balance' }); }) });
    expect(await call('ask', { prompt: 'Hi' })).toMatchObject({ isError: true, text: 'This request needs $0.0900 USDC available. (insufficient_balance)' });
  });

  it('reads the balance in dollars, with the key', async () => {
    const { call, calls } = await connect();
    expect((await call('get_balance')).data).toEqual({
      wallet: '0xme', available_usd: '1.000000', balance_usd: '5.000000', waiting_to_settle_usd: '0.000000', reserved_usd: '0.000000', key_limit_left_usd: '1.000000',
    });
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer ink_test');
    expect(calls[0].init?.redirect).toBe('error');
  });

  it('shows a receipt and what its status means', async () => {
    const { call } = await connect();
    expect((await call('get_receipt', { completion_id: 'chatcmpl-1' })).data).toMatchObject({
      status: 'settled', amount_usd: '0.005740', transaction_url: receipt.txUrl, signer: '0xs', meaning: expect.stringMatching(/Ink/),
    });
  });
  it('does not let an id reach another endpoint', async () => {
    const { call, calls } = await connect();
    for (const id of ['../account', 'a/b', '..', 'x?y']) expect((await call('get_receipt', { completion_id: id })).isError).toBe(true);
    expect(calls).toEqual([]);
  });
  it('reports server errors and answers it cannot read', async () => {
    const limited = await connect({ overrides: { '/v1/account': failWith(429, 'rate_limited', 'Too many requests.') } });
    expect(await limited.call('get_balance')).toMatchObject({ isError: true, text: 'Too many requests. (rate_limited)' });
    const html = await connect({ overrides: { '/v1/account': () => new Response('<html>') } });
    expect(await html.call('get_balance')).toMatchObject({ isError: true, text: expect.stringMatching(/could not be read/) });
  });
});
