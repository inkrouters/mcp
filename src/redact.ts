import { wordlist } from '@scure/bip39/wordlists/english.js';

export type Removed = { label: string; count: number };
type Rule = { label: string; pattern: RegExp };
type Span = { start: number; end: number };

const WORDS: ReadonlySet<string> = new Set(wordlist);
const SHORTEST_SEED = 12;
/** What may stand between two words of a seed phrase: spaces, list numbers and the signs of a list or JSON array. */
const SEED_GAP = /^[\s\d.,:;()[\]"'`|*_-]{1,16}$/;

/** Twelve or more words in a row from the list that wallets use. */
function seedSpans(text: string): Span[] {
  const words = [...text.matchAll(/[A-Za-z]+/g)]
    .map((match) => ({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length }))
    .filter(({ word }) => WORDS.has(word));
  const firsts = words.flatMap(({ start }, index) => (index > 0 && SEED_GAP.test(text.slice(words[index - 1].end, start)) ? [] : [index]));
  return firsts
    .map((first, index) => ({ first, last: (firsts[index + 1] ?? words.length) - 1 }))
    .filter(({ first, last }) => last - first + 1 >= SHORTEST_SEED)
    .map(({ first, last }) => ({ start: words[first].start, end: words[last].end }));
}

function passesCardChecksum(text: string): boolean {
  const digits = text.replace(/\D/g, '').split('').reverse().map(Number);
  const sum = digits.reduce((total, digit, index) => {
    const value = index % 2 === 1 ? digit * 2 : digit;
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

/** An expiry date or security code may follow, so every length a card number can have is tried, the longest first. */
function cardSpans(text: string): Span[] {
  const found = [...text.matchAll(/\b[2-6]\d{3}/g)].flatMap(({ index: start }) => {
    const [run] = /^\d(?:[ -]?\d){12,18}/.exec(text.slice(start, start + 40)) ?? [];
    if (!run) return [];
    const ends = Array.from(run, (_, index) => index + 1)
      .filter((end) => run.slice(0, end).replace(/\D/g, '').length >= 13 && /\d/.test(run[end - 1]) && !/\d/.test(text[start + end] ?? ''));
    const length = ends.findLast((end) => passesCardChecksum(run.slice(0, end)));
    return length ? [{ start, end: start + length }] : [];
  });
  return found.filter(({ start }, index) => index === 0 || start >= found[index - 1].end);
}

/**
 * A private key and a transaction hash look the same, so a bare hash is removed too. A link to a transaction or block
 * is public and stays.
 */
const RULES: Rule[] = [
  { label: 'private key', pattern: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,20000}?-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g },
  // Cut off before its end. Only the header, as in a question about key files, is not a key.
  { label: 'private key', pattern: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?=[\s\S]{0,300}?[A-Za-z0-9+/=]{40})[\s\S]*/g },
  { label: 'private key', pattern: /(?<!\/(?:tx|block|transaction)\/)\b(?:0x)?[0-9a-fA-F]{64}\b/g },
  { label: 'private key', pattern: /\b[xyzt]prv[1-9A-HJ-NP-Za-km-z]{100,112}\b/g }, // Bitcoin wallet
  { label: 'private key', pattern: /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/g }, // Bitcoin address
  { label: 'private key', pattern: /(?<!\/tx\/)\b[1-9A-HJ-NP-Za-km-z]{87,88}\b/g }, // Solana
  { label: 'private key', pattern: /\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/g }, // Solana key file
  { label: 'API key', pattern: /\b(?:sk-|[spr]k_(?:live|test)_|ink_|gh[pousr]_|github_pat_|xox[abprs]-|npm_|glpat-)(?=[\w-]{0,200}\d)[\w-]{16,}/g },
  { label: 'API key', pattern: /\b(?:AKIA[0-9A-Z]{16}|AIza[\w-]{35}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+)/g },
  { label: 'email', pattern: /(?<![\w.+-])(?!git@)[\w.+-]{1,64}@(?:[\w-]{1,63}\.){1,8}[A-Za-z]{2,}/g },
];

const placeholder = (label: string) => `[${label} removed]`;

function merge(found: Removed[]): Removed[] {
  const totals = found.reduce((all, { label, count }) => new Map(all).set(label, (all.get(label) ?? 0) + count), new Map<string, number>());
  return [...totals].map(([label, count]) => ({ label, count }));
}

const cut = (text: string, spans: Span[], label: string): string =>
  [...spans.map(({ start }, index) => text.slice(spans[index - 1]?.end ?? 0, start) + placeholder(label)), text.slice(spans.at(-1)?.end ?? 0)].join('');

/** Takes out things that must never end up in a search query. Names, addresses and other personal details are not caught. */
export function redact(text: string): { text: string; removed: Removed[] } {
  const finders = [
    { label: 'seed phrase', find: seedSpans },
    ...RULES.map(({ label, pattern }) => ({
      label, find: (current: string): Span[] => [...current.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length })),
    })),
    { label: 'card number', find: cardSpans },
  ];
  const result = finders.reduce<{ text: string; removed: Removed[] }>((state, { label, find }) => {
    const spans = find(state.text);
    return spans.length === 0 ? state : { text: cut(state.text, spans, label), removed: [...state.removed, { label, count: spans.length }] };
  }, { text, removed: [] });
  return { text: result.text, removed: merge(result.removed) };
}

export function redactMessages<T extends { content: string }>(messages: T[]): { messages: T[]; removed: Removed[] } {
  const results = messages.map((message) => ({ message, ...redact(message.content) }));
  return {
    messages: results.map(({ message, text }) => ({ ...message, content: text })),
    removed: merge(results.flatMap(({ removed }) => removed)),
  };
}
