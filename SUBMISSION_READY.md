# Superteam × CoinGecko `Long Tail: AI Agents` — Submission Package

- **Track URL:** `https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data`
- **Deadline:** December 15, 2026 (Winner Announcement: December 22, 2026)
- **Credits Required:** `0` (Hackathon tracks do not require credits)

---

## 1. Links to Submit

- **Project Name:** `SolGuard MCP — Autonomous Solana Due-Diligence, Pre-Trade Guard & 24/7 Pool Scout`
- **Public GitHub Repo:** `https://github.com/OnTechnologyCo/solguard-mcp`
- **Demo Video File (Upload to YouTube Unlisted/Public or X/Loom):** `D:\앱테크\products\solguard-mcp\docs\demo-video\SolGuard_MCP_Demo_Walkthrough.webm`
- **Live App / Demo Link:** Use your deployed URL (e.g., Render / Railway / Fly.io one-click deploy of `https://github.com/OnTechnologyCo/solguard-mcp`) or the GitHub repo link (the hackathon guidelines explicitly allow linking the repo for local agents/MCP servers — and running locally takes 1 command: `npm start`).

---

## 2. Short Pitch / Summary (Copy & Paste for Superteam Earn Form)

**SolGuard MCP** is an autonomous, zero-hallucination Solana token due-diligence, pre-trade price guard, and 24/7 pool scout AI agent & **Model Context Protocol (MCP)** server (`stdio` + Streamable HTTP `/mcp`) powered by **CoinGecko API**, **Solana Mainnet RPC**, and **Jupiter**.

### Why It Stands Out
- **100% Grounded (Zero Fabricated Numbers):** Every price, DEX liquidity figure, OHLCV band, and Solana RPC authority check is stored in an immutable **Evidence Provenance Ledger (`[E1]`..`[En]`)** linking directly to the exact CoinGecko / Solana RPC endpoint, JSON field path, and UTC timestamp.
- **Pre-Trade Price & Security Guard (`ALLOW` / `WARN` / `BLOCK`):** Before an AI agent executes a Solana swap, SolGuard compares a **live Jupiter swap quote** against **CoinGecko's benchmark price**, checks route price impact, pool liquidity-to-trade ratio, and Solana SPL/Token-2022 `mintAuthority` & `freezeAuthority`.
- **Autonomous 24/7 Solana Pool Scout:** Continuously screens CoinGecko Onchain Solana trending & new pools, verifies top base tokens directly on Solana Mainnet RPC, streams live SSE updates, and supports Telegram/Discord webhook alerts.
- **Deep Solana Integration:** Direct Solana Mainnet JSON-RPC mint/freeze & Top-10 holder concentration checks, Jupiter live quotes, Phantom/Solflare wallet portfolio risk audit, and **Solana Actions / Blinks v2.1.3** (`/actions.json`, `/api/actions/guard`).
- **Zero-Friction Judging:** Zero native dependencies, zero build step — `git clone && npm start` launches the full dashboard, 8-tool MCP server, and Solana Actions immediately with live data (`npm test` verifies 10/10 live end-to-end checks). Supports both Public/Demo CoinGecko API and Hackathon Pro/Analyst API (`COINGECKO_PRO_API_KEY`).

---

## 3. Suggested Build-in-Public X (Twitter) Post (Optional Bonus)

```text
Just built SolGuard MCP for the @superteam × @coingecko_api Long Tail Hackathon (AI Agents track)!

An autonomous Solana due-diligence, pre-trade swap guard & 24/7 pool scout MCP server where EVERY number cites live CoinGecko API + Solana RPC provenance [E1..En].

- Live Jupiter Quote vs CoinGecko benchmark guard (ALLOW / WARN / BLOCK)
- Direct Solana RPC SPL/Token-2022 Mint & Freeze Authority + Top-10 concentration checks
- 24/7 Solana new/trending pool scout + "Why Did It Move?" OHLCV & order-flow analyzer
- 8 MCP tools (stdio + HTTP /mcp) + Solana Actions / Blinks v2.1.3

MIT Open Source (zero deps, runs in 1 command):
https://github.com/OnTechnologyCo/solguard-mcp
```
