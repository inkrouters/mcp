import { describe, expect, it, vi } from 'vitest';
import { createEnclave, type Client } from '../src/enclave.ts';

const SIGNER = '0xAbC0000000000000000000000000000000000001';
const OTHER = '0xAbC0000000000000000000000000000000000002';
const request = { model: 'Qwen/x', messages: [{ role: 'user' as const, content: 'secret' }], signal: new AbortController().signal };

const chunk = (delta: object, rest: object = {}) => ({ id: 'chatcmpl-1', choices: [{ delta, finish_reason: null }], ...rest });
async function* answer() {
  yield chunk({ reasoning_content: 'hmm' });
  yield chunk({ content: 'Hel' });
  yield { id: 'chatcmpl-1', choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] };
  yield { id: 'chatcmpl-1', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } };
}
const signed = (signingAddress: string) => ({ signatureKind: 'provider_tee', signature: { signer: { signingAddress } } });

type Setup = { published?: string[]; create?: (...args: never[]) => Promise<AsyncIterable<object>>; verifyResponse?: () => Promise<object> };
function setup({ published = [SIGNER], create = vi.fn(async () => answer()), verifyResponse = vi.fn(async () => signed(SIGNER)) }: Setup = {}) {
  const verify = vi.fn(async () => ({ models: [{ signer: { signingAddress: SIGNER } }] }));
  const openClient = vi.fn(async () => ({ verify, verifyResponse, chat: { completions: { create } } }) as unknown as Client);
  const fetchReport = vi.fn(async () => Response.json({ model_attestations: published.map((signing_address) => ({ signing_address })) }));
  const wait = vi.fn(async (_ms: number, signal?: AbortSignal) => signal?.throwIfAborted());
  const enclave = createEnclave(openClient, fetchReport as unknown as typeof fetch, wait);
  return { enclave, verify, verifyResponse, openClient, create, fetchReport, wait };
}

describe('ask', () => {
  it('returns an answer once its signature is verified', async () => {
    const { enclave, verifyResponse } = setup({ published: [SIGNER.toLowerCase()] });
    expect(await enclave.ask(request)).toEqual({
      completionId: 'chatcmpl-1', text: 'Hello', finishReason: 'stop', inputTokens: 3, outputTokens: 2, searches: [], signer: SIGNER,
    });
    expect(verifyResponse).toHaveBeenCalledWith('chatcmpl-1');
  });
  it('sends the search tool only when asked, and collects the sources', async () => {
    async function* searched() {
      yield chunk({ tool_calls: [{ index: 0, id: 'a', function: { arguments: '{"query":"ink"}' } }] });
      yield chunk({ nearai_tool_result: { tool_call_id: 'a', status: 'ok', output: '[1] Ink\nhttps://inkonchain.com/\nText' } });
      yield* answer();
    }
    const create = vi.fn(async (_body: { tools?: object[] }) => searched());
    const onProgress = vi.fn();
    const { searches, text } = await setup({ create }).enclave.ask({ ...request, search: true, onProgress });
    expect(text).toBe('Hello');
    expect(searches).toMatchObject([{ status: 'ok', sources: [{ url: 'https://inkonchain.com/' }] }]);
    expect(create.mock.calls[0][0].tools).toEqual([{ type: 'web_context_search', count: 8 }]);
    expect(onProgress).toHaveBeenCalledWith(expect.stringMatching(/Searching the web/));
    const plain = setup({ create: vi.fn(async () => answer()) });
    await plain.enclave.ask(request);
    expect((vi.mocked(plain.create).mock.calls as unknown as [object][])[0][0]).not.toHaveProperty('tools');
  });
  it('sends nothing if NEAR AI does not publish the same key', async () => {
    const { enclave, create } = setup({ published: [OTHER] });
    await expect(enclave.ask(request)).rejects.toThrow(/Nothing was sent/);
    expect(create).not.toHaveBeenCalled();
  });
  it('sends nothing if NEAR AI cannot be asked', async () => {
    const { enclave, create, fetchReport } = setup();
    fetchReport.mockRejectedValueOnce(new Error('offline'));
    await expect(enclave.ask(request)).rejects.toThrow(/Nothing was sent/);
    fetchReport.mockResolvedValueOnce(new Response('', { status: 500 }));
    await expect(enclave.ask(request)).rejects.toThrow(/Nothing was sent/);
    expect(create).not.toHaveBeenCalled();
  });
  it('asks NEAR AI without a key or the prompt', async () => {
    const { enclave, fetchReport } = setup();
    await enclave.ask(request);
    const [url, init] = fetchReport.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://cloud-api.near.ai/v1/attestation/report?signing_algo=ecdsa&model=Qwen%2Fx');
    expect(init.headers).toBeUndefined();
  });
  it('withholds an answer that fails verification, and gives its id', async () => {
    const { enclave } = setup({ verifyResponse: vi.fn(async () => { throw new Error('bad signature'); }) });
    const failure = await enclave.ask(request).catch((error: Error) => error.message);
    expect(failure).toMatch(/withheld/);
    expect(failure).toContain('chatcmpl-1');
    expect(failure).not.toContain('Hello');
  });
  it('withholds an answer signed by a key that was not checked before sending', async () => {
    const { enclave } = setup({ verifyResponse: vi.fn(async () => signed(OTHER)) });
    await expect(enclave.ask(request)).rejects.toThrow(/withheld/);
  });
  it('accepts an answer signed by the gateway enclave, which the SDK has verified', async () => {
    const { enclave } = setup({ verifyResponse: vi.fn(async () => ({ ...signed(OTHER), signatureKind: 'gateway' })) });
    expect((await enclave.ask(request)).signer).toBe(OTHER);
  });
  it('uses a new client and a new check when the key has rotated, once', async () => {
    const stale = Object.assign(new Error('409 stale'), { status: 409 });
    const create = vi.fn(async () => answer()).mockRejectedValueOnce(stale);
    const { enclave, openClient, fetchReport } = setup({ create });
    expect((await enclave.ask(request)).text).toBe('Hello');
    expect(openClient).toHaveBeenCalledTimes(2);
    expect(fetchReport).toHaveBeenCalledTimes(2);

    const always = setup({ create: vi.fn(async () => { throw stale; }) });
    await expect(always.enclave.ask(request)).rejects.toThrow();
    expect(always.create).toHaveBeenCalledTimes(2);
  });
  it('shares one check between questions, renews it later, and forgets one that failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { enclave, verify, fetchReport } = setup();
      await Promise.all([enclave.ask(request), enclave.ask(request)]);
      expect(verify).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 31 * 60_000);
      fetchReport.mockRejectedValueOnce(new Error('offline'));
      await expect(enclave.ask(request)).rejects.toThrow(/Nothing was sent/);
      await enclave.ask(request);
      expect(verify).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it('waits for evidence dated ahead of the local clock, and repeats no other failure', async () => {
    const early = setup();
    early.verify.mockRejectedValueOnce(new Error('gpu: not_yet_valid'));
    expect((await early.enclave.ask(request)).text).toBe('Hello');
    expect(early.wait).toHaveBeenCalledTimes(1);

    const bad = setup();
    bad.verify.mockRejectedValue(new Error('bad quote'));
    await expect(bad.enclave.ask(request)).rejects.toThrow(/Nothing was sent/);
    expect(bad.verify).toHaveBeenCalledTimes(1);
  });
  it('waits for a signature that is late, without asking the model again', async () => {
    const late = Object.assign(new Error('404'), { retryable: true });
    const { enclave, create, wait } = setup({ verifyResponse: vi.fn(async () => signed(SIGNER)).mockRejectedValueOnce(late).mockRejectedValueOnce(late) });
    expect((await enclave.ask(request)).text).toBe('Hello');
    expect(wait).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);

    const never = setup({ verifyResponse: vi.fn(async () => { throw late; }) });
    await expect(never.enclave.ask(request)).rejects.toThrow(/has not arrived.*withheld.*may still be charged/);
  });
  it('gives up when a step hangs, and says whether the prompt was sent', async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => undefined);
      const outcome = async (enclave: ReturnType<typeof setup>['enclave']) => {
        const failure = enclave.ask(request).then(() => 'answered', (error: Error) => error.message);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        return failure;
      };
      const evidence = setup();
      evidence.verify.mockImplementation(never);
      expect(await outcome(evidence.enclave)).toMatch(/Nothing was sent/);
      expect(evidence.create).not.toHaveBeenCalled();

      // Like the OpenAI client: an aborted request throws, and an aborted stream just ends.
      const aborted = (signal: AbortSignal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      const silent = setup({ create: vi.fn(async (_body: never, { signal }: { signal: AbortSignal }) => { await aborted(signal); throw new Error('aborted'); }) });
      expect(await outcome(silent.enclave)).toMatch(/stopped responding.*may still be charged.*get_balance/);

      async function* stalls(signal: AbortSignal) {
        yield chunk({ content: 'Hel' });
        await aborted(signal);
      }
      const midway = setup({ create: vi.fn(async (_body: never, { signal }: { signal: AbortSignal }) => stalls(signal)) });
      expect(await outcome(midway.enclave)).toMatch(/stopped responding.*may still be charged.*chatcmpl-1/);
      expect(midway.create).toHaveBeenCalledTimes(1);

      expect(await outcome(setup({ verifyResponse: vi.fn(never) }).enclave)).toMatch(/has not arrived.*withheld/);
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not cut off a long answer that keeps coming', async () => {
    vi.useFakeTimers();
    try {
      async function* slow() {
        for (let part = 0; part < 10; part += 1) {
          await new Promise((resolve) => setTimeout(resolve, 60_000));
          yield chunk({ reasoning_content: 'hmm' });
        }
        yield* answer();
      }
      const asked = setup({ create: vi.fn(async () => slow()) }).enclave.ask(request);
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect((await asked).text).toBe('Hello');
    } finally {
      vi.useRealTimers();
    }
  });
  it('warns about a charge when the connection drops after sending', async () => {
    async function* broken() {
      yield chunk({ content: 'Hel' });
      throw new Error('socket closed');
    }
    const midway = setup({ create: vi.fn(async () => broken()) });
    await expect(midway.enclave.ask(request)).rejects.toThrow(/may still be charged.*chatcmpl-1/);
    const early = setup({ create: vi.fn(async () => { throw new Error('socket closed'); }) });
    await expect(early.enclave.ask(request)).rejects.toThrow(/may still be charged.*get_balance/);
  });
  it('never repeats a request that may have been charged', async () => {
    const { enclave, create } = setup({ create: vi.fn(async () => { throw Object.assign(new Error('502 down'), { status: 502 }); }) });
    await expect(enclave.ask(request)).rejects.toThrow('502 down');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
