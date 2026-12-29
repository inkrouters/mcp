import type { Account, Model, Receipt } from './api.ts';
import type { Answer } from './enclave.ts';
import type { Removed } from './redact.ts';
import { searchQuery, type Search } from './search.ts';

/** Exact, from millionths of a USDC. */
export function usd(micro: string): string {
  const digits = micro.padStart(7, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

const NANO_PER_TOKEN_TO_USD_PER_MILLION = 1000;

export const modelView = (model: Model) => ({
  id: model.id,
  name: model.name,
  description: model.description,
  context_tokens: model.context,
  max_output_tokens: model.maxOutput,
  usd_per_million_input_tokens: model.input / NANO_PER_TOKEN_TO_USD_PER_MILLION,
  usd_per_million_output_tokens: model.output / NANO_PER_TOKEN_TO_USD_PER_MILLION,
  usd_per_answer: model.fee / 1e6,
  web_search: model.search,
});

export const accountView = (account: Account) => ({
  wallet: account.address,
  available_usd: usd(account.available),
  balance_usd: usd(account.balance),
  waiting_to_settle_usd: usd(account.unsettled),
  reserved_usd: usd(account.held),
  key_limit_left_usd: account.keyLeft === null ? null : usd(account.keyLeft),
});

const MEANING: Record<Receipt['status'], string> = {
  unsigned: 'The answer was served and its enclave signature has not arrived at InkRouter yet. amount_usd is charged only if it does.',
  pending: 'Signed by the enclave and waiting to be settled on Ink. Receipts are sent in batches, so this can take a while.',
  settled: 'Settled on Ink. The contract checked the enclave signature and charged this amount.',
  failed: 'The contract cannot accept this receipt, so amount_usd was not charged.',
};

export const receiptView = (receipt: Receipt) => ({
  completion_id: receipt.completionId,
  status: receipt.status,
  meaning: MEANING[receipt.status],
  model: receipt.model,
  input_tokens: receipt.inputTokens,
  output_tokens: receipt.outputTokens,
  amount_usd: usd(receipt.amount),
  signer: receipt.signer,
  request_hash: receipt.requestHash,
  response_hash: receipt.responseHash,
  transaction_url: receipt.txUrl,
  created: new Date(receipt.created).toISOString(),
});

const removedLine = (removed: Removed[]): string[] =>
  (removed.length === 0 ? [] : [`Taken out before sending: ${removed.map(({ label, count }) => `${count} ${label}${count === 1 ? '' : 's'}`).join(', ')}.`]);

function searchLines(search: Search): string[] {
  const query = JSON.stringify(searchQuery(search));
  if (search.status !== 'ok') return [`Search for ${query} failed.`];
  if (search.sources.length === 0) return [`Search for ${query} found nothing.`];
  return [`Search for ${query} returned:`, ...search.sources.map(({ title, url }) => `- ${title || url}: ${url}`)];
}

/** What left the enclave and what came back, so that the agent can check the answer. */
export const searchDetails = (searches: Search[], removed: Removed[]): string =>
  [...removedLine(removed), ...(searches.length === 0 ? ['The model did not search the web.'] : searches.flatMap(searchLines))].join('\n');

export function answerDetails(answer: Answer, model: string): string {
  const tokens = answer.inputTokens === null ? '' : `, ${answer.inputTokens} input and ${answer.outputTokens} output tokens`;
  const cut = answer.finishReason === 'length' ? '\nThe answer was cut off by the length limit. Raise max_output_tokens to get more.' : '';
  return `\n[InkRouter: signature verified, signed by enclave ${answer.signer}. Model ${model}${tokens}. completion_id ${answer.completionId}]${cut}`;
}
