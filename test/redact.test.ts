import { describe, expect, it } from 'vitest';
import { redact, redactMessages } from '../src/redact.ts';

const SEED = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const HEX = 'ab'.repeat(32);

describe('redact', () => {
  it.each([
    ['private key', `my key is 0x${HEX} ok`, 'my key is [private key removed] ok'],
    ['private key', `PK=${HEX}`, 'PK=[private key removed]'],
    ['private key', '-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----', '[private key removed]'],
    ['seed phrase', `wallet: ${SEED}, thanks`, 'wallet: [seed phrase removed], thanks'],
    ['API key', 'use sk-proj-abc123def456ghi789 now', 'use [API key removed] now'],
    ['API key', 'ink_4fT9sLq2Zx8Kp0Wv7Bn3', '[API key removed]'],
    ['email', 'mail jane.doe+x@example.co.uk today', 'mail [email removed] today'],
    ['card number', 'card 4242 4242 4242 4242 exp', 'card [card number removed] exp'],
    ['card number', '4242 4242 4242 4242 12/28 123', '[card number removed] 12/28 123'],
    ['card number', '4242424242424242 123', '[card number removed] 123'],
    ['private key', '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQ\n-----END PGP PRIVATE KEY BLOCK-----', '[private key removed]'],
    ['private key', `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADAN'.repeat(5)}`, '[private key removed]'],
    ['private key', `key ${JSON.stringify(Array.from({ length: 64 }, (_, index) => index))}`, 'key [private key removed]'],
    ['private key', `xprv${'9s21ZrQH1'.repeat(12)}`, '[private key removed]'],
  ])('removes a %s', (label, text, expected) => {
    expect(redact(text)).toEqual({ text: expected, removed: [{ label, count: 1 }] });
  });

  it.each([
    ['numbered', (words: string[]) => words.map((word, index) => `${index + 1}. ${word}`).join('\n')],
    ['in brackets', (words: string[]) => words.map((word, index) => `(${index + 1}) ${word}`).join(' ')],
    ['JSON', (words: string[]) => JSON.stringify(words, null, 2)],
    ['table', (words: string[]) => words.join(' | ')],
    ['bullets', (words: string[]) => words.map((word) => `* ${word}`).join('\n')],
  ])('finds a seed phrase written as a list: %s', (_name, write) => {
    expect(redact(write(SEED.split(' '))).text).not.toMatch(/legal|sausage|yellow/);
  });

  it('stays fast on a long paste', () => {
    const started = performance.now();
    redact(`${'a'.repeat(200_000)} ${`${SEED.split(' ')[0]} the `.repeat(50_000)} ${'sk-'.repeat(60_000)} ${'4242 '.repeat(20_000)}`);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('counts each kind', () => {
    expect(redact('a@b.com and c@d.org').removed).toEqual([{ label: 'email', count: 2 }]);
  });

  it.each([
    'What is the price of ETH on Ink today?',
    'Is 0x0337f759E33609bCC488AA0EbaEC8c8409827AB8 a verified contract?',
    `Explain https://explorer.inkonchain.com/tx/0x${HEX}`,
    'Order 1234 5678 9012 3456 has not arrived', // Fails the card checksum.
    'git clone git@github.com:inkrouters/mcp.git',
    'What does -----BEGIN PRIVATE KEY----- mean at the top of a file, and which tools can read one?',
    'Compare scikit-learn with sk-learn-something-long',
    'You can use this method when they ask about the main system and then try again',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(redact(text)).toEqual({ text, removed: [] });
  });
});

describe('redactMessages', () => {
  it('covers earlier messages too, and does not change its input', () => {
    const messages = [{ role: 'user' as const, content: 'I am a@b.com' }, { role: 'assistant' as const, content: 'Hi a@b.com' }, { role: 'user' as const, content: 'news?' }];
    const before = structuredClone(messages);
    expect(redactMessages(messages)).toEqual({
      messages: [{ role: 'user', content: 'I am [email removed]' }, { role: 'assistant', content: 'Hi [email removed]' }, { role: 'user', content: 'news?' }],
      removed: [{ label: 'email', count: 2 }],
    });
    expect(messages).toEqual(before);
  });
});
