import type { Account, Model, Receipt } from './api.ts';
import type { Answer } from './enclave.ts';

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

export function answerDetails(answer: Answer, model: string): string {
  const tokens = answer.inputTokens === null ? '' : `, ${answer.inputTokens} input and ${answer.outputTokens} output tokens`;
  const cut = answer.finishReason === 'length' ? '\nThe answer was cut off by the length limit. Raise max_output_tokens to get more.' : '';
  return `\n[InkRouter: signature verified, signed by enclave ${answer.signer}. Model ${model}${tokens}. completion_id ${answer.completionId}]${cut}`;
}
