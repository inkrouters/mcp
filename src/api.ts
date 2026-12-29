import * as z from 'zod/v4';
import type { Config } from './config.ts';

const TIMEOUT_MS = 30_000;

const Model = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  context: z.number(),
  maxOutput: z.number(),
  /** Nano-USD per token. */
  input: z.number(),
  output: z.number(),
  /** Micro-USDC per answer. */
  fee: z.number(),
  /** Older sites do not send it. */
  search: z.boolean().default(false),
});
const Models = z.object({ models: z.array(Model) });

/** Amounts are in millionths of a USDC. */
const Amount = z.string().regex(/^\d+$/);
const Account = z.object({
  address: z.string(), balance: Amount, unsettled: Amount, held: Amount, available: Amount, keyLeft: Amount.nullable(),
});
const Receipt = z.object({
  completionId: z.string(),
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  amount: Amount,
  signer: z.string(),
  requestHash: z.string(),
  responseHash: z.string(),
  status: z.enum(['unsigned', 'pending', 'settled', 'failed']),
  txUrl: z.string().nullable(),
  created: z.number(),
});
const Failure = z.object({ error: z.object({ message: z.string(), code: z.string().optional() }) });

export type Model = z.infer<typeof Model>;
export type Account = z.infer<typeof Account>;
export type Receipt = z.infer<typeof Receipt>;

/** skill.md explains each code. */
export const withCode = (message: string, code: unknown): string => (typeof code === 'string' && code ? `${message} (${code})` : message);

export const missingKey = (origin: string): Error =>
  new Error(`No API key is set. Put one in INKROUTER_API_KEY and restart this MCP server. A person can create one at ${origin}/account, and ${origin}/skill.md explains how an agent with a wallet can buy one.`);

/** InkRouter's own endpoints. Prompts never go through here. */
export function createApi({ origin, apiKey }: Config, fetcher: typeof fetch) {
  async function get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, withKey: boolean): Promise<T> {
    if (withKey && !apiKey) throw missingKey(origin);
    const response = await fetcher(`${origin}${path}`, {
      headers: withKey ? { authorization: `Bearer ${apiKey}` } : {},
      redirect: 'error', // The key goes to this site only.
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    }).catch((error) => {
      signal.throwIfAborted();
      throw new Error(`${origin} could not be reached. Try again in a moment.`, { cause: error });
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const failure = Failure.safeParse(body);
      throw new Error(failure.success ? withCode(failure.data.error.message, failure.data.error.code) : `${origin} answered with status ${response.status}. Try again in a moment.`);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new Error(`The answer from ${origin} could not be read. This package may be out of date.`, { cause: parsed.error });
    return parsed.data;
  }

  return {
    models: async (signal: AbortSignal): Promise<Model[]> => (await get('/api/models', Models, signal, false)).models,
    account: (signal: AbortSignal): Promise<Account> => get('/v1/account', Account, signal, true),
    receipt: (completionId: string, signal: AbortSignal): Promise<Receipt> =>
      get(`/v1/receipts/${encodeURIComponent(completionId)}`, Receipt, signal, true),
  };
}

export type Api = ReturnType<typeof createApi>;
