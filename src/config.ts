export type Config = { origin: string; apiKey: string | null };

const LIVE_ORIGIN = 'https://inkrouter.app';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function readOrigin(value: string | undefined): string {
  const text = value?.trim() || LIVE_ORIGIN;
  if (!URL.canParse(text)) throw new Error('INKROUTER_URL must be a full address, such as https://inkrouter.app.');
  const { protocol, hostname, origin } = new URL(text);
  // The API key is sent there.
  if (protocol !== 'https:' && !(protocol === 'http:' && LOCAL_HOSTS.has(hostname))) {
    throw new Error('INKROUTER_URL must start with https://.');
  }
  return origin;
}

function readKey(value: string | undefined): string | null {
  const key = value?.trim();
  if (!key) return null;
  if (!/^ink_[\w-]+$/.test(key)) throw new Error('INKROUTER_API_KEY must be an InkRouter key. They start with ink_.');
  return key;
}

export const readConfig = (env: NodeJS.ProcessEnv): Config => ({
  origin: readOrigin(env.INKROUTER_URL),
  apiKey: readKey(env.INKROUTER_API_KEY),
});
