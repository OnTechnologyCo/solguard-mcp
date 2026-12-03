import { CONFIG } from './config.js';
import { scoutSolanaPools } from './agent.js';

/**
 * Autonomous 24/7 Solana Pool Scout Daemon.
 * Periodically scans CoinGecko Onchain Solana pools, verifies top tokens directly
 * via Solana Mainnet RPC, broadcasts live updates over SSE, and optionally dispatches
 * high-signal webhook alerts (Telegram/Discord compatible).
 */
class ScoutDaemon {
  constructor() {
    this.timer = null;
    this.running = false;
    this.lastRunAt = null;
    this.lastReport = null;
    this.history = [];
    this.seenPools = new Set();
    this.sseClients = new Set();
  }

  start() {
    if (this.timer || !CONFIG.scoutEnabled) return;
    // Initial background scan shortly after boot (non-blocking)
    setTimeout(() => this.runOnce('trending').catch(() => {}), 2500);
    this.timer = setInterval(() => {
      const mode = this.history.length % 2 === 0 ? 'new' : 'trending';
      this.runOnce(mode).catch(() => {});
    }, CONFIG.scoutIntervalSec * 1000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runOnce(mode = 'trending') {
    if (this.running) return this.lastReport;
    this.running = true;
    try {
      const report = await scoutSolanaPools({ mode, limit: 10, verifyTopOnchain: 3 });
      this.lastRunAt = new Date().toISOString();
      this.lastReport = report;

      const freshPasses = [];
      for (const p of report.pools) {
        if (p.screening === 'PASS' && p.poolAddress && !this.seenPools.has(p.poolAddress)) {
          this.seenPools.add(p.poolAddress);
          freshPasses.push(p);
        }
      }
      if (this.seenPools.size > 400) {
        this.seenPools.clear();
      }

      const eventItem = {
        id: report.reportId,
        at: this.lastRunAt,
        mode,
        counts: report.counts,
        summary: report.summary,
        freshPassCount: freshPasses.length,
        topPassed: report.pools.filter((p) => p.screening === 'PASS').slice(0, 3),
      };

      this.history.unshift(eventItem);
      if (this.history.length > 25) this.history.pop();

      this.broadcast('scout_update', { event: eventItem, report });

      if (CONFIG.scoutWebhookUrl && freshPasses.length > 0) {
        this.sendWebhookAlert(mode, freshPasses).catch(() => {});
      }

      return report;
    } finally {
      this.running = false;
    }
  }

  async sendWebhookAlert(mode, pools) {
    const lines = pools.slice(0, 3).map(
      (p) => `• ${p.poolName} (${p.dex}) | Liq: $${Math.round(p.liquidityUsd).toLocaleString()} | 24h Vol: $${Math.round(p.volume24hUsd).toLocaleString()} | Auth: ${p.onchainVerified ? 'Verified Revoked' : 'Unverified'}`
    );
    const content = `[SolGuard Autonomous Scout · ${mode.toUpperCase()}]\n${lines.join('\n')}\nData powered by CoinGecko API + Solana RPC`;
    await fetch(CONFIG.scoutWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, text: content }),
    });
  }

  addSseClient(res) {
    this.sseClients.add(res);
    res.on('close', () => this.sseClients.delete(res));
    if (this.lastReport) {
      res.write(`event: scout_update\ndata: ${JSON.stringify({ event: this.history[0] || null, report: this.lastReport })}\n\n`);
    }
  }

  broadcast(eventName, payload) {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(frame);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  status() {
    return {
      enabled: CONFIG.scoutEnabled,
      intervalSec: CONFIG.scoutIntervalSec,
      running: this.running,
      lastRunAt: this.lastRunAt,
      webhookConfigured: Boolean(CONFIG.scoutWebhookUrl),
      historyCount: this.history.length,
      history: this.history,
      lastReport: this.lastReport,
    };
  }
}

export const scoutDaemon = new ScoutDaemon();
