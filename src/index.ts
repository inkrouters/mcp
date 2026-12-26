#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { readConfig } from './config.ts';
import { connect, createEnclave } from './enclave.ts';
import { createServer } from './server.ts';

// stdout carries the protocol, so everything else goes to stderr.
try {
  const config = readConfig(process.env);
  const enclave = createEnclave(connect(config), fetch);
  serveStdio(() => createServer({ config, enclave, fetch }));
} catch (error) {
  console.error(`[inkrouter-mcp] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
