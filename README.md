# inkrouter-mcp

Ask private, uncensored AI models from any MCP client. This server runs on your machine. It verifies the
hardware enclave, encrypts each prompt to it, and returns an answer only if the enclave signed it.
[InkRouter](https://inkrouter.app) relays ciphertext and charges USDC on Ink.

## Set up

You need Node 24.22.1 or later and an API key from https://inkrouter.app/account. In Claude Code:

```bash
claude mcp add inkrouter -e INKROUTER_API_KEY=ink_... -- npx -y inkrouter-mcp
```

In other clients:

```json
{
  "mcpServers": {
    "inkrouter": { "command": "npx", "args": ["-y", "inkrouter-mcp"], "env": { "INKROUTER_API_KEY": "ink_..." } }
  }
}
```

Agents can read https://inkrouter.app/skill.md, which also explains how to buy a key with x402.

## Tools

| Tool | What it does |
| --- | --- |
| `list_models` | Models, limits and prices. Works without a key. |
| `ask` | Sends one encrypted prompt and returns the verified answer. Costs USDC. Set `search` to let the model search the web. |
| `get_receipt` | What an answer cost, and whether it is settled on Ink. |
| `get_balance` | What the key can spend now. |

## Settings

| Variable | Meaning |
| --- | --- |
| `INKROUTER_API_KEY` | Your key. It is sent only to InkRouter. |
| `INKROUTER_URL` | Another InkRouter site, for tests. Defaults to `https://inkrouter.app`. |

## Limits

- The agent app you connect, and the model that runs it, can still read what you type and what `ask` returns.
- InkRouter and NEAR AI see the model, timing, message size and token counts. InkRouter also sees your wallet and IP address.
- With `search` on, Brave sees the search words the model writes, but not who asked. Emails, card numbers, private keys and API keys are removed
  from the prompt first. Other personal details are not caught.
- A request that is cancelled may still be charged.

## Develop

`node test/live.mjs` checks the build against the live site for free, with a key that does not exist.

```bash
pnpm install && pnpm test && pnpm typecheck && pnpm build
```
