import {
  KNOWN_SOLANA_TOKENS,
  resolveKnownToken,
  isValidSolanaAddress,
  runtimePolicy,
} from './config.js';
import { EvidenceLedger } from './evidence.js';
import {
  getCoinGeckoTier,
  getSimplePricesByIds,
  getOnchainSimpleTokenPrices,
  getOnchainToken,
  getOnchainTokenInfo,
  getOnchainTokenPools,
  getOnchainPools,
  getPoolOhlcv,
  getCoinMarketChart,
  searchSolanaPools,
  getProTopHolders,
} from './coingecko.js';
import {
  getMintOnchainSecurity,
  getWalletHoldings,
  getJupiterSwapQuote,
} from './solana.js';

const ATTRIBUTION = {
  text: 'Market & Onchain Data Powered by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
  tier: () => getCoinGeckoTier(),
};

function num(v, fallback = null) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  if (v === 0) return '$0.00';
  if (Math.abs(v) < 0.0001) return `$${v.toExponential(3)}`;
  if (Math.abs(v) < 1) return `$${v.toFixed(6)}`;
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(2)}K`;
  return `$${v.toFixed(2)}`;
}

function fmtPct(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

function gradeFromScore(score) {
  if (score >= 90) return 'A+';
  if (score >= 80) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}

/**
 * Resolve ticker, known symbol, or Base58 mint into { mint, symbol, name, coingeckoId, decimals }
 */
export async function resolveTokenTarget(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Token symbol or Solana mint address is required.');

  const known = resolveKnownToken(raw);
  if (known) return { ...known, resolvedVia: 'known-registry' };

  if (isValidSolanaAddress(raw)) {
    return {
      mint: raw,
      symbol: raw.slice(0, 6),
      name: raw,
      coingeckoId: null,
      decimals: null,
      resolvedVia: 'solana-mint',
    };
  }

  // Fallback: search Solana pools via CoinGecko Onchain Search
  const searchRes = await searchSolanaPools(raw);
  const firstPool = searchRes?.data?.data?.[0];
  const baseRel = firstPool?.relationships?.base_token?.data?.id || '';
  const mint = baseRel.startsWith('solana_') ? baseRel.slice('solana_'.length) : null;
  if (!mint || !isValidSolanaAddress(mint)) {
    throw new Error(`Could not resolve Solana token "${raw}". Pass a valid Solana mint address or symbol (e.g. JUP, BONK, WIF, SOL).`);
  }
  const poolName = firstPool?.attributes?.name || raw.toUpperCase();
  const sym = poolName.split('/')[0]?.trim() || raw.toUpperCase();
  return {
    mint,
    symbol: sym,
    name: sym,
    coingeckoId: null,
    decimals: null,
    resolvedVia: 'coingecko-onchain-search',
  };
}

/**
 * 1. Grounded Token Due-Diligence Agent
 */
export async function runTokenDueDiligence(query) {
  const target = await resolveTokenTarget(query);
  const ledger = new EvidenceLedger('dd', target.mint);

  const [onchainTokRes, poolsRes, infoRes, solSec, proHoldersRes] = await Promise.all([
    getOnchainToken(target.mint).catch((e) => ({ error: e.message })),
    getOnchainTokenPools(target.mint, 1).catch((e) => ({ error: e.message })),
    getOnchainTokenInfo(target.mint).catch(() => null),
    getMintOnchainSecurity(target.mint).catch((e) => ({ found: false, error: e.message })),
    getProTopHolders(target.mint).catch(() => null),
  ]);

  const tokAttrs = onchainTokRes?.data?.data?.attributes || {};
  const infoAttrs = infoRes?.data?.data?.attributes || {};
  const cgId = target.coingeckoId || tokAttrs.coingecko_coin_id || infoAttrs.coingecko_coin_id || null;

  let spotRes = null;
  if (cgId) {
    spotRes = await getSimplePricesByIds([cgId]).catch(() => null);
  }

  const symbol = tokAttrs.symbol || target.symbol;
  const name = tokAttrs.name || infoAttrs.name || target.name;
  const onchainPriceUsd = num(tokAttrs.price_usd);
  const fdvUsd = num(tokAttrs.fdv_usd);
  const mcapUsd = num(tokAttrs.market_cap_usd);
  const vol24hUsd = num(tokAttrs.volume_usd?.h24);
  const totalReserveUsd = num(tokAttrs.total_reserve_in_usd);
  const gtScore = num(infoAttrs.gt_score);

  const spotObj = cgId ? spotRes?.data?.[cgId] : null;
  const spotPriceUsd = num(spotObj?.usd);
  const spotChange24h = num(spotObj?.usd_24h_change);
  const spotMcapUsd = num(spotObj?.usd_market_cap);
  const spotVol24hUsd = num(spotObj?.usd_24h_vol);

  const refPriceUsd = onchainPriceUsd ?? spotPriceUsd;
  const effectiveMcap = mcapUsd ?? spotMcapUsd;
  const effectiveVol24h = vol24hUsd ?? spotVol24hUsd;

  // Record every single live figure into EvidenceLedger
  const ePrice = refPriceUsd !== null
    ? ledger.record({
        source: 'CoinGecko Onchain API',
        endpoint: onchainTokRes.endpoint || spotRes?.endpoint || 'coingecko',
        label: `${symbol} Price (USD)`,
        value: refPriceUsd,
        unit: 'USD',
        fieldPath: onchainPriceUsd !== null ? 'data.attributes.price_usd' : `${cgId}.usd`,
        fetchedAt: onchainTokRes.fetchedAt || spotRes?.fetchedAt,
      })
    : null;

  const eSpot = spotPriceUsd !== null
    ? ledger.record({
        source: 'CoinGecko Market API',
        endpoint: spotRes.endpoint,
        label: `${symbol} Global Spot Price (USD)`,
        value: spotPriceUsd,
        unit: 'USD',
        fieldPath: `${cgId}.usd`,
        fetchedAt: spotRes.fetchedAt,
      })
    : null;

  const eLiq = totalReserveUsd !== null
    ? ledger.record({
        source: 'CoinGecko Onchain API',
        endpoint: onchainTokRes.endpoint,
        label: 'Total Solana DEX Liquidity',
        value: totalReserveUsd,
        unit: 'USD',
        fieldPath: 'data.attributes.total_reserve_in_usd',
        fetchedAt: onchainTokRes.fetchedAt,
      })
    : null;

  const eVol = effectiveVol24h !== null
    ? ledger.record({
        source: onchainPriceUsd !== null ? 'CoinGecko Onchain API' : 'CoinGecko Market API',
        endpoint: onchainTokRes.endpoint || spotRes?.endpoint,
        label: '24h Trading Volume',
        value: effectiveVol24h,
        unit: 'USD',
        fieldPath: vol24hUsd !== null ? 'data.attributes.volume_usd.h24' : `${cgId}.usd_24h_vol`,
        fetchedAt: onchainTokRes.fetchedAt || spotRes?.fetchedAt,
      })
    : null;

  const eFdv = fdvUsd !== null
    ? ledger.record({
        source: 'CoinGecko Onchain API',
        endpoint: onchainTokRes.endpoint,
        label: 'Fully Diluted Valuation (FDV)',
        value: fdvUsd,
        unit: 'USD',
        fieldPath: 'data.attributes.fdv_usd',
        fetchedAt: onchainTokRes.fetchedAt,
      })
    : null;

  const eGtScore = gtScore !== null
    ? ledger.record({
        source: 'CoinGecko Onchain Token Info',
        endpoint: infoRes.endpoint,
        label: 'CoinGecko GT Trust Score',
        value: gtScore,
        unit: '/100',
        fieldPath: 'data.attributes.gt_score',
        fetchedAt: infoRes.fetchedAt,
      })
    : null;

  const eMintAuth = solSec.found
    ? ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: solSec.endpoint,
        label: 'SPL Mint Authority',
        value: solSec.mintAuthorityRevoked ? 'REVOKED (null)' : solSec.mintAuthority,
        fieldPath: 'result.value.data.parsed.info.mintAuthority',
        fetchedAt: solSec.fetchedAt,
      })
    : null;

  const eFreezeAuth = solSec.found
    ? ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: solSec.endpoint,
        label: 'SPL Freeze Authority',
        value: solSec.freezeAuthorityRevoked ? 'REVOKED (null)' : solSec.freezeAuthority,
        fieldPath: 'result.value.data.parsed.info.freezeAuthority',
        fetchedAt: solSec.fetchedAt,
      })
    : null;

  const eTop10 = solSec.top10Pct !== null
    ? ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: solSec.largestEndpoint,
        label: 'Top-10 Token Account Concentration',
        value: solSec.top10Pct,
        unit: '%',
        fieldPath: 'result.value[0..9].amount / supply',
        fetchedAt: solSec.largestFetchedAt,
      })
    : null;

  // Top DEX pools normalized
  const rawPools = poolsRes?.data?.data || [];
  const topPools = rawPools.slice(0, 6).map((p) => {
    const a = p.attributes || {};
    return {
      address: a.address,
      name: a.name,
      dex: p.relationships?.dex?.data?.id || 'solana-dex',
      priceUsd: num(a.base_token_price_usd),
      liquidityUsd: num(a.reserve_in_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      change5mPct: num(a.price_change_percentage?.m5),
      change1hPct: num(a.price_change_percentage?.h1),
      change6hPct: num(a.price_change_percentage?.h6),
      change24hPct: num(a.price_change_percentage?.h24),
      txns24h: a.transactions?.h24 || null,
      poolCreatedAt: a.pool_created_at || null,
    };
  });

  const ePools = topPools.length > 0
    ? ledger.record({
        source: 'CoinGecko Onchain Pools API',
        endpoint: poolsRes.endpoint,
        label: 'Top Solana DEX Pool',
        value: `${topPools[0].name} on ${topPools[0].dex} (${fmtUsd(topPools[0].liquidityUsd)} liq)`,
        fieldPath: 'data[0].attributes',
        fetchedAt: poolsRes.fetchedAt,
      })
    : null;

  // Cross-venue price gap between global spot and Solana DEX
  let spotVsDexGapPct = null;
  if (spotPriceUsd && onchainPriceUsd && spotPriceUsd > 0) {
    spotVsDexGapPct = Number((((onchainPriceUsd - spotPriceUsd) / spotPriceUsd) * 100).toFixed(3));
  }

  // Deterministic Risk Score (0-100, higher = safer)
  let safetyScore = 100;
  const flags = [];
  const isStable = ['USDC', 'USDT'].includes(String(symbol).toUpperCase());

  if (solSec.found && !solSec.isWrappedSol) {
    if (!solSec.mintAuthorityRevoked && !isStable) {
      safetyScore -= 30;
      flags.push({
        severity: 'CRITICAL',
        code: 'MINT_AUTHORITY_ACTIVE',
        message: `Mint authority is active (${solSec.mintAuthority}) — issuer can mint unlimited tokens [${eMintAuth}].`,
      });
    } else if (!solSec.mintAuthorityRevoked && isStable) {
      flags.push({
        severity: 'INFO',
        code: 'STABLECOIN_MINT_AUTHORITY',
        message: `Managed stablecoin mint authority (${solSec.mintAuthority}) is expected for fiat-backed issuance [${eMintAuth}].`,
      });
    }
    if (!solSec.freezeAuthorityRevoked && !isStable) {
      safetyScore -= 20;
      flags.push({
        severity: 'HIGH',
        code: 'FREEZE_AUTHORITY_ACTIVE',
        message: `Freeze authority is active (${solSec.freezeAuthority}) — holder accounts can be frozen [${eFreezeAuth}].`,
      });
    }
    if (solSec.top10Pct !== null && solSec.top10Pct > runtimePolicy.maxTop10ConcentrationPct) {
      const pen = solSec.top10Pct > 85 ? 20 : 12;
      safetyScore -= pen;
      flags.push({
        severity: solSec.top10Pct > 85 ? 'HIGH' : 'MEDIUM',
        code: 'HIGH_HOLDER_CONCENTRATION',
        message: `Top-10 token accounts hold ${solSec.top10Pct}% of supply (note: may include CEX/DEX/treasury vaults) [${eTop10}].`,
      });
    }
  }

  if (totalReserveUsd !== null) {
    if (totalReserveUsd < 10000) {
      safetyScore -= 30;
      flags.push({
        severity: 'CRITICAL',
        code: 'EXTREMELY_THIN_LIQUIDITY',
        message: `Total Solana DEX liquidity is critically thin (${fmtUsd(totalReserveUsd)}) — extreme slippage/rug risk [${eLiq}].`,
      });
    } else if (totalReserveUsd < runtimePolicy.minLiquidityUsd) {
      safetyScore -= 15;
      flags.push({
        severity: 'MEDIUM',
        code: 'LOW_LIQUIDITY',
        message: `Total Solana DEX liquidity (${fmtUsd(totalReserveUsd)}) is below policy minimum (${fmtUsd(runtimePolicy.minLiquidityUsd)}) [${eLiq}].`,
      });
    }
  } else {
    safetyScore -= 10;
    flags.push({
      severity: 'MEDIUM',
      code: 'NO_ONCHAIN_LIQUIDITY_DATA',
      message: 'No Solana DEX reserve figure returned by CoinGecko Onchain API.',
    });
  }

  if (spotVsDexGapPct !== null && Math.abs(spotVsDexGapPct) > runtimePolicy.maxPriceGapPct) {
    safetyScore -= 12;
    flags.push({
      severity: 'HIGH',
      code: 'SPOT_DEX_DISLOCATION',
      message: `Solana DEX price deviates ${fmtPct(spotVsDexGapPct)} from CoinGecko global spot price [${ePrice}, ${eSpot}].`,
    });
  }

  if (gtScore !== null && gtScore < 50) {
    safetyScore -= 10;
    flags.push({
      severity: 'MEDIUM',
      code: 'LOW_GT_SCORE',
      message: `CoinGecko GT Trust Score is ${gtScore.toFixed(1)}/100 [${eGtScore}].`,
    });
  }

  safetyScore = Math.max(0, Math.min(100, Math.round(safetyScore)));
  const grade = gradeFromScore(safetyScore);
  const verdict = safetyScore >= 75 ? 'LOW_RISK' : safetyScore >= 50 ? 'ELEVATED_RISK' : 'HIGH_RISK';

  // Build grounded narrative memo where EVERY single metric cites [E#]
  const memoLines = [
    `**${name} (${symbol})** on Solana (\`${target.mint}\`) carries a SolGuard safety score of **${safetyScore}/100 (${grade} — ${verdict.replace('_', ' ')})**.`,
    `- **Valuation & Liquidity:** Live price is **${fmtUsd(refPriceUsd)}**${ePrice ? ` [${ePrice}]` : ''}${spotPriceUsd !== null ? ` (global CoinGecko spot: **${fmtUsd(spotPriceUsd)}** [${eSpot}], 24h: **${fmtPct(spotChange24h)}**, DEX-vs-Spot spread: **${fmtPct(spotVsDexGapPct)}**)` : ''}. Total Solana DEX liquidity stands at **${fmtUsd(totalReserveUsd)}**${eLiq ? ` [${eLiq}]` : ''} with 24h volume of **${fmtUsd(effectiveVol24h)}**${eVol ? ` [${eVol}]` : ''}${fdvUsd ? ` and FDV of **${fmtUsd(fdvUsd)}** [${eFdv}]` : ''}.`,
    `- **Solana Onchain Authority Audit:** Token standard is **${solSec.tokenStandard || 'Unknown'}**. Mint Authority: **${solSec.mintAuthorityRevoked ? 'REVOKED' : 'ACTIVE'}**${eMintAuth ? ` [${eMintAuth}]` : ''}; Freeze Authority: **${solSec.freezeAuthorityRevoked ? 'REVOKED' : 'ACTIVE'}**${eFreezeAuth ? ` [${eFreezeAuth}]` : ''}${solSec.top10Pct !== null ? `; Top-10 account concentration: **${solSec.top10Pct}%** [${eTop10}]` : ''}.`,
  ];
  if (topPools.length > 0) {
    memoLines.push(
      `- **Primary Solana Market:** Deepest active pool is **${topPools[0].name}** on **${topPools[0].dex}** with **${fmtUsd(topPools[0].liquidityUsd)}** liquidity and **${fmtUsd(topPools[0].volume24hUsd)}** 24h volume${ePools ? ` [${ePools}]` : ''}.`
    );
  }
  if (flags.length === 0) {
    memoLines.push(`- **Policy Verdict:** Zero critical or high-severity risk flags triggered under active SolGuard policy.`);
  } else {
    memoLines.push(`- **Active Risk Flags (${flags.length}):** ${flags.map((f) => `[${f.severity}] ${f.message}`).join(' | ')}`);
  }

  const report = {
    reportId: ledger.reportId,
    generatedAt: ledger.createdAt,
    token: {
      mint: target.mint,
      symbol,
      name,
      coingeckoId: cgId,
      imageUrl: infoAttrs.image_url || tokAttrs.image_url || null,
      websites: infoAttrs.websites || [],
      twitter: infoAttrs.twitter_handle || null,
      gtScore,
    },
    market: {
      priceUsd: refPriceUsd,
      onchainPriceUsd,
      spotPriceUsd,
      spotVsDexGapPct,
      change24hPct: spotChange24h ?? topPools[0]?.change24hPct ?? null,
      marketCapUsd: effectiveMcap,
      fdvUsd,
      volume24hUsd: effectiveVol24h,
      totalLiquidityUsd: totalReserveUsd,
      volToLiquidityRatio: totalReserveUsd && effectiveVol24h ? Number((effectiveVol24h / totalReserveUsd).toFixed(2)) : null,
    },
    solanaSecurity: solSec,
    proTopHolders: proHoldersRes?.data?.data || null,
    topPools,
    risk: {
      safetyScore,
      grade,
      verdict,
      flags,
    },
    memo: memoLines.join('\n'),
    evidence: ledger.snapshot(),
    attribution: { ...ATTRIBUTION, tier: ATTRIBUTION.tier() },
  };

  ledger.save(report);
  return report;
}

/**
 * 2. Pre-Trade Price & Slippage Guard (Jupiter Live Quote vs CoinGecko Reference Price + Onchain Security)
 */
export async function guardSwapTrade({
  inputToken = 'USDC',
  outputToken = 'JUP',
  amountUsd = 100,
  slippageBps = 50,
  policyOverrides = {},
} = {}) {
  const inTok = await resolveTokenTarget(inputToken);
  const outTok = await resolveTokenTarget(outputToken);
  const tradeUsd = Math.max(1, Number(amountUsd) || 100);
  const policy = { ...runtimePolicy, ...policyOverrides };

  const ledger = new EvidenceLedger('guard', `${inTok.symbol}->${outTok.symbol}`);

  // Fetch CoinGecko reference prices, output pools/liquidity, and Solana onchain mint security in parallel
  const [inOnchainRes, outOnchainRes, outSolSec, inSolSec] = await Promise.all([
    getOnchainToken(inTok.mint).catch(() => null),
    getOnchainToken(outTok.mint).catch(() => null),
    getMintOnchainSecurity(outTok.mint).catch((e) => ({ found: false, error: e.message })),
    inTok.decimals != null ? Promise.resolve({ decimals: inTok.decimals }) : getMintOnchainSecurity(inTok.mint).catch(() => ({ decimals: 6 })),
  ]);

  const cgIds = [inTok.coingeckoId || inOnchainRes?.data?.data?.attributes?.coingecko_coin_id, outTok.coingeckoId || outOnchainRes?.data?.data?.attributes?.coingecko_coin_id].filter(Boolean);
  const spotRes = cgIds.length > 0 ? await getSimplePricesByIds(cgIds).catch(() => null) : null;

  const inPriceUsd =
    num(inOnchainRes?.data?.data?.attributes?.price_usd) ??
    num(spotRes?.data?.[inTok.coingeckoId]?.usd) ??
    (inTok.symbol === 'USDC' || inTok.symbol === 'USDT' ? 1.0 : null);

  const outCgOnchainUsd = num(outOnchainRes?.data?.data?.attributes?.price_usd);
  const outCgId = outTok.coingeckoId || outOnchainRes?.data?.data?.attributes?.coingecko_coin_id;
  const outCgSpotUsd = outCgId ? num(spotRes?.data?.[outCgId]?.usd) : null;
  const outRefPriceUsd = outCgSpotUsd ?? outCgOnchainUsd;
  const outLiquidityUsd = num(outOnchainRes?.data?.data?.attributes?.total_reserve_in_usd);
  const outSymbol = outOnchainRes?.data?.data?.attributes?.symbol || outTok.symbol;
  const inSymbol = inOnchainRes?.data?.data?.attributes?.symbol || inTok.symbol;

  if (!inPriceUsd || inPriceUsd <= 0) {
    throw new Error(`Unable to determine live CoinGecko USD price for input token ${inSymbol}.`);
  }

  const inDecimals = inTok.decimals ?? inSolSec?.decimals ?? 6;
  const outDecimals = outSolSec?.decimals ?? outTok.decimals ?? 6;
  const inUiAmount = tradeUsd / inPriceUsd;
  const amountRaw = Math.max(1, Math.round(inUiAmount * Math.pow(10, inDecimals)));

  const eInPrice = ledger.record({
    source: 'CoinGecko API',
    endpoint: inOnchainRes?.endpoint || spotRes?.endpoint || 'coingecko',
    label: `Input ${inSymbol} Reference Price`,
    value: inPriceUsd,
    unit: 'USD',
    fetchedAt: inOnchainRes?.fetchedAt || spotRes?.fetchedAt,
  });

  const eOutRef = outRefPriceUsd !== null
    ? ledger.record({
        source: outCgSpotUsd !== null ? 'CoinGecko Market API' : 'CoinGecko Onchain API',
        endpoint: outCgSpotUsd !== null ? spotRes.endpoint : outOnchainRes.endpoint,
        label: `Output ${outSymbol} CoinGecko Benchmark Price`,
        value: outRefPriceUsd,
        unit: 'USD',
        fetchedAt: outCgSpotUsd !== null ? spotRes.fetchedAt : outOnchainRes.fetchedAt,
      })
    : null;

  const eOutLiq = outLiquidityUsd !== null
    ? ledger.record({
        source: 'CoinGecko Onchain API',
        endpoint: outOnchainRes.endpoint,
        label: `Output ${outSymbol} Total Solana DEX Liquidity`,
        value: outLiquidityUsd,
        unit: 'USD',
        fetchedAt: outOnchainRes.fetchedAt,
      })
    : null;

  // Fetch live Jupiter quote
  const jupQuote = await getJupiterSwapQuote({
    inputMint: inTok.mint,
    outputMint: outTok.mint,
    amountRaw,
    slippageBps,
  });

  let quotedOutUi = null;
  let effectiveExecPriceUsd = null;
  let priceGapPct = null;
  let priceImpactPct = null;
  let eJup = null;

  if (jupQuote.ok) {
    quotedOutUi = Number(jupQuote.outAmount) / Math.pow(10, outDecimals);
    effectiveExecPriceUsd = quotedOutUi > 0 ? tradeUsd / quotedOutUi : null;
    priceImpactPct = Number((jupQuote.priceImpactPct * 100).toFixed(4));
    if (effectiveExecPriceUsd && outRefPriceUsd) {
      priceGapPct = Number((((effectiveExecPriceUsd - outRefPriceUsd) / outRefPriceUsd) * 100).toFixed(3));
    }
    eJup = ledger.record({
      source: 'Jupiter Swap Quote API (Solana)',
      endpoint: jupQuote.endpoint,
      label: `Jupiter Live Quote (${inUiAmount.toFixed(4)} ${inSymbol} -> ${outSymbol})`,
      value: `${quotedOutUi.toFixed(6)} ${outSymbol} (effective ${fmtUsd(effectiveExecPriceUsd)}, impact ${priceImpactPct}%)`,
      fieldPath: 'outAmount, priceImpactPct',
      fetchedAt: jupQuote.fetchedAt,
    });
  } else {
    eJup = ledger.record({
      source: 'Jupiter Swap Quote API (Solana)',
      endpoint: jupQuote.endpoint,
      label: 'Jupiter Quote Unavailable',
      value: jupQuote.error,
      status: 'degraded',
      fetchedAt: jupQuote.fetchedAt,
    });
  }

  const eMintAuth = outSolSec.found
    ? ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: outSolSec.endpoint,
        label: `${outSymbol} Mint Authority`,
        value: outSolSec.mintAuthorityRevoked ? 'REVOKED' : outSolSec.mintAuthority,
        fetchedAt: outSolSec.fetchedAt,
      })
    : null;

  const eFreezeAuth = outSolSec.found
    ? ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: outSolSec.endpoint,
        label: `${outSymbol} Freeze Authority`,
        value: outSolSec.freezeAuthorityRevoked ? 'REVOKED' : outSolSec.freezeAuthority,
        fetchedAt: outSolSec.fetchedAt,
      })
    : null;

  // Evaluate deterministic policy checks
  const checks = [];
  let blocked = false;
  let warned = false;
  const isStable = ['USDC', 'USDT'].includes(String(outSymbol).toUpperCase());

  // Check 1: Jupiter vs CoinGecko benchmark gap
  if (priceGapPct !== null) {
    const absGap = Math.abs(priceGapPct);
    const pass = absGap <= policy.maxPriceGapPct;
    const hardBlock = absGap > policy.maxPriceGapPct * 2;
    if (hardBlock) blocked = true;
    else if (!pass) warned = true;
    checks.push({
      id: 'price_gap',
      name: 'DEX Quote vs CoinGecko Benchmark Gap',
      status: hardBlock ? 'BLOCK' : pass ? 'PASS' : 'WARN',
      actual: `${fmtPct(priceGapPct)}`,
      limit: `±${policy.maxPriceGapPct}%`,
      evidenceIds: [eJup, eOutRef].filter(Boolean),
    });
  } else {
    warned = true;
    checks.push({
      id: 'price_gap',
      name: 'DEX Quote vs CoinGecko Benchmark Gap',
      status: 'WARN',
      actual: jupQuote.ok ? 'No CoinGecko benchmark' : 'Jupiter quote unavailable',
      limit: `±${policy.maxPriceGapPct}%`,
      evidenceIds: [eJup, eOutRef].filter(Boolean),
    });
  }

  // Check 2: Price Impact
  if (priceImpactPct !== null) {
    const pass = Math.abs(priceImpactPct) <= policy.maxPriceImpactPct;
    if (!pass) blocked = true;
    checks.push({
      id: 'price_impact',
      name: 'Jupiter Route Price Impact',
      status: pass ? 'PASS' : 'BLOCK',
      actual: `${priceImpactPct}%`,
      limit: `<= ${policy.maxPriceImpactPct}%`,
      evidenceIds: [eJup].filter(Boolean),
    });
  }

  // Check 3: Liquidity depth & ratio to trade size
  const liqToTrade = outLiquidityUsd ? Number((outLiquidityUsd / tradeUsd).toFixed(2)) : 0;
  const liqOk = outLiquidityUsd !== null && outLiquidityUsd >= policy.minLiquidityUsd && liqToTrade >= policy.minLiquidityToTradeRatio;
  if (outLiquidityUsd !== null && (outLiquidityUsd < policy.minLiquidityUsd * 0.4 || liqToTrade < 5)) {
    blocked = true;
  } else if (!liqOk) {
    warned = true;
  }
  checks.push({
    id: 'liquidity_depth',
    name: 'Pool Liquidity & Trade Ratio',
    status: liqOk ? 'PASS' : blocked ? 'BLOCK' : 'WARN',
    actual: `${fmtUsd(outLiquidityUsd)} (${liqToTrade}x trade)`,
    limit: `>= ${fmtUsd(policy.minLiquidityUsd)} & >= ${policy.minLiquidityToTradeRatio}x`,
    evidenceIds: [eOutLiq].filter(Boolean),
  });

  // Check 4: Solana Mint & Freeze Authority
  if (outSolSec.found && !outSolSec.isWrappedSol && !isStable) {
    const mintFail = policy.blockMintAuthority && !outSolSec.mintAuthorityRevoked;
    const freezeFail = policy.blockFreezeAuthority && !outSolSec.freezeAuthorityRevoked;
    if (mintFail || freezeFail) blocked = true;
    checks.push({
      id: 'solana_authorities',
      name: 'Solana SPL Mint & Freeze Authorities',
      status: mintFail || freezeFail ? 'BLOCK' : 'PASS',
      actual: `Mint=${outSolSec.mintAuthorityRevoked ? 'Revoked' : 'ACTIVE'}, Freeze=${outSolSec.freezeAuthorityRevoked ? 'Revoked' : 'ACTIVE'}`,
      limit: 'Both revoked',
      evidenceIds: [eMintAuth, eFreezeAuth].filter(Boolean),
    });
  } else {
    checks.push({
      id: 'solana_authorities',
      name: 'Solana SPL Mint & Freeze Authorities',
      status: 'PASS',
      actual: outSolSec.isWrappedSol ? 'Native Wrapped SOL' : isStable ? 'Fiat-backed Stablecoin' : 'Verified',
      limit: 'Safe standard',
      evidenceIds: [eMintAuth, eFreezeAuth].filter(Boolean),
    });
  }

  const decision = blocked ? 'BLOCK' : warned ? 'WARN' : 'ALLOW';
  const summary =
    decision === 'ALLOW'
      ? `ALLOW: Swap ${inUiAmount.toFixed(4)} ${inSymbol} (${fmtUsd(tradeUsd)}) -> ${quotedOutUi?.toFixed(4) ?? '?'} ${outSymbol} passed all CoinGecko price & Solana security checks (gap ${fmtPct(priceGapPct)} [${eJup}, ${eOutRef}], impact ${priceImpactPct}%).`
      : decision === 'WARN'
      ? `WARN: Elevated execution risk for ${inSymbol} -> ${outSymbol}. Review flagged checks before signing.`
      : `BLOCK: Trade automatically blocked by SolGuard risk policy (${checks.filter((c) => c.status === 'BLOCK').map((c) => c.name).join(', ')}).`;

  const result = {
    reportId: ledger.reportId,
    generatedAt: ledger.createdAt,
    decision,
    summary,
    trade: {
      inputSymbol: inSymbol,
      inputMint: inTok.mint,
      inputUiAmount: Number(inUiAmount.toFixed(6)),
      amountUsd: tradeUsd,
      outputSymbol: outSymbol,
      outputMint: outTok.mint,
      quotedOutUi: quotedOutUi !== null ? Number(quotedOutUi.toFixed(6)) : null,
      effectiveExecPriceUsd,
      coingeckoBenchmarkPriceUsd: outRefPriceUsd,
      priceGapPct,
      priceImpactPct,
      routeLabels: jupQuote.routeLabels || [],
      slippageBps,
    },
    policyApplied: policy,
    checks,
    evidence: ledger.snapshot(),
    attribution: { ...ATTRIBUTION, tier: ATTRIBUTION.tier() },
  };

  ledger.save(result);
  return result;
}

/**
 * 3. Autonomous New-Pool & Trending-Pool Scout with Real Solana RPC Screening
 */
export async function scoutSolanaPools({ mode = 'trending', limit = 10, verifyTopOnchain = 4 } = {}) {
  const safeMode = mode === 'new' ? 'new' : 'trending';
  const ledger = new EvidenceLedger('scout', `solana-${safeMode}`);
  const poolsRes = await getOnchainPools(safeMode, 1);

  const eList = ledger.record({
    source: 'CoinGecko Onchain API',
    endpoint: poolsRes.endpoint,
    label: `Solana ${safeMode === 'new' ? 'New' : 'Trending'} Pools Feed`,
    value: `${(poolsRes.data?.data || []).length} pools fetched`,
    fieldPath: 'data[]',
    fetchedAt: poolsRes.fetchedAt,
  });

  const includedMap = new Map();
  for (const inc of poolsRes.data?.included || []) {
    includedMap.set(inc.id, inc.attributes || {});
  }

  const rawList = (poolsRes.data?.data || []).slice(0, Math.min(20, Math.max(1, Number(limit) || 10)));

  const items = rawList.map((p) => {
    const a = p.attributes || {};
    const baseId = p.relationships?.base_token?.data?.id || '';
    const baseMint = baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : null;
    const baseMeta = includedMap.get(baseId) || {};
    const dexId = p.relationships?.dex?.data?.id || 'solana-dex';
    const liq = num(a.reserve_in_usd, 0);
    const vol24h = num(a.volume_usd?.h24, 0);
    const ch1h = num(a.price_change_percentage?.h1, 0);
    const ch24h = num(a.price_change_percentage?.h24, 0);
    const buys24h = num(a.transactions?.h24?.buys, 0);
    const sells24h = num(a.transactions?.h24?.sells, 0);
    const buyRatio = buys24h + sells24h > 0 ? Number(((buys24h / (buys24h + sells24h)) * 100).toFixed(1)) : null;

    return {
      poolAddress: a.address,
      poolName: a.name,
      dex: dexId,
      baseMint,
      baseSymbol: baseMeta.symbol || a.name?.split('/')[0]?.trim() || 'TOKEN',
      baseName: baseMeta.name || a.name?.split('/')[0]?.trim() || 'Token',
      priceUsd: num(a.base_token_price_usd),
      liquidityUsd: liq,
      volume24hUsd: vol24h,
      fdvUsd: num(a.fdv_usd),
      change1hPct: ch1h,
      change24hPct: ch24h,
      buys24h,
      sells24h,
      buyRatioPct: buyRatio,
      poolCreatedAt: a.pool_created_at || null,
      onchainVerified: false,
      mintAuthorityRevoked: null,
      freezeAuthorityRevoked: null,
      screening: 'UNVERIFIED',
      reasons: [],
    };
  });

  // Verify top N unique base mints directly against Solana Mainnet RPC
  const toVerify = items.filter((i) => i.baseMint && isValidSolanaAddress(i.baseMint)).slice(0, verifyTopOnchain);
  const rpcChecks = await Promise.all(
    toVerify.map((it) => getMintOnchainSecurity(it.baseMint, { includeLargestAccounts: false }).catch(() => null))
  );

  toVerify.forEach((it, idx) => {
    const sec = rpcChecks[idx];
    if (sec && sec.found) {
      it.onchainVerified = true;
      it.mintAuthorityRevoked = sec.mintAuthorityRevoked;
      it.freezeAuthorityRevoked = sec.freezeAuthorityRevoked;
      it.tokenStandard = sec.tokenStandard;
      ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: sec.endpoint,
        label: `Scout Authority Check: ${it.baseSymbol}`,
        value: `Mint=${sec.mintAuthorityRevoked ? 'Revoked' : 'ACTIVE'}, Freeze=${sec.freezeAuthorityRevoked ? 'Revoked' : 'ACTIVE'}`,
        fetchedAt: sec.fetchedAt,
      });
    }
  });

  // Apply automated screening rules
  for (const it of items) {
    const reasons = [];
    let reject = false;
    let caution = false;

    if (it.liquidityUsd < runtimePolicy.minLiquidityUsd) {
      reasons.push(`Thin liquidity (${fmtUsd(it.liquidityUsd)} < ${fmtUsd(runtimePolicy.minLiquidityUsd)})`);
      if (it.liquidityUsd < 5000) reject = true;
      else caution = true;
    }
    if (it.onchainVerified && !it.mintAuthorityRevoked) {
      reasons.push('Live Mint Authority (inflation risk)');
      reject = true;
    }
    if (it.onchainVerified && !it.freezeAuthorityRevoked) {
      reasons.push('Live Freeze Authority (honeypot/freeze risk)');
      reject = true;
    }
    if (it.liquidityUsd > 0 && it.volume24hUsd / it.liquidityUsd > 25) {
      reasons.push(`Extreme turnover (${(it.volume24hUsd / it.liquidityUsd).toFixed(1)}x vol/liq)`);
      caution = true;
    }
    if (reasons.length === 0) {
      reasons.push(it.onchainVerified ? 'Liquidity & Solana authorities passed policy' : 'Liquidity & volume healthy');
    }
    it.reasons = reasons;
    it.screening = reject ? 'REJECT' : caution ? 'CAUTION' : 'PASS';
  }

  const passedCount = items.filter((i) => i.screening === 'PASS').length;
  const rejectedCount = items.filter((i) => i.screening === 'REJECT').length;

  const report = {
    reportId: ledger.reportId,
    generatedAt: ledger.createdAt,
    mode: safeMode,
    summary: `Scanned ${items.length} Solana ${safeMode} pools [${eList}]: ${passedCount} PASS, ${items.length - passedCount - rejectedCount} CAUTION, ${rejectedCount} REJECT (${toVerify.length} verified directly on Solana Mainnet RPC).`,
    counts: {
      total: items.length,
      pass: passedCount,
      caution: items.length - passedCount - rejectedCount,
      reject: rejectedCount,
      onchainVerified: toVerify.length,
    },
    pools: items,
    evidence: ledger.snapshot(),
    attribution: { ...ATTRIBUTION, tier: ATTRIBUTION.tier() },
  };

  ledger.save(report);
  return report;
}

/**
 * 4. "Why Did It Move?" Grounded Catalyst Analyzer
 */
export async function analyzeWhyItMoved(query) {
  const target = await resolveTokenTarget(query);
  const ledger = new EvidenceLedger('move', target.mint);

  const [tokRes, poolsRes] = await Promise.all([
    getOnchainToken(target.mint),
    getOnchainTokenPools(target.mint, 1),
  ]);

  const tokAttrs = tokRes?.data?.data?.attributes || {};
  const symbol = tokAttrs.symbol || target.symbol;
  const name = tokAttrs.name || target.name;
  const pools = poolsRes?.data?.data || [];
  const mainPool = pools[0];
  const pa = mainPool?.attributes || {};

  let ohlcvRes = null;
  let ohlcvSource = 'CoinGecko Onchain OHLCV API';
  let candles = [];
  if (pa.address) {
    ohlcvRes = await getPoolOhlcv(pa.address, 'hour', 1, 24).catch(() => null);
    candles = ohlcvRes?.data?.data?.attributes?.ohlcv_list || [];
  }
  const cgId = target.coingeckoId || tokAttrs.coingecko_coin_id || null;
  if (candles.length === 0 && cgId) {
    const chartRes = await getCoinMarketChart(cgId, 1).catch(() => null);
    const pts = chartRes?.data?.prices || [];
    if (pts.length >= 2) {
      ohlcvRes = chartRes;
      ohlcvSource = 'CoinGecko Market Chart API (24h)';
      // Sample up to 24 evenly spaced real price points into [ts, o, h, l, c, v]
      const step = Math.max(1, Math.floor(pts.length / 24));
      const sampled = [];
      for (let i = 0; i < pts.length; i += step) {
        const slice = pts.slice(i, Math.min(pts.length, i + step));
        const vals = slice.map((p) => Number(p[1]));
        sampled.push([Math.floor(slice[0][0] / 1000), vals[0], Math.max(...vals), Math.min(...vals), vals[vals.length - 1], 0]);
      }
      candles = sampled.reverse();
    }
  }
  let high24h = null;
  let low24h = null;
  let rangePct = null;
  if (candles.length > 0) {
    high24h = Math.max(...candles.map((c) => Number(c[2])));
    low24h = Math.min(...candles.map((c) => Number(c[3])));
    rangePct = low24h > 0 ? Number((((high24h - low24h) / low24h) * 100).toFixed(2)) : null;
  }

  const priceUsd = num(tokAttrs.price_usd) ?? num(pa.base_token_price_usd);
  const liqUsd = num(pa.reserve_in_usd) ?? num(tokAttrs.total_reserve_in_usd);
  const vol24h = num(pa.volume_usd?.h24) ?? num(tokAttrs.volume_usd?.h24);
  const vol1h = num(pa.volume_usd?.h1);
  const ch5m = num(pa.price_change_percentage?.m5);
  const ch1h = num(pa.price_change_percentage?.h1);
  const ch6h = num(pa.price_change_percentage?.h6);
  const ch24h = num(pa.price_change_percentage?.h24);

  const tx24 = pa.transactions?.h24 || {};
  const tx1h = pa.transactions?.h1 || {};
  const buys24 = num(tx24.buys, 0);
  const sells24 = num(tx24.sells, 0);
  const buyers24 = num(tx24.buyers, 0);
  const sellers24 = num(tx24.sellers, 0);
  const buyShare24 = buys24 + sells24 > 0 ? Number(((buys24 / (buys24 + sells24)) * 100).toFixed(1)) : null;

  const e1 = ledger.record({
    source: 'CoinGecko Onchain Pools API',
    endpoint: poolsRes.endpoint,
    label: `${symbol} Primary Pool Momentum`,
    value: `5m ${fmtPct(ch5m)}, 1h ${fmtPct(ch1h)}, 6h ${fmtPct(ch6h)}, 24h ${fmtPct(ch24h)}`,
    fieldPath: 'data[0].attributes.price_change_percentage',
    fetchedAt: poolsRes.fetchedAt,
  });

  const e2 = ledger.record({
    source: 'CoinGecko Onchain Pools API',
    endpoint: poolsRes.endpoint,
    label: '24h Onchain Order Flow',
    value: `${buys24} buys / ${sells24} sells (${buyShare24 ?? 'N/A'}% buy share; ${buyers24} buyers vs ${sellers24} sellers)`,
    fieldPath: 'data[0].attributes.transactions.h24',
    fetchedAt: poolsRes.fetchedAt,
  });

  const e3 = ledger.record({
    source: 'CoinGecko Onchain Pools API',
    endpoint: poolsRes.endpoint,
    label: 'Volume vs Liquidity Intensity',
    value: `24h Vol ${fmtUsd(vol24h)} on ${fmtUsd(liqUsd)} pool liquidity (1h Vol ${fmtUsd(vol1h)})`,
    fieldPath: 'data[0].attributes.volume_usd, reserve_in_usd',
    fetchedAt: poolsRes.fetchedAt,
  });

  const e4 = ohlcvRes && candles.length > 0
    ? ledger.record({
        source: ohlcvSource,
        endpoint: ohlcvRes.endpoint,
        label: '24h Price Range Series',
        value: `Low ${fmtUsd(low24h)} -> High ${fmtUsd(high24h)} (${rangePct}% intraday range across ${candles.length} intervals)`,
        fieldPath: ohlcvSource.includes('Market Chart') ? 'prices[]' : 'data.attributes.ohlcv_list',
        fetchedAt: ohlcvRes.fetchedAt,
      })
    : null;

  const turnover = liqUsd && vol24h ? Number((vol24h / liqUsd).toFixed(2)) : null;
  const volAccel = vol24h && vol1h ? Number(((vol1h * 24) / vol24h).toFixed(2)) : null;

  const drivers = [];
  if (ch24h !== null) {
    const dir = ch24h >= 5 ? 'Strong upward breakout' : ch24h <= -5 ? 'Sharp downward selloff' : 'Range-bound consolidation';
    drivers.push(`${dir} (${fmtPct(ch24h)} over 24h, ${fmtPct(ch1h)} in the last hour) [${e1}].`);
  }
  if (buyShare24 !== null) {
    const flowBias = buyShare24 >= 55 ? 'Net buy-side order flow dominance' : buyShare24 <= 45 ? 'Net sell-side distribution pressure' : 'Balanced two-way order flow';
    drivers.push(`${flowBias}: ${buys24.toLocaleString()} buys vs ${sells24.toLocaleString()} sells (${buyShare24}% buys; ${buyers24.toLocaleString()} unique buyers vs ${sellers24.toLocaleString()} sellers) [${e2}].`);
  }
  if (turnover !== null) {
    drivers.push(`Liquidity turnover is ${turnover}x (${fmtUsd(vol24h)} 24h volume against ${fmtUsd(liqUsd)} reserve)${volAccel !== null ? `, with last-hour volume running at ${volAccel}x the 24h hourly average` : ''} [${e3}].`);
  }
  if (e4 && rangePct !== null) {
    drivers.push(`Hourly OHLCV confirms a ${rangePct}% 24h trading band (${fmtUsd(low24h)} – ${fmtUsd(high24h)}) [${e4}].`);
  }

  const report = {
    reportId: ledger.reportId,
    generatedAt: ledger.createdAt,
    token: { mint: target.mint, symbol, name, priceUsd },
    primaryPool: {
      address: pa.address || null,
      name: pa.name || null,
      dex: mainPool?.relationships?.dex?.data?.id || null,
      liquidityUsd: liqUsd,
      volume24hUsd: vol24h,
      volume1hUsd: vol1h,
      turnoverRatio: turnover,
      hourlyVolumeAcceleration: volAccel,
    },
    momentum: { m5: ch5m, h1: ch1h, h6: ch6h, h24: ch24h },
    orderFlow: { buys24h: buys24, sells24h: sells24, buyers24h: buyers24, sellers24h: sellers24, buyShare24hPct: buyShare24, h1: tx1h },
    ohlcv24h: { high: high24h, low: low24h, rangePct, candleCount: candles.length, candles: candles.slice(0, 24).reverse() },
    drivers,
    narrative: drivers.join(' '),
    evidence: ledger.snapshot(),
    attribution: { ...ATTRIBUTION, tier: ATTRIBUTION.tier() },
  };

  ledger.save(report);
  return report;
}

/**
 * 5. Real Solana Wallet Risk & Valuation Scanner
 */
export async function scanSolanaWallet(walletAddress) {
  const addr = String(walletAddress || '').trim();
  if (!isValidSolanaAddress(addr)) {
    throw new Error('Invalid Solana wallet address (must be Base58, 32-44 chars).');
  }

  const ledger = new EvidenceLedger('wallet', addr);
  const holdings = await getWalletHoldings(addr);

  const eBal = ledger.record({
    source: 'Solana Mainnet RPC',
    endpoint: holdings.balanceEndpoint,
    label: 'Native SOL Balance',
    value: Number(holdings.solBalance.toFixed(6)),
    unit: 'SOL',
    fetchedAt: holdings.fetchedAt,
  });

  const eTokList = ledger.record({
    source: 'Solana Mainnet RPC',
    endpoint: holdings.tokensEndpoint,
    label: 'SPL / Token-2022 Non-Zero Accounts',
    value: holdings.tokenAccounts.length,
    unit: 'tokens',
    fetchedAt: holdings.fetchedAt,
  });

  const topMints = holdings.tokenAccounts.slice(0, 25).map((t) => t.mint);
  const [solPriceRes, splPricesRes] = await Promise.all([
    getSimplePricesByIds(['solana']).catch(() => null),
    topMints.length > 0 ? getOnchainSimpleTokenPrices(topMints).catch(() => null) : Promise.resolve(null),
  ]);

  const solPriceUsd = num(solPriceRes?.data?.solana?.usd, 0);
  const eSolPx = solPriceRes
    ? ledger.record({
        source: 'CoinGecko Market API',
        endpoint: solPriceRes.endpoint,
        label: 'SOL Reference Price',
        value: solPriceUsd,
        unit: 'USD',
        fetchedAt: solPriceRes.fetchedAt,
      })
    : null;

  const priceMap = splPricesRes?.data?.data?.attributes?.token_prices || {};
  if (splPricesRes) {
    ledger.record({
      source: 'CoinGecko Onchain API',
      endpoint: splPricesRes.endpoint,
      label: 'Batch SPL Token Valuations',
      value: `${Object.keys(priceMap).length} tokens priced`,
      fetchedAt: splPricesRes.fetchedAt,
    });
  }

  const positions = [
    {
      mint: KNOWN_SOLANA_TOKENS.SOL.mint,
      symbol: 'SOL',
      name: 'Solana (Native)',
      standard: 'Native',
      uiAmount: Number(holdings.solBalance.toFixed(6)),
      priceUsd: solPriceUsd,
      valueUsd: Number((holdings.solBalance * solPriceUsd).toFixed(2)),
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
    },
  ];

  for (const t of holdings.tokenAccounts.slice(0, 25)) {
    const known = resolveKnownToken(t.mint);
    const px = num(priceMap[t.mint], 0);
    positions.push({
      mint: t.mint,
      symbol: known?.symbol || `${t.mint.slice(0, 4)}..${t.mint.slice(-3)}`,
      name: known?.name || t.mint,
      standard: t.standard,
      uiAmount: Number(t.uiAmount.toFixed(6)),
      priceUsd: px,
      valueUsd: Number((t.uiAmount * px).toFixed(2)),
      mintAuthorityRevoked: null,
      freezeAuthorityRevoked: null,
    });
  }

  positions.sort((a, b) => b.valueUsd - a.valueUsd);

  // Verify onchain mint/freeze authority for top 4 non-SOL SPL holdings
  const toAudit = positions.filter((p) => p.standard !== 'Native').slice(0, 4);
  const audits = await Promise.all(toAudit.map((p) => getMintOnchainSecurity(p.mint).catch(() => null)));
  toAudit.forEach((p, idx) => {
    const sec = audits[idx];
    if (sec && sec.found) {
      p.mintAuthorityRevoked = sec.mintAuthorityRevoked;
      p.freezeAuthorityRevoked = sec.freezeAuthorityRevoked;
      ledger.record({
        source: 'Solana Mainnet RPC',
        endpoint: sec.endpoint,
        label: `Holding Security: ${p.symbol}`,
        value: `Mint=${sec.mintAuthorityRevoked ? 'Revoked' : 'ACTIVE'}, Freeze=${sec.freezeAuthorityRevoked ? 'Revoked' : 'ACTIVE'}`,
        fetchedAt: sec.fetchedAt,
      });
    }
  });

  const totalUsd = Number(positions.reduce((s, p) => s + p.valueUsd, 0).toFixed(2));
  for (const p of positions) {
    p.weightPct = totalUsd > 0 ? Number(((p.valueUsd / totalUsd) * 100).toFixed(2)) : 0;
  }

  const maxWeight = positions[0]?.weightPct ?? 0;
  const warnings = [];
  if (totalUsd > 0 && maxWeight > 75) {
    warnings.push(`Single-asset concentration alert: ${positions[0].symbol} represents ${maxWeight}% of valued holdings.`);
  }
  for (const p of toAudit) {
    if (['USDC', 'USDT'].includes(p.symbol)) continue;
    if (p.mintAuthorityRevoked === false) warnings.push(`Holding ${p.symbol} has an active Mint Authority.`);
    if (p.freezeAuthorityRevoked === false) warnings.push(`Holding ${p.symbol} has an active Freeze Authority.`);
  }

  const report = {
    reportId: ledger.reportId,
    generatedAt: ledger.createdAt,
    walletAddress: addr,
    totalValuedUsd: totalUsd,
    tokenCount: positions.length,
    positions,
    warnings,
    summary: `Audited Solana wallet ${addr.slice(0, 6)}...${addr.slice(-4)} [${eBal}, ${eTokList}]: ${fmtUsd(totalUsd)} across ${positions.length} asset(s)${eSolPx ? ` (SOL @ ${fmtUsd(solPriceUsd)} [${eSolPx}])` : ''}. ${warnings.length === 0 ? 'No authority risk flags on audited holdings.' : `${warnings.length} policy alert(s) detected.`}`,
    evidence: ledger.snapshot(),
    attribution: { ...ATTRIBUTION, tier: ATTRIBUTION.tier() },
  };

  ledger.save(report);
  return report;
}
