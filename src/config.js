import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(name, fallback) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

export const CONFIG = {
  port: envNum('PORT', 3840),
  host: process.env.HOST || '127.0.0.1',
  coingeckoProKey: (process.env.COINGECKO_PRO_API_KEY || '').trim(),
  coingeckoDemoKey: (process.env.COINGECKO_DEMO_API_KEY || '').trim(),
  solanaRpcUrl: (process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com').trim(),
  scoutEnabled: envBool('SCOUT_ENABLED', true),
  scoutIntervalSec: Math.max(30, envNum('SCOUT_INTERVAL_SEC', 90)),
  scoutWebhookUrl: (process.env.SCOUT_WEBHOOK_URL || '').trim(),
};

export const runtimePolicy = {
  maxPriceGapPct: envNum('GUARD_MAX_PRICE_GAP_PCT', 2.5),
  minLiquidityUsd: envNum('GUARD_MIN_LIQUIDITY_USD', 25000),
  maxPriceImpactPct: envNum('GUARD_MAX_IMPACT_PCT', 3.0),
  minLiquidityToTradeRatio: envNum('GUARD_MIN_LIQ_TO_TRADE_RATIO', 15),
  blockMintAuthority: envBool('GUARD_BLOCK_MINT_AUTHORITY', true),
  blockFreezeAuthority: envBool('GUARD_BLOCK_FREEZE_AUTHORITY', true),
  maxTop10ConcentrationPct: envNum('GUARD_MAX_TOP10_CONCENTRATION_PCT', 65),
};

export function updatePolicy(patch = {}) {
  if (patch.maxPriceGapPct !== undefined && Number.isFinite(Number(patch.maxPriceGapPct))) {
    runtimePolicy.maxPriceGapPct = Math.max(0.1, Math.min(50, Number(patch.maxPriceGapPct)));
  }
  if (patch.minLiquidityUsd !== undefined && Number.isFinite(Number(patch.minLiquidityUsd))) {
    runtimePolicy.minLiquidityUsd = Math.max(0, Number(patch.minLiquidityUsd));
  }
  if (patch.maxPriceImpactPct !== undefined && Number.isFinite(Number(patch.maxPriceImpactPct))) {
    runtimePolicy.maxPriceImpactPct = Math.max(0.1, Math.min(50, Number(patch.maxPriceImpactPct)));
  }
  if (patch.minLiquidityToTradeRatio !== undefined && Number.isFinite(Number(patch.minLiquidityToTradeRatio))) {
    runtimePolicy.minLiquidityToTradeRatio = Math.max(1, Number(patch.minLiquidityToTradeRatio));
  }
  if (typeof patch.blockMintAuthority === 'boolean') {
    runtimePolicy.blockMintAuthority = patch.blockMintAuthority;
  }
  if (typeof patch.blockFreezeAuthority === 'boolean') {
    runtimePolicy.blockFreezeAuthority = patch.blockFreezeAuthority;
  }
  if (patch.maxTop10ConcentrationPct !== undefined && Number.isFinite(Number(patch.maxTop10ConcentrationPct))) {
    runtimePolicy.maxTop10ConcentrationPct = Math.max(10, Math.min(100, Number(patch.maxTop10ConcentrationPct)));
  }
  return { ...runtimePolicy };
}

// Well-known Solana mainnet tokens for fast ticker resolution
export const KNOWN_SOLANA_TOKENS = {
  SOL: {
    symbol: 'SOL',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    coingeckoId: 'solana',
    decimals: 9,
  },
  WSOL: {
    symbol: 'SOL',
    name: 'Wrapped SOL',
    mint: 'So11111111111111111111111111111111111111112',
    coingeckoId: 'solana',
    decimals: 9,
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    coingeckoId: 'usd-coin',
    decimals: 6,
  },
  USDT: {
    symbol: 'USDT',
    name: 'Tether',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    coingeckoId: 'tether',
    decimals: 6,
  },
  JUP: {
    symbol: 'JUP',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    coingeckoId: 'jupiter-exchange-solana',
    decimals: 6,
  },
  BONK: {
    symbol: 'BONK',
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    coingeckoId: 'bonk',
    decimals: 5,
  },
  WIF: {
    symbol: 'WIF',
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    coingeckoId: 'dogwifcoin',
    decimals: 6,
  },
  PYTH: {
    symbol: 'PYTH',
    name: 'Pyth Network',
    mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    coingeckoId: 'pyth-network',
    decimals: 6,
  },
  JTO: {
    symbol: 'JTO',
    name: 'Jito',
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    coingeckoId: 'jito-governance-token',
    decimals: 9,
  },
  RAY: {
    symbol: 'RAY',
    name: 'Raydium',
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    coingeckoId: 'raydium',
    decimals: 6,
  },
  ORCA: {
    symbol: 'ORCA',
    name: 'Orca',
    mint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
    coingeckoId: 'orca',
    decimals: 6,
  },
  RENDER: {
    symbol: 'RENDER',
    name: 'Render',
    mint: 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof',
    coingeckoId: 'render-token',
    decimals: 8,
  },
};

export function resolveKnownToken(input) {
  if (!input || typeof input !== 'string') return null;
  const clean = input.trim();
  const upper = clean.toUpperCase();
  if (KNOWN_SOLANA_TOKENS[upper]) return KNOWN_SOLANA_TOKENS[upper];
  for (const tok of Object.values(KNOWN_SOLANA_TOKENS)) {
    if (tok.mint === clean) return tok;
  }
  return null;
}

export function isValidSolanaAddress(addr) {
  return typeof addr === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim());
}
