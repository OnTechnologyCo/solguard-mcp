import { CONFIG } from './config.js';

const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';

const rpcCache = new Map();
let rpcId = 1;

async function solanaRpc(method, params, ttlMs = 25000) {
  const key = `${method}:${JSON.stringify(params)}`;
  const hit = rpcCache.get(key);
  if (hit && Date.now() < hit.expiresAt) {
    return { ...hit.value, cached: true };
  }

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(CONFIG.solanaRpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: rpcId++,
          method,
          params,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 900));
        continue;
      }
      if (!res.ok) {
        throw new Error(`Solana RPC HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json.error) {
        throw new Error(`Solana RPC ${method} error: ${json.error.message || JSON.stringify(json.error)}`);
      }
      const result = {
        data: json.result,
        endpoint: `${CONFIG.solanaRpcUrl}#${method}`,
        fetchedAt: new Date().toISOString(),
        cached: false,
      };
      if (ttlMs > 0) {
        rpcCache.set(key, { value: result, expiresAt: Date.now() + ttlMs });
        if (rpcCache.size > 250) rpcCache.delete(rpcCache.keys().next().value);
      }
      return result;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Inspect SPL Token / Token-2022 mint directly on Solana Mainnet:
 * - mintAuthority (null = fixed supply / revoked)
 * - freezeAuthority (null = cannot freeze holder accounts)
 * - decimals, total supply, token program
 * - Top-1 / Top-5 / Top-10 holder concentration via getTokenLargestAccounts
 */
export async function getMintOnchainSecurity(mint, { includeLargestAccounts = true } = {}) {
  const acctRes = await solanaRpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }], 45000);
  const val = acctRes.data?.value;
  if (!val) {
    return {
      found: false,
      mint,
      endpoint: acctRes.endpoint,
      fetchedAt: acctRes.fetchedAt,
      error: 'Mint account not found on Solana mainnet',
    };
  }

  const parsed = val.data?.parsed;
  const info = parsed?.info || {};
  const ownerProgram = val.owner || '';
  const isToken2022 = ownerProgram === TOKEN_2022_PROGRAM_ID;
  const decimals = Number(info.decimals ?? 0);
  const rawSupply = BigInt(info.supply || '0');
  const uiSupply = decimals > 0 ? Number(rawSupply) / Math.pow(10, decimals) : Number(rawSupply);

  let largestAccounts = [];
  let top1Pct = null;
  let top5Pct = null;
  let top10Pct = null;
  let largestEndpoint = null;
  let largestFetchedAt = null;
  let largestError = null;

  // WSOL native wrapping mint is not meaningful for holder concentration
  if (includeLargestAccounts && mint !== WSOL_MINT && rawSupply > 0n) {
    try {
      const largeRes = await solanaRpc('getTokenLargestAccounts', [mint], 60000);
      largestEndpoint = largeRes.endpoint;
      largestFetchedAt = largeRes.fetchedAt;
      const list = largeRes.data?.value || [];
      largestAccounts = list.slice(0, 10).map((acc) => {
        const amt = BigInt(acc.amount || '0');
        const pct = Number((amt * 10000n) / rawSupply) / 100;
        return {
          address: acc.address,
          uiAmount: acc.uiAmount ?? Number(amt) / Math.pow(10, decimals),
          pctOfSupply: pct,
        };
      });
      top1Pct = largestAccounts[0]?.pctOfSupply ?? 0;
      top5Pct = Number(largestAccounts.slice(0, 5).reduce((s, a) => s + a.pctOfSupply, 0).toFixed(2));
      top10Pct = Number(largestAccounts.slice(0, 10).reduce((s, a) => s + a.pctOfSupply, 0).toFixed(2));
    } catch (err) {
      largestError = err.message;
    }
  }

  return {
    found: true,
    mint,
    isWrappedSol: mint === WSOL_MINT,
    ownerProgram,
    tokenStandard: isToken2022 ? 'Token-2022' : (ownerProgram === SPL_TOKEN_PROGRAM_ID ? 'SPL Token' : ownerProgram),
    decimals,
    supplyRaw: rawSupply.toString(),
    supplyUi: uiSupply,
    isInitialized: Boolean(info.isInitialized),
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    mintAuthorityRevoked: info.mintAuthority === null || info.mintAuthority === undefined,
    freezeAuthorityRevoked: info.freezeAuthority === null || info.freezeAuthority === undefined,
    extensions: Array.isArray(info.extensions) ? info.extensions.map((e) => e.extension) : [],
    topHolders: largestAccounts,
    top1Pct,
    top5Pct,
    top10Pct,
    largestEndpoint,
    largestFetchedAt,
    largestError,
    endpoint: acctRes.endpoint,
    fetchedAt: acctRes.fetchedAt,
  };
}

/**
 * Scan any Solana mainnet wallet address for native SOL + SPL / Token-2022 balances.
 */
export async function getWalletHoldings(walletAddress) {
  const [balRes, splRes, tok22Res] = await Promise.all([
    solanaRpc('getBalance', [walletAddress], 20000),
    solanaRpc('getTokenAccountsByOwner', [walletAddress, { programId: SPL_TOKEN_PROGRAM_ID }, { encoding: 'jsonParsed' }], 25000),
    solanaRpc('getTokenAccountsByOwner', [walletAddress, { programId: TOKEN_2022_PROGRAM_ID }, { encoding: 'jsonParsed' }], 25000).catch(() => null),
  ]);

  const lamports = Number(balRes.data?.value ?? 0);
  const solBalance = lamports / 1e9;

  const byMint = new Map();
  const processAccounts = (res, standard) => {
    const accounts = res?.data?.value || [];
    for (const item of accounts) {
      const info = item?.account?.data?.parsed?.info;
      if (!info) continue;
      const amt = Number(info.tokenAmount?.uiAmount ?? 0);
      if (amt <= 0) continue;
      const mint = info.mint;
      const prev = byMint.get(mint);
      byMint.set(mint, {
        mint,
        uiAmount: (prev?.uiAmount || 0) + amt,
        decimals: Number(info.tokenAmount?.decimals ?? 0),
        standard,
      });
    }
  };

  processAccounts(splRes, 'SPL Token');
  if (tok22Res) processAccounts(tok22Res, 'Token-2022');

  return {
    walletAddress,
    solBalance,
    tokenAccounts: Array.from(byMint.values()),
    balanceEndpoint: balRes.endpoint,
    tokensEndpoint: splRes.endpoint,
    fetchedAt: balRes.fetchedAt,
  };
}

/**
 * Live Jupiter Swap Quote (Solana DEX Aggregator) — no API key required on lite-api.jup.ag.
 */
export async function getJupiterSwapQuote({ inputMint, outputMint, amountRaw, slippageBps = 50 }) {
  const url = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(String(amountRaw))}&slippageBps=${Number(slippageBps)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const msg = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`Jupiter Quote HTTP ${res.status}: ${msg}`);
    }
    const data = await res.json();
    const routeLabels = (data.routePlan || [])
      .map((step) => step?.swapInfo?.label)
      .filter(Boolean);
    return {
      ok: true,
      endpoint: url,
      fetchedAt: new Date().toISOString(),
      inputMint: data.inputMint,
      outputMint: data.outputMint,
      inAmount: data.inAmount,
      outAmount: data.outAmount,
      priceImpactPct: Number(data.priceImpactPct ?? 0),
      slippageBps: Number(data.slippageBps ?? slippageBps),
      routeLabels: Array.from(new Set(routeLabels)),
      raw: data,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      endpoint: url,
      fetchedAt: new Date().toISOString(),
      error: err.message,
    };
  }
}
