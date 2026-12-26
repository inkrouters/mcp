/**
 * Runs the built server over stdio against the live site. Free: it uses a key that does not exist, so the last
 * step reaches the gateway with an encrypted prompt and is refused there.
 *
 *   node test/live.mjs [command]     the command defaults to the build in dist
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const built = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const [command, ...args] = process.argv.length > 2 ? process.argv.slice(2) : [process.execPath, built];
const client = new Client({ name: 'live-test', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command, args, env: { ...getDefaultEnvironment(), INKROUTER_API_KEY: 'ink_does-not-exist' } }));
try {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ['ask', 'get_balance', 'get_receipt', 'list_models']);
  const { structuredContent } = await client.callTool({ name: 'list_models', arguments: {} });
  assert.ok(structuredContent.models.some((model) => model.id === structuredContent.default_model), 'the default model is not served');
  console.log(`ok   ${structuredContent.models.length} models, with the default among them`);

  const steps = [];
  const started = Date.now();
  const refused = await client.callTool({ name: 'ask', arguments: { prompt: 'Hello' } }, { onprogress: ({ message }) => steps.push(message) });
  console.log(`     ${Date.now() - started} ms, ${JSON.stringify(steps)}`);
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /API key is unknown or revoked/);
  console.log('ok   the enclave is verified, and the gateway reads the encrypted request and refuses the key');
} finally {
  await client.close();
}
