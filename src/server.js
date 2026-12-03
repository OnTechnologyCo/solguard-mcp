import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, ROOT_DIR, runtimePolicy, updatePolicy, KNOWN_SOLANA_TOKENS } from './config.js';
import { getCoinGeckoTier } from './coingecko.js';
import { getArchivedEvidence, listRecentReports } from './evidence.js';
import {
  runTokenDueDiligence,
  guardSwapTrade,
  scoutSolanaPools,
  analyzeWhyItMoved,
  scanSolanaWallet,
} from './agent.js';
import { scoutDaemon } from './scout-daemon.js';
import { ACTIONS_CORS_HEADERS, getActionsJson, handleActionGet, handleActionPost } from './actions.js';
import { MCP_TOOLS, handleMcpJsonRpc } from './mcp-core.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const origin = `http://${req.headers.host || `${CONFIG.host}:${CONFIG.port}`}`;
    const reqUrl = new URL(req.url || '/', origin);
    const pathname = reqUrl.pathname;
    const method = req.method || 'GET';

    // CORS preflight for Solana Actions & MCP HTTP
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        ...ACTIONS_CORS_HEADERS,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, X-Action-Version, X-Blockchain-Ids',
      });
      res.end();
      return;
    }

    try {
      // ─── Health & System Status ───
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          name: 'SolGuard MCP',
          version: '1.0.0',
          coingeckoTier: getCoinGeckoTier(),
          solanaRpc: CONFIG.solanaRpcUrl,
          scout: {
            enabled: CONFIG.scoutEnabled,
            intervalSec: CONFIG.scoutIntervalSec,
            lastRunAt: scoutDaemon.lastRunAt,
            historyCount: scoutDaemon.history.length,
          },
          policy: { ...runtimePolicy },
          mcpToolsCount: MCP_TOOLS.length,
          knownTokens: Object.values(KNOWN_SOLANA_TOKENS).filter((t) => t.symbol !== 'WSOL'),
          attribution: {
            text: 'Market & Onchain Data Powered by CoinGecko API',
            url: 'https://www.coingecko.com/en/api',
          },
        });
      }

      // ─── Token Due Diligence ───
      if (pathname === '/api/due-diligence' && method === 'GET') {
        const token = reqUrl.searchParams.get('token') || 'JUP';
        const data = await runTokenDueDiligence(token);
        return sendJson(res, 200, data);
      }

      // ─── Pre-Trade Swap Guard ───
      if (pathname === '/api/guard-trade' && (method === 'POST' || method === 'GET')) {
        const params =
          method === 'POST'
            ? await readJsonBody(req)
            : {
                inputToken: reqUrl.searchParams.get('inputToken') || 'USDC',
                outputToken: reqUrl.searchParams.get('outputToken') || 'JUP',
                amountUsd: Number(reqUrl.searchParams.get('amountUsd') || 100),
                slippageBps: Number(reqUrl.searchParams.get('slippageBps') || 50),
              };
        const data = await guardSwapTrade(params);
        return sendJson(res, 200, data);
      }

      // ─── Autonomous Pool Scout ───
      if (pathname === '/api/scout' && method === 'GET') {
        const mode = reqUrl.searchParams.get('mode') || 'trending';
        const limit = Number(reqUrl.searchParams.get('limit') || 10);
        const verifyTopOnchain = Number(reqUrl.searchParams.get('verifyTop') || 4);
        const data = await scoutSolanaPools({ mode, limit, verifyTopOnchain });
        return sendJson(res, 200, data);
      }

      if (pathname === '/api/scout/status' && method === 'GET') {
        return sendJson(res, 200, scoutDaemon.status());
      }

      if (pathname === '/api/scout/run' && method === 'POST') {
        const body = await readJsonBody(req);
        const report = await scoutDaemon.runOnce(body.mode || 'trending');
        return sendJson(res, 200, report);
      }

      if (pathname === '/api/scout/stream' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: new Date().toISOString() })}\n\n`);
        scoutDaemon.addSseClient(res);
        return;
      }

      // ─── "Why Did It Move?" Catalyst Analyzer ───
      if (pathname === '/api/why-moved' && method === 'GET') {
        const token = reqUrl.searchParams.get('token') || 'JUP';
        const data = await analyzeWhyItMoved(token);
        return sendJson(res, 200, data);
      }

      // ─── Solana Wallet Risk Scan ───
      if (pathname === '/api/wallet-scan' && method === 'GET') {
        const address = reqUrl.searchParams.get('address') || '';
        const data = await scanSolanaWallet(address);
        return sendJson(res, 200, data);
      }

      // ─── Policy Management ───
      if (pathname === '/api/policy' && method === 'GET') {
        return sendJson(res, 200, { ...runtimePolicy });
      }
      if (pathname === '/api/policy' && method === 'POST') {
        const patch = await readJsonBody(req);
        return sendJson(res, 200, updatePolicy(patch));
      }

      // ─── Evidence Provenance Archive ───
      if (pathname === '/api/evidence' && method === 'GET') {
        const id = reqUrl.searchParams.get('id');
        if (id) {
          const found = getArchivedEvidence(id);
          return sendJson(res, found ? 200 : 404, found || { error: 'Report not found' });
        }
        return sendJson(res, 200, { reports: listRecentReports(30) });
      }

      // ─── Solana Actions / Blinks Spec ───
      if (pathname === '/actions.json' && method === 'GET') {
        return sendJson(res, 200, getActionsJson(), ACTIONS_CORS_HEADERS);
      }
      if (pathname === '/api/actions/guard' && method === 'GET') {
        const payload = await handleActionGet(reqUrl, origin);
        return sendJson(res, 200, payload, ACTIONS_CORS_HEADERS);
      }
      if (pathname === '/api/actions/guard' && method === 'POST') {
        const body = await readJsonBody(req);
        const payload = await handleActionPost(reqUrl, body);
        return sendJson(res, 200, payload, ACTIONS_CORS_HEADERS);
      }

      // ─── Streamable HTTP MCP Endpoint (/mcp) ───
      if (pathname === '/mcp/tools' && method === 'GET') {
        return sendJson(res, 200, { tools: MCP_TOOLS }, { 'Access-Control-Allow-Origin': '*' });
      }
      if (pathname === '/mcp' && method === 'POST') {
        const rpcReq = await readJsonBody(req);
        const rpcRes = await handleMcpJsonRpc(rpcReq);
        if (!rpcRes) {
          res.writeHead(202, { 'Access-Control-Allow-Origin': '*' });
          res.end();
          return;
        }
        return sendJson(res, 200, rpcRes, { 'Access-Control-Allow-Origin': '*' });
      }

      // ─── Static Web Dashboard ───
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
      if (safePath.startsWith(PUBLIC_DIR) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(safePath).pipe(res);
        return;
      }

      sendJson(res, 404, { error: 'Not found', pathname });
    } catch (err) {
      sendJson(res, 400, {
        error: err.message || 'Internal error',
      });
    }
  });
}

// Start server when run directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isMain) {
  const server = createServer();
  server.listen(CONFIG.port, CONFIG.host, () => {
    console.log(`\n  SolGuard MCP v1.0.0 running at http://${CONFIG.host}:${CONFIG.port}`);
    console.log(`  - Web Dashboard   : http://${CONFIG.host}:${CONFIG.port}/`);
    console.log(`  - Streamable MCP  : http://${CONFIG.host}:${CONFIG.port}/mcp  (8 tools)`);
    console.log(`  - Solana Actions  : http://${CONFIG.host}:${CONFIG.port}/api/actions/guard`);
    console.log(`  - CoinGecko Tier  : ${getCoinGeckoTier()} (Powered by CoinGecko API)`);
    console.log(`  - Solana RPC      : ${CONFIG.solanaRpcUrl}\n`);
    scoutDaemon.start();
  });
}
