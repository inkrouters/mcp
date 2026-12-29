import { setTimeout } from 'node:timers/promises';
import type { InferenceClient } from '@nearai/inference-sdk';
import * as z from 'zod/v4';
import type { Config } from './config.ts';
import { SEARCH_TOOL, applySearchDelta, type Search, type SearchDelta } from './search.ts';

const NEAR_API = 'https://cloud-api.near.ai/v1';
const REPORT_TIMEOUT_MS = 30_000;
const STALE_KEY = 409;
/** How long one check of an enclave is relied on. */
const RECHECK_MS = 30 * 60_000;
/** Longer than any use of a client, so the SDK never swaps in evidence that was not compared with NEAR AI's. */
const SDK_CACHE_MS = 24 * 60 * 60_000;
/** The gateway can take half a minute to collect a signature. */
const SIGNATURE_WAITS_MS = [2_000, 4_000, 8_000, 16_000, 16_000];
const EVIDENCE_WAITS_MS = [3_000, 10_000];
const CHECK_TIMEOUT_MS = 90_000;
/** Reasoning is streamed too, so a working model is never silent for this long. */
const SILENCE_MS = 120_000;
const SIGNATURE_TIMEOUT_MS = 40_000;


export type Client = InferenceClient;
export type Message = { role: 'system' | 'user'; content: string };
export type Question = { model: string; messages: Message[]; maxOutputTokens?: number; search?: boolean; signal: AbortSignal; onProgress?: (message: string) => void };
export type Answer = {
  completionId: string; text: string; finishReason: string | null; inputTokens: number | null; outputTokens: number | null; searches: Search[]; signer: string;
};
type Draft = Omit<Answer, 'signer'>;
type ChatTool = NonNullable<Parameters<Client['chat']['completions']['create']>[0]['tools']>[number];
/** Not one of OpenAI's tools, so the SDK's types do not know it. */
const searchTool = SEARCH_TOOL as unknown as ChatTool;

const Report = z.object({ model_attestations: z.array(z.object({ signing_address: z.string() })) });

/** Opens a client that has verified nothing yet. The SDK is large, so it loads with the first question. */
export const connect = ({ origin, apiKey }: Config) => async (): Promise<Client> => {
  const { InferenceClient } = await import('@nearai/inference-sdk');
  return new InferenceClient({ baseUrl: `${origin}/v1`, apiKey: apiKey ?? undefined, e2ee: true, signingAlgo: 'ecdsa', attestationCacheTimeToLiveMs: SDK_CACHE_MS });
};

/** A client whose enclave keys were all compared with the ones NEAR AI publishes. */
type Checked = { client: Client; signers: Set<string> };

const hasStatus = (error: unknown): error is Error & { status: number } =>
  error instanceof Error && 'status' in error && typeof error.status === 'number';
const isStale = (error: unknown) => hasStatus(error) && error.status === STALE_KEY;
const isRetryable = (error: unknown) => error instanceof Error && 'retryable' in error && error.retryable === true;
const pause = (ms: number, signal?: AbortSignal) => setTimeout(ms, undefined, { signal });

type Wait = (ms: number, signal?: AbortSignal) => Promise<unknown>;

class TimeoutError extends Error {
  /** Read by isRetryable. */
  readonly retryable = true;
}

/** The SDK has no time limits of its own. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = globalThis.setTimeout(() => reject(new TimeoutError(`No response within ${ms / 1000} seconds.`)), ms); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** NVIDIA's evidence can be dated a few seconds ahead of this computer's clock. Nothing has been sent at this point. */
async function verifyHardware(client: Client, model: string, wait: Wait) {
  for (const ms of EVIDENCE_WAITS_MS) {
    try {
      return await client.verify(model);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('not_yet_valid')) throw error;
      await wait(ms);
    }
  }
  return client.verify(model);
}

async function publishedSigners(model: string, fetcher: typeof fetch): Promise<Set<string>> {
  const url = `${NEAR_API}/attestation/report?signing_algo=ecdsa&model=${encodeURIComponent(model)}`;
  try {
    const response = await fetcher(url, { signal: AbortSignal.timeout(REPORT_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const { model_attestations } = Report.parse(await response.json());
    return new Set(model_attestations.map((entry) => entry.signing_address.toLowerCase()));
  } catch (error) {
    throw new Error('NEAR AI did not confirm the enclave keys. Nothing was sent. Try again later.', { cause: error });
  }
}

/**
 * Verifies the hardware evidence on this machine, and asks NEAR AI directly whether it knows the same keys.
 * The second check stops InkRouter from substituting a different genuine enclave.
 */
async function check(model: string, openClient: () => Promise<Client>, fetcher: typeof fetch, wait: Wait): Promise<Checked> {
  const client = await openClient();
  const verified = within(CHECK_TIMEOUT_MS, verifyHardware(client, model, wait)).catch((error) => {
    throw new Error(`The enclave could not be verified. Nothing was sent. ${error instanceof Error ? error.message : ''}`.trim(), { cause: error });
  });
  const [{ models }, published] = await Promise.all([verified, publishedSigners(model, fetcher)]);
  const signers = models.map((entry) => entry.signer.signingAddress.toLowerCase());
  if (signers.length === 0 || !signers.every((signer) => published.has(signer))) {
    throw new Error('The enclave key does not match the one NEAR AI publishes. Nothing was sent.');
  }
  return { client, signers: new Set(signers) };
}

/** After this point the answer may be charged even if it never arrives, so an agent must not simply ask again. */
const lostAnswer = (completionId: string, cause: unknown, silent = false): Error =>
  new Error(`${silent ? 'InkRouter stopped responding' : 'The connection was lost'} after the prompt was sent, so the answer may still be charged. ${completionId
    ? `Check get_receipt for ${completionId} before you ask again.`
    : 'Check get_balance before you ask again.'}`, { cause });

async function send(client: Client, { model, messages, maxOutputTokens, search, signal, onProgress }: Question): Promise<Draft> {
  const silence = new AbortController();
  const timer = globalThis.setTimeout(() => silence.abort(), SILENCE_MS);
  let draft: Draft = { completionId: '', text: '', finishReason: null, inputTokens: null, outputTokens: null, searches: [] };
  try {
    const stream = await client.chat.completions.create(
      {
        model, messages, stream: true, stream_options: { include_usage: true },
        ...(maxOutputTokens === undefined ? {} : { max_tokens: maxOutputTokens }),
        ...(search ? { tools: [searchTool] } : {}),
      },
      { signal: AbortSignal.any([signal, silence.signal]) },
    );
    for await (const chunk of stream) {
      timer.refresh();
      const choice = chunk.choices[0];
      const searches = applySearchDelta(draft.searches, (choice?.delta ?? {}) as SearchDelta);
      if (searches.length > draft.searches.length) onProgress?.('Searching the web from inside the enclave');
      draft = {
        completionId: draft.completionId || chunk.id,
        text: draft.text + (choice?.delta?.content ?? ''),
        finishReason: choice?.finish_reason ?? draft.finishReason,
        inputTokens: chunk.usage?.prompt_tokens ?? draft.inputTokens,
        outputTokens: chunk.usage?.completion_tokens ?? draft.outputTokens,
        searches,
      };
    }
  } catch (error) {
    // With a status, the gateway refused the request and says why. It did not charge for it.
    if (signal.aborted || (hasStatus(error) && !draft.completionId)) throw error;
    throw lostAnswer(draft.completionId, error, silence.signal.aborted);
  } finally {
    clearTimeout(timer);
  }
  // An aborted stream ends without an error.
  signal.throwIfAborted();
  if (silence.signal.aborted) throw lostAnswer(draft.completionId, undefined, true);
  if (!draft.completionId) throw lostAnswer('', undefined);
  return draft;
}

/** The signature can arrive a while after the answer. Asking for it again costs nothing. */
async function fetchVerified(client: Client, completionId: string, signal: AbortSignal, wait: Wait) {
  for (const ms of SIGNATURE_WAITS_MS) {
    try {
      return await within(SIGNATURE_TIMEOUT_MS, client.verifyResponse(completionId));
    } catch (error) {
      if (!isRetryable(error)) throw error;
      await wait(ms, signal);
    }
  }
  return within(SIGNATURE_TIMEOUT_MS, client.verifyResponse(completionId));
}

/** Throws unless a verified enclave signed the exact bytes sent and received. */
async function verifyAnswer({ client, signers }: Checked, completionId: string, signal: AbortSignal, wait: Wait): Promise<string> {
  try {
    const { signature, signatureKind } = await fetchVerified(client, completionId, signal, wait);
    const signer = signature.signer.signingAddress;
    // NEAR AI's own gateway enclave signs some answers. The SDK has verified its hardware evidence too.
    if (signatureKind !== 'gateway' && !signers.has(signer.toLowerCase())) throw new Error('signed by another key');
    return signer;
  } catch (error) {
    signal.throwIfAborted();
    const reason = isRetryable(error) ? 'has not arrived' : 'is not valid';
    throw new Error(`The enclave's signature for this answer ${reason}, so the answer was withheld. It may still be charged. Check get_receipt for ${completionId} before you ask again.`, { cause: error });
  }
}

/** `openClient` runs once per check. `fetcher` is used only to ask NEAR AI for its public keys. */
export function createEnclave(openClient: () => Promise<Client>, fetcher: typeof fetch, wait: Wait = pause) {
  const checks = new Map<string, { at: number; result: Promise<Checked> }>();

  function getChecked(model: string): Promise<Checked> {
    const known = checks.get(model);
    if (known && Date.now() - known.at < RECHECK_MS) return known.result;
    const entry = { at: Date.now(), result: check(model, openClient, fetcher, wait) };
    checks.set(model, entry);
    entry.result.catch(() => forget(model, entry.result));
    return entry.result;
  }
  /** Leaves a newer check alone. */
  function forget(model: string, result: Promise<Checked>): void {
    if (checks.get(model)?.result === result) checks.delete(model);
  }

  async function attempt(question: Question): Promise<Answer> {
    const { model, signal, onProgress } = question;
    onProgress?.('Verifying the enclave');
    const pending = getChecked(model);
    const checked = await pending;
    signal.throwIfAborted();
    onProgress?.('Encrypted and sent. Waiting for the answer');
    const draft = await send(checked.client, question).catch((error) => {
      if (isStale(error)) forget(model, pending);
      throw error;
    });
    onProgress?.('Checking the signature');
    return { ...draft, signer: await verifyAnswer(checked, draft.completionId, signal, wait) };
  }

  return {
    /** A rotated key is refused before the model runs, so only that is tried again, with a new check. */
    ask: (question: Question): Promise<Answer> =>
      attempt(question).catch((error) => {
        if (!isStale(error) || question.signal.aborted) throw error;
        return attempt(question);
      }),
  };
}

export type Enclave = ReturnType<typeof createEnclave>;
