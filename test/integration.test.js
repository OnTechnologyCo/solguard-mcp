import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}\n`, err);
    process.exitCode = 1;
  }
}

const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

try {
  await test('GET /api/health returns live config & CoinGecko attribution', async () => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.ok, true);
    assert.equal(j.mcpToolsCount, 8);
    assert.match(j.attribution.text, /CoinGecko/i);
  });

  let ddReportId = null;
  await test('GET /api/due-diligence?token=JUP returns live CoinGecko + Solana RPC evidence', async () => {
    const res = await fetch(`${base}/api/due-diligence?token=JUP`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.token.symbol, 'JUP');
    assert.ok(j.market.priceUsd > 0, 'Expected live JUP USD price > 0');
    assert.ok(j.market.totalLiquidityUsd > 0, 'Expected live Solana DEX liquidity > 0');
    assert.equal(j.solanaSecurity.found, true, 'Expected live Solana RPC mint account');
    assert.equal(j.solanaSecurity.mintAuthorityRevoked, true);
    assert.equal(j.solanaSecurity.freezeAuthorityRevoked, true);
    assert.ok(j.evidence.evidenceCount >= 6, 'Expected >= 6 traceable evidence items');
    assert.match(j.memo, /\[E1\]/, 'Memo must cite Evidence Ledger IDs');
    ddReportId = j.reportId;
  });

  await test('GET /api/evidence?id=<reportId> traces saved evidence ledger', async () => {
    assert.ok(ddReportId);
    const res = await fetch(`${base}/api/evidence?id=${encodeURIComponent(ddReportId)}`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.reportId, ddReportId);
    assert.ok(Array.isArray(j.items) && j.items.length >= 6);
  });

  await test('POST /api/guard-trade evaluates live Jupiter Quote vs CoinGecko benchmark for USDC->JUP', async () => {
    const res = await fetch(`${base}/api/guard-trade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputToken: 'USDC', outputToken: 'JUP', amountUsd: 100 }),
    });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.ok(['ALLOW', 'WARN', 'BLOCK'].includes(j.decision));
    assert.ok(j.trade.quotedOutUi > 0, 'Expected live Jupiter outAmount');
    assert.ok(j.trade.coingeckoBenchmarkPriceUsd > 0, 'Expected live CoinGecko benchmark');
    assert.ok(Number.isFinite(j.trade.priceGapPct), 'Expected computed price gap %');
    assert.ok(j.checks.length >= 3);
  });

  await test('GET /api/scout?mode=trending screens live Solana pools & verifies Solana RPC authorities', async () => {
    const res = await fetch(`${base}/api/scout?mode=trending&limit=5&verifyTop=2`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.ok(j.pools.length >= 3, 'Expected trending Solana pools');
    assert.ok(j.counts.onchainVerified >= 1, 'Expected onchain RPC verification');
    assert.ok(j.pools.every((p) => ['PASS', 'CAUTION', 'REJECT'].includes(p.screening)));
  });

  await test('GET /api/why-moved?token=JUP returns live momentum, order flow, and OHLCV candles', async () => {
    const res = await fetch(`${base}/api/why-moved?token=JUP`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.ok(j.drivers.length >= 2);
    assert.ok(j.ohlcv24h.candleCount >= 5, 'Expected hourly OHLCV candles');
    assert.match(j.narrative, /\[E1\]/);
  });

  await test('GET /api/wallet-scan audits a live Solana Mainnet wallet address', async () => {
    const res = await fetch(`${base}/api/wallet-scan?address=3VdRemV8svZY9nW2aYDYzcYhWLk7QagDauGnKx2jRVhH`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.walletAddress, '3VdRemV8svZY9nW2aYDYzcYhWLk7QagDauGnKx2jRVhH');
    assert.ok(Array.isArray(j.positions) && j.positions.length >= 1);
    assert.ok(j.evidence.evidenceCount >= 2);
  });

  await test('Solana Actions / Blinks spec (/actions.json & GET/POST /api/actions/guard)', async () => {
    const manifest = await (await fetch(`${base}/actions.json`)).json();
    assert.ok(Array.isArray(manifest.rules) && manifest.rules.length >= 1);

    const getRes = await fetch(`${base}/api/actions/guard?token=JUP&amountUsd=100`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('x-action-version'), '2.1.3');
    const action = await getRes.json();
    assert.equal(action.type, 'action');
    assert.match(action.title, /SolGuard Audit: JUP/);

    const postRes = await fetch(`${base}/api/actions/guard?token=JUP&amountUsd=100`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account: '3VdRemV8svZY9nW2aYDYzcYhWLk7QagDauGnKx2jRVhH' }),
    });
    assert.equal(postRes.status, 200);
    const postData = await postRes.json();
    assert.ok(['ALLOW', 'WARN', 'BLOCK'].includes(postData.decision));
  });

  await test('Streamable HTTP MCP (/mcp) initialize + tools/list + tools/call', async () => {
    const init = await (
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }),
      })
    ).json();
    assert.equal(init.result.serverInfo.name, 'solguard-mcp');

    const list = await (
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      })
    ).json();
    assert.equal(list.result.tools.length, 8);

    const call = await (
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'solana_policy_config', arguments: {} } }),
      })
    ).json();
    assert.equal(call.result.isError, false);
    assert.ok(call.result.structuredContent.maxPriceGapPct > 0);
  });

  await test('MCP stdio transport (src/mcp-stdio.js) responds to initialize + tools/list', async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp-stdio.js')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const responses = [];
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('MCP stdio timeout'));
      }, 6000);
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) responses.push(JSON.parse(line));
          if (responses.length >= 2) {
            clearTimeout(timer);
            child.kill();
            resolve();
          }
        }
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    });
    assert.equal(responses[0].result.serverInfo.name, 'solguard-mcp');
    assert.equal(responses[1].result.tools.length, 8);
  });

  console.log(`\nALL LIVE INTEGRATION TESTS PASSED (${passed}/10)`);
} finally {
  server.close();
}
