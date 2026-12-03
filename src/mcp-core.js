import { runtimePolicy, updatePolicy } from './config.js';
import { getArchivedEvidence, listRecentReports } from './evidence.js';
import { getMintOnchainSecurity } from './solana.js';
import {
  resolveTokenTarget,
  runTokenDueDiligence,
  guardSwapTrade,
  scoutSolanaPools,
  analyzeWhyItMoved,
  scanSolanaWallet,
} from './agent.js';

export const MCP_SERVER_INFO = {
  name: 'solguard-mcp',
  version: '1.0.0',
};

export const MCP_TOOLS = [
  {
    name: 'solana_token_due_diligence',
    description:
      'Run grounded due diligence on any Solana token (ticker or Base58 mint). Combines CoinGecko market & Solana onchain pool data with direct Solana Mainnet RPC mint/freeze authority and Top-10 holder concentration checks. Every number cites an Evidence Ledger [E#] record.',
    inputSchema: {
      type: 'object',
      properties: {
        token: {
          type: 'string',
          description: 'Solana token symbol (e.g., JUP, BONK, WIF, SOL, PYTH) or Base58 mint address',
        },
      },
      required: ['token'],
    },
  },
  {
    name: 'solana_guard_trade',
    description:
      'Pre-trade safety gate for autonomous Solana trading agents. Compares live Jupiter DEX swap quote against CoinGecko benchmark price, checks route price impact, pool liquidity depth, and Solana SPL mint/freeze authorities, returning an ALLOW, WARN, or BLOCK verdict with traceable evidence.',
    inputSchema: {
      type: 'object',
      properties: {
        inputToken: { type: 'string', description: 'Input token symbol or mint (default: USDC)' },
        outputToken: { type: 'string', description: 'Output token symbol or mint (e.g., JUP, BONK, or any Solana mint)' },
        amountUsd: { type: 'number', description: 'Trade size in USD (default: 100)' },
        slippageBps: { type: 'number', description: 'Slippage tolerance in basis points (default: 50)' },
      },
      required: ['outputToken'],
    },
  },
  {
    name: 'solana_scout_pools',
    description:
      'Screen live Solana new or trending DEX pools from CoinGecko Onchain API and verify top base tokens directly on Solana Mainnet RPC for live mint/freeze authorities and thin liquidity risks.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['trending', 'new'], description: 'Pool feed to screen (default: trending)' },
        limit: { type: 'number', description: 'Number of pools to return (1-20, default: 10)' },
        verifyTopOnchain: { type: 'number', description: 'How many top pools to verify on Solana Mainnet RPC (default: 4)' },
      },
    },
  },
  {
    name: 'solana_why_did_it_move',
    description:
      'Explain why a Solana token moved by combining CoinGecko multi-timeframe momentum (5m/1h/6h/24h), 24h hourly OHLCV range, onchain buy/sell order flow, and volume-to-liquidity turnover intensity.',
    inputSchema: {
      type: 'object',
      properties: {
        token: { type: 'string', description: 'Solana token symbol or Base58 mint address' },
      },
      required: ['token'],
    },
  },
  {
    name: 'solana_wallet_risk_scan',
    description:
      'Scan any Solana mainnet wallet address for native SOL + SPL/Token-2022 holdings, value them live via CoinGecko API, and audit top holdings for active Mint/Freeze authorities and concentration risk.',
    inputSchema: {
      type: 'object',
      properties: {
        walletAddress: { type: 'string', description: 'Solana Base58 public key / wallet address' },
      },
      required: ['walletAddress'],
    },
  },
  {
    name: 'solana_mint_authority_check',
    description:
      'Directly inspect a Solana SPL / Token-2022 mint account on Solana Mainnet RPC to verify mintAuthority, freezeAuthority, supply, decimals, extensions, and Top-10 holder account concentration.',
    inputSchema: {
      type: 'object',
      properties: {
        token: { type: 'string', description: 'Solana token symbol or Base58 mint address' },
      },
      required: ['token'],
    },
  },
  {
    name: 'solana_policy_config',
    description:
      'Read or update the active SolGuard autonomous pre-trade guard policy thresholds (maxPriceGapPct, minLiquidityUsd, maxPriceImpactPct, blockMintAuthority, blockFreezeAuthority, maxTop10ConcentrationPct).',
    inputSchema: {
      type: 'object',
      properties: {
        maxPriceGapPct: { type: 'number' },
        minLiquidityUsd: { type: 'number' },
        maxPriceImpactPct: { type: 'number' },
        minLiquidityToTradeRatio: { type: 'number' },
        blockMintAuthority: { type: 'boolean' },
        blockFreezeAuthority: { type: 'boolean' },
        maxTop10ConcentrationPct: { type: 'number' },
      },
    },
  },
  {
    name: 'solana_evidence_trace',
    description:
      'Retrieve the exact Evidence Ledger (raw CoinGecko & Solana RPC endpoints, timestamps, and field paths) behind any previous SolGuard reportId, or list recent reports.',
    inputSchema: {
      type: 'object',
      properties: {
        reportId: { type: 'string', description: 'Optional reportId to inspect; omit to list recent report IDs' },
      },
    },
  },
];

export async function executeMcpTool(name, args = {}) {
  switch (name) {
    case 'solana_token_due_diligence':
      return await runTokenDueDiligence(args.token);
    case 'solana_guard_trade':
      return await guardSwapTrade({
        inputToken: args.inputToken || 'USDC',
        outputToken: args.outputToken,
        amountUsd: args.amountUsd ?? 100,
        slippageBps: args.slippageBps ?? 50,
      });
    case 'solana_scout_pools':
      return await scoutSolanaPools({
        mode: args.mode || 'trending',
        limit: args.limit ?? 10,
        verifyTopOnchain: args.verifyTopOnchain ?? 4,
      });
    case 'solana_why_did_it_move':
      return await analyzeWhyItMoved(args.token);
    case 'solana_wallet_risk_scan':
      return await scanSolanaWallet(args.walletAddress);
    case 'solana_mint_authority_check': {
      const target = await resolveTokenTarget(args.token);
      return await getMintOnchainSecurity(target.mint);
    }
    case 'solana_policy_config':
      return Object.keys(args || {}).length > 0 ? updatePolicy(args) : { ...runtimePolicy };
    case 'solana_evidence_trace':
      return args.reportId ? getArchivedEvidence(args.reportId) || { error: `Report ${args.reportId} not found` } : { recentReports: listRecentReports(20) };
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleMcpJsonRpc(message) {
  const id = message?.id ?? null;
  const method = message?.method;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: message?.params?.protocolVersion || '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = message?.params?.name;
    const toolArgs = message?.params?.arguments || {};
    try {
      const data = await executeMcpTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}
