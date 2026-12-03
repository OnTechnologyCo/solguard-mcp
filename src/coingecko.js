import { CONFIG } from './config.js';

const cache = new Map();
const inflight = new Map();
const CACHE_MAX = 300;
let paceChain = Promise.resolve();
let lastCallAt = 0;

function paceHost(url) {
  const minGapMs = CONFIG.coingeckoProKey ? 120 : 650;
  paceChain = paceChain.then(async () => {
    const wait = Math.max(0, lastCallAt + minGapMs - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
  });
  return paceChain;
}

export function getCoinGeckoTier() {
  if (CONFIG.coingeckoProKey) return 'pro-analyst';
  if (CONFIG.coingeckoDemoKey) return 'demo';
  return 'public';
}

function getCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function setCache(key, value, ttlMs) {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

async function fetchJson(url, headers = {}, ttlMs = 45000) {
  const cacheKey = `${url}`;
  const cached = getCache(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }
  if (inflight.has(cacheKey)) {
    return inflight.get(cacheKey);
  }

  const run = (async () => {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      await paceHost(url);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 14000);
      try {
        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'SolGuard-MCP/1.0.0 (+https://github.com/OnTechnologyCo/solguard-mcp)',
            ...headers,
          },
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (res.status === 429 && attempt < 2) {
          const retryAfter = Number(res.headers.get('retry-after')) || (attempt + 1) * 2.2;
          await new Promise((r) => setTimeout(r, Math.min(8000, retryAfter * 1000)));
          continue;
        }
        if (!res.ok) {
          const errText = (await res.text().catch(() => '')).slice(0, 220);
          throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}: ${errText}`);
        }
        const data = await res.json();
        const result = {
          data,
          endpoint: url,
          fetchedAt: new Date().toISOString(),
          tier: getCoinGeckoTier(),
          cached: false,
        };
        if (ttlMs > 0) setCache(cacheKey, result, ttlMs);
        return result;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
      }
    }
    throw lastErr;
  })();

  inflight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    inflight.delete(cacheKey);
  }
}

function cgMarketBase() {
  if (CONFIG.coingeckoProKey) {
    return {
      base: 'https://pro-api.coingecko.com/api/v3',
      headers: { 'x-cg-pro-api-key': CONFIG.coingeckoProKey },
    };
  }
  const headers = CONFIG.coingeckoDemoKey ? { 'x-cg-demo-api-key': CONFIG.coingeckoDemoKey } : {};
  return {
    base: 'https://api.coingecko.com/api/v3',
    headers,
  };
}

function cgOnchainBase() {
  if (CONFIG.coingeckoProKey) {
    return {
      base: 'https://pro-api.coingecko.com/api/v3/onchain',
      headers: { 'x-cg-pro-api-key': CONFIG.coingeckoProKey },
    };
  }
  // CoinGecko's public Onchain API (GeckoTerminal — acquired & operated by CoinGecko with identical JSON:API schema)
  return {
    base: 'https://api.geckoterminal.com/api/v2',
    headers: {},
  };
}

export async function getSimplePricesByIds(ids) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [ids].filter(Boolean);
  if (list.length === 0) return null;
  const { base, headers } = cgMarketBase();
  const q = encodeURIComponent(list.join(','));
  const url = `${base}/simple/price?ids=${q}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true&include_last_updated_at=true`;
  return fetchJson(url, headers, 30000);
}

export async function getOnchainSimpleTokenPrices(mints) {
  const list = (Array.isArray(mints) ? mints : [mints]).filter(Boolean).slice(0, 30);
  if (list.length === 0) return null;
  const { base, headers } = cgOnchainBase();
  const joined = list.map((m) => encodeURIComponent(m)).join(',');
  const url = `${base}/simple/networks/solana/token_price/${joined}?include_market_cap=true&include_24hr_vol=true&include_24hr_price_change=true`;
  return fetchJson(url, headers, 30000);
}

export async function getOnchainToken(mint) {
  const { base, headers } = cgOnchainBase();
  const url = `${base}/networks/solana/tokens/${encodeURIComponent(mint)}?include=top_pools`;
  return fetchJson(url, headers, 30000);
}

export async function getOnchainTokenInfo(mint) {
  const { base, headers } = cgOnchainBase();
  const url = `${base}/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
  return fetchJson(url, headers, 120000);
}

export async function getOnchainTokenPools(mint, page = 1) {
  const { base, headers } = cgOnchainBase();
  const url = `${base}/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=${page}&sort=h24_volume_usd_liquidity_desc`;
  return fetchJson(url, headers, 30000);
}

export async function getOnchainPools(mode = 'trending', page = 1) {
  const { base, headers } = cgOnchainBase();
  const slug = mode === 'new' ? 'new_pools' : 'trending_pools';
  const url = `${base}/networks/solana/${slug}?include=base_token,quote_token,dex&page=${page}`;
  return fetchJson(url, headers, 25000);
}

export async function getPoolOhlcv(poolAddress, timeframe = 'hour', aggregate = 1, limit = 24) {
  const { base, headers } = cgOnchainBase();
  const url = `${base}/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}`;
  return fetchJson(url, headers, 45000);
}

export async function getCoinDetails(coingeckoId) {
  const { base, headers } = cgMarketBase();
  const url = `${base}/coins/${encodeURIComponent(coingeckoId)}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false`;
  return fetchJson(url, headers, 120000);
}

export async function getCoinMarketChart(coingeckoId, days = 1) {
  const { base, headers } = cgMarketBase();
  const url = `${base}/coins/${encodeURIComponent(coingeckoId)}/market_chart?vs_currency=usd&days=${encodeURIComponent(String(days))}`;
  return fetchJson(url, headers, 60000);
}

export async function searchSolanaPools(query) {
  const { base, headers } = cgOnchainBase();
  const url = `${base}/search/pools?query=${encodeURIComponent(query)}&network=solana&page=1`;
  return fetchJson(url, headers, 30000);
}

export async function getProTopHolders(mint) {
  if (!CONFIG.coingeckoProKey) return null;
  const { base, headers } = cgOnchainBase();
  const url = `${base}/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders?holders=20`;
  try {
    return await fetchJson(url, headers, 60000);
  } catch {
    return null;
  }
}

export function clearCoinGeckoCache() {
  cache.clear();
}
