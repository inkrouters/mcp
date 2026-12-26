import { describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.ts';

describe('readConfig', () => {
  it('uses the live site and works without a key', () => {
    expect(readConfig({})).toEqual({ origin: 'https://inkrouter.app', apiKey: null });
    expect(readConfig({ INKROUTER_API_KEY: '  ' }).apiKey).toBeNull();
  });
  it('trims the key and drops the path of the site address', () => {
    expect(readConfig({ INKROUTER_API_KEY: ' ink_abc\n', INKROUTER_URL: 'http://localhost:3210/v1' }))
      .toEqual({ origin: 'http://localhost:3210', apiKey: 'ink_abc' });
  });
  it('refuses to send the key over plain http, or to a malformed address', () => {
    expect(() => readConfig({ INKROUTER_URL: 'http://inkrouter.app' })).toThrow(/https/);
    expect(() => readConfig({ INKROUTER_URL: 'inkrouter' })).toThrow(/INKROUTER_URL/);
  });
  it('refuses a value that is not an InkRouter key, without repeating it', () => {
    expect(() => readConfig({ INKROUTER_API_KEY: '0xsecret' })).toThrow(/^(?!.*0xsecret).*ink_/);
  });
});
