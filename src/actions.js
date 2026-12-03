import { runTokenDueDiligence, guardSwapTrade } from './agent.js';

/**
 * Solana Actions / Blinks Specification Endpoints
 * Enables Solana Blink clients (Dialect, Phantom, Backpack, X Blinks) to invoke
 * SolGuard due-diligence & pre-trade safety checks directly as a Solana Action.
 */
export const ACTIONS_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': '2.1.3',
  'X-Blockchain-Ids': 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
};

export function getActionsJson() {
  return {
    rules: [
      { pathPattern: '/api/actions/guard', apiPath: '/api/actions/guard' },
      { pathPattern: '/api/actions/guard/**', apiPath: '/api/actions/guard/**' },
    ],
  };
}

export async function handleActionGet(reqUrl, origin) {
  const token = reqUrl.searchParams.get('token') || 'JUP';
  const amountUsd = Number(reqUrl.searchParams.get('amountUsd') || 100);
  const dd = await runTokenDueDiligence(token);

  return {
    type: 'action',
    icon: `${origin}/icon.svg`,
    title: `SolGuard Audit: ${dd.token.symbol} (${dd.risk.safetyScore}/100 · ${dd.risk.grade})`,
    description: `${dd.risk.verdict.replace('_', ' ')} | Price: $${dd.market.priceUsd ?? 'N/A'} | Solana DEX Liq: $${Math.round(dd.market.totalLiquidityUsd || 0).toLocaleString()} | Mint Auth: ${dd.solanaSecurity.mintAuthorityRevoked ? 'Revoked' : 'ACTIVE'} | Freeze Auth: ${dd.solanaSecurity.freezeAuthorityRevoked ? 'Revoked' : 'ACTIVE'}. Powered by CoinGecko API + Solana RPC.`,
    label: `Run Pre-Trade Guard ($${amountUsd} USDC -> ${dd.token.symbol})`,
    links: {
      actions: [
        {
          label: `Guard $100 USDC -> ${dd.token.symbol}`,
          href: `${origin}/api/actions/guard?token=${encodeURIComponent(dd.token.mint)}&amountUsd=100`,
        },
        {
          label: `Guard $1,000 USDC -> ${dd.token.symbol}`,
          href: `${origin}/api/actions/guard?token=${encodeURIComponent(dd.token.mint)}&amountUsd=1000`,
        },
        {
          label: 'Audit Any Solana Token',
          href: `${origin}/api/actions/guard?token={token}&amountUsd={amountUsd}`,
          parameters: [
            { name: 'token', label: 'Solana Mint Address or Symbol (e.g. JUP, BONK)', required: true },
            { name: 'amountUsd', label: 'Trade Size (USDC)', required: false },
          ],
        },
      ],
    },
  };
}

export async function handleActionPost(reqUrl, body) {
  const token = reqUrl.searchParams.get('token') || body?.token || 'JUP';
  const amountUsd = Number(reqUrl.searchParams.get('amountUsd') || body?.amountUsd || 100);
  const guard = await guardSwapTrade({
    inputToken: 'USDC',
    outputToken: token,
    amountUsd,
  });

  // Returns an Action-compatible grounded evaluation response (non-custodial safety gate)
  return {
    type: 'message',
    message: `[${guard.decision}] ${guard.summary} (Report ID: ${guard.reportId})`,
    decision: guard.decision,
    reportId: guard.reportId,
    trade: guard.trade,
    checks: guard.checks,
  };
}
