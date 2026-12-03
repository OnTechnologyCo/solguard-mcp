#!/usr/bin/env node
import readline from 'node:readline';
import { handleMcpJsonRpc } from './mcp-core.js';

/**
 * SolGuard MCP Server — Standard I/O (stdio) Transport
 * Connect directly from Claude Code, Cursor, Codex CLI, or Antigravity:
 *   node src/mcp-stdio.js
 */
const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    const res = await handleMcpJsonRpc(req);
    if (res) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      })}\n`
    );
  }
});
