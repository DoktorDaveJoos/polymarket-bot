// ============================================================
// Polymarket AI Trading Bot - Main Orchestrator
// ============================================================

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import { resolve } from 'path';
import type { Config, Market, Signal, Portfolio } from './types.js';
import { fetchMarkets, fetchNews, fetchMarketsByIds, fetchClobPrices } from './collector.js';
import { analyzeMarkets } from './analyst.js';
import { evaluateSignal, checkPositionLimits } from './risk.js';
import { executeTrade, executeClose } from './executor.js';
import {
  loadPortfolio,
  savePortfolio,
  updatePositionValues,
  printSummary,
  dailySummary,
} from './portfolio.js';

// ── Load Config ──────────────────────────────────────────────
const configPath = resolve(process.cwd(), 'config.json');
const config: Config = JSON.parse(readFileSync(configPath, 'utf-8'));

if (process.env.TRADING_MODE) {
  config.tradingMode = process.env.TRADING_MODE as 'paper' | 'live';
}

const BRAVE_API_KEY = process.env.BRAVE_API_KEY || '';
const PID_FILE = resolve(process.cwd(), 'bot.pid');

// ── [Fix #9] Per-market cooldown tracking ────────────────────
const marketCooldowns = new Map<string, number>();
const MARKET_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes

// ── State ────────────────────────────────────────────────────
let portfolio: Portfolio;
let markets: Market[] = [];
let running = true;
let cycleCount = 0;
let lastSummaryDate = '';

// ── [Fix #5] PID File Locking ────────────────────────────────
function acquirePidLock(): void {
  if (existsSync(PID_FILE)) {
    const oldPid = readFileSync(PID_FILE, 'utf-8').replace(/[^0-9]/g, '');
    if (oldPid) {
      try {
        // Check if old process is still running
        process.kill(parseInt(oldPid), 0);
        // It's running — kill it
        console.log(`[Bot] Killing previous instance (PID ${oldPid})...`);
        process.kill(parseInt(oldPid), 'SIGTERM');
        // Give it a moment to die
        const start = Date.now();
        while (Date.now() - start < 3000) {
          try { process.kill(parseInt(oldPid), 0); } catch { break; }
        }
      } catch {
        // Process not running, stale PID file
      }
    }
  }
  writeFileSync(PID_FILE, `${process.pid}\n`);
}

function releasePidLock(): void {
  try {
    if (existsSync(PID_FILE)) {
      const content = readFileSync(PID_FILE, 'utf-8').trim();
      if (content === String(process.pid)) {
        unlinkSync(PID_FILE);
      }
    }
  } catch {}
}

// ── Graceful Shutdown ────────────────────────────────────────
function shutdown(reason: string): void {
  console.log(`\n[Bot] Shutting down (${reason})...`);
  running = false;
  releasePidLock();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('exit', () => releasePidLock());

// ── [Fix #2] Market Resolution Detection ─────────────────────
async function checkResolvedMarkets(portfolio: Portfolio): Promise<Portfolio> {
  if (portfolio.openPositions.length === 0) return portfolio;

  const marketIds = portfolio.openPositions.map(p => p.marketId);
  console.log(`[Bot] Checking resolution status for ${marketIds.length} open positions...`);

  const marketData = await fetchMarketsByIds(marketIds);

  for (const mkt of marketData) {
    if (!mkt.closed) continue;

    const trade = portfolio.openPositions.find(p => p.marketId === String(mkt.id));
    if (!trade) continue;

    // Parse outcome prices to determine resolution
    let prices: number[] = [0.5, 0.5];
    try {
      prices = typeof mkt.outcomePrices === 'string'
        ? JSON.parse(mkt.outcomePrices).map(Number)
        : (mkt.outcomePrices || []).map(Number);
    } catch {}

    const yesPrice = prices[0] || 0;
    const noPrice = prices[1] || 0;

    // Determine exit price for our position
    let exitPrice: number;
    if (trade.direction === 'BUY_YES') {
      exitPrice = yesPrice; // If resolved YES → 1.0, NO → 0.0
    } else {
      exitPrice = noPrice;
    }

    console.log(
      `[Bot] 🏁 Market RESOLVED: "${trade.market.slice(0, 50)}..." ` +
      `(YES=${yesPrice}, NO=${noPrice}) — closing ${trade.direction} @ ${exitPrice}`
    );

    portfolio = (await import('./portfolio.js')).closeTrade(portfolio, trade.id, exitPrice, 'expired');
  }

  return portfolio;
}

// ── Main Loop ────────────────────────────────────────────────
async function main(): Promise<void> {
  // [Fix #5] Acquire PID lock
  acquirePidLock();

  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║       🤖 Polymarket AI Trading Bot                     ║');
  console.log('║       Mode: ' + config.tradingMode.toUpperCase().padEnd(44) + '║');
  console.log('║       Capital: $' + config.portfolio.initialCapital.toFixed(2).padEnd(40) + '║');
  console.log('║       PID: ' + String(process.pid).padEnd(45) + '║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');

  if (!process.env.OPENAI_API_KEY) {
    console.error('❌ OPENAI_API_KEY not set. Add it to .env file.');
    process.exit(1);
  }
  if (!BRAVE_API_KEY) {
    console.warn('⚠️  BRAVE_API_KEY not set. News collection will be disabled.');
  }

  portfolio = loadPortfolio(config);

  // [Fix #2] Check for resolved markets on startup
  portfolio = await checkResolvedMarkets(portfolio);

  printSummary(portfolio);

  console.log('[Bot] Starting main loop...');
  console.log(`[Bot] Market refresh: every ${config.intervals.marketRefreshMs / 1000}s`);
  console.log(`[Bot] News refresh: every ${config.intervals.newsRefreshMs / 1000}s`);
  console.log(`[Bot] Portfolio check: every ${config.intervals.portfolioCheckMs / 1000}s`);
  console.log('');

  // [Fix #4] Separate timers for each task
  let lastMarketFetch = 0;
  let lastNewsFetch = 0;
  let lastPositionCheck = 0;
  let lastResolutionCheck = 0;
  const RESOLUTION_CHECK_MS = 600000; // Check resolutions every 10 minutes

  while (running) {
    const now = Date.now();
    cycleCount++;
    let didWork = false;

    try {
      // ── Step 1: Refresh Markets ──
      if (now - lastMarketFetch >= config.intervals.marketRefreshMs || lastMarketFetch === 0) {
        console.log(`\n[Bot] ── Cycle ${cycleCount}: Fetching markets ──`);
        markets = await fetchMarkets(config);
        lastMarketFetch = now;
        didWork = true;
      }

      // ── Step 2: Fetch News + Analyze ──
      if (markets.length > 0 && (now - lastNewsFetch >= config.intervals.newsRefreshMs || lastNewsFetch === 0)) {
        console.log(`[Bot] ── Cycle ${cycleCount}: Fetching news ──`);
        const news = await fetchNews(markets, BRAVE_API_KEY);
        lastNewsFetch = now;
        didWork = true;

        if (news.length > 0) {
          // [Fix #9] Filter markets by cooldown
          const eligibleMarkets = markets.filter(m => {
            const lastAnalyzed = marketCooldowns.get(m.id) || 0;
            // Allow re-analysis if cooldown expired OR if there's news for this market
            const hasNews = news.some(n => n.relevantMarketIds.includes(m.id));
            return (now - lastAnalyzed >= MARKET_COOLDOWN_MS) || hasNews;
          });

          console.log(`[Bot] ── Cycle ${cycleCount}: Analyzing ${news.length} news items across ${eligibleMarkets.length} eligible markets ──`);
          const signals = await analyzeMarkets(eligibleMarkets, news, config);

          // Update cooldowns for analyzed markets
          for (const m of eligibleMarkets) {
            marketCooldowns.set(m.id, now);
          }

          let signalsExecuted = 0;
          let signalsRejected = 0;

          for (const signal of signals) {
            const sizing = evaluateSignal(signal, portfolio, config);

            if (sizing.approved) {
              portfolio = executeTrade(signal, sizing, portfolio, config);
              signalsExecuted++;
            } else {
              console.log(
                `[Bot] Signal rejected: ${signal.direction} "${signal.market.slice(0, 40)}..." — ${sizing.rejectionReason}`
              );
              signalsRejected++;
            }
          }

          if (signals.length > 0) {
            console.log(
              `[Bot] Signals: ${signals.length} generated, ${signalsExecuted} executed, ${signalsRejected} rejected`
            );
          }
        }
      }

      // ── Step 3: Monitor Positions ──
      if (portfolio.openPositions.length > 0 && now - lastPositionCheck >= config.intervals.portfolioCheckMs) {
        // [Fix #6 & #11] Use CLOB prices for more accurate monitoring
        const priceMap = new Map<string, number[]>();
        for (const m of markets) {
          priceMap.set(m.id, m.outcomePrices);
        }

        // Try CLOB prices for open positions (more accurate)
        for (const trade of portfolio.openPositions) {
          const market = markets.find(m => m.id === trade.marketId);
          if (market) {
            const clobPrices = await fetchClobPrices(market);
            if (clobPrices) {
              priceMap.set(market.id, [clobPrices.yes, clobPrices.no]);
            }
          }
        }

        portfolio = updatePositionValues(portfolio, priceMap);

        const triggers = checkPositionLimits(portfolio, priceMap, config);
        for (const trigger of triggers) {
          portfolio = executeClose(
            portfolio,
            trigger.tradeId,
            trigger.currentPrice,
            trigger.reason,
            config,
          );
        }

        lastPositionCheck = now;
        didWork = true;
      }

      // ── Step 4: Check resolved markets periodically ──
      if (portfolio.openPositions.length > 0 && now - lastResolutionCheck >= RESOLUTION_CHECK_MS) {
        portfolio = await checkResolvedMarkets(portfolio);
        lastResolutionCheck = now;
        didWork = true;
      }

      // ── Daily Summary ──
      const today = new Date().toISOString().slice(0, 10);
      if (today !== lastSummaryDate) {
        if (lastSummaryDate !== '') {
          const summary = dailySummary(portfolio);
          console.log('\n📅 DAILY SUMMARY:');
          console.log(`  Date: ${summary.date}`);
          console.log(`  Portfolio Value: $${summary.endingBalance.toFixed(2)}`);
          console.log(`  P&L: $${summary.pnl.toFixed(2)} (${summary.pnlPct.toFixed(1)}%)`);
          console.log(`  Trades Opened: ${summary.tradesOpened}`);
          console.log(`  Trades Closed: ${summary.tradesClosed}`);
        }
        lastSummaryDate = today;
      }

      // ── Periodic Status ──
      if (cycleCount % 10 === 0) {
        printSummary(portfolio);
      }

    } catch (err) {
      console.error(`[Bot] Error in cycle ${cycleCount}:`, (err as Error).message);
    }

    // [Fix #4] Smart sleep — wait until the next task is due
    if (running) {
      const nextMarket = lastMarketFetch + config.intervals.marketRefreshMs;
      const nextNews = lastNewsFetch + config.intervals.newsRefreshMs;
      const nextPortfolio = portfolio.openPositions.length > 0
        ? lastPositionCheck + config.intervals.portfolioCheckMs
        : Infinity;
      const nextResolution = portfolio.openPositions.length > 0
        ? lastResolutionCheck + RESOLUTION_CHECK_MS
        : Infinity;

      const nextEvent = Math.min(nextMarket, nextNews, nextPortfolio, nextResolution);
      const sleepMs = Math.max(5000, nextEvent - Date.now()); // minimum 5s
      const cappedSleep = Math.min(sleepMs, 120000); // max 2 minutes

      if (cycleCount % 5 === 0) {
        console.log(`[Bot] Sleeping ${(cappedSleep / 1000).toFixed(0)}s until next task...`);
      }
      await sleep(cappedSleep);
    }
  }

  savePortfolio(portfolio);
  printSummary(portfolio);
  console.log('[Bot] Shutdown complete.');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Start ────────────────────────────────────────────────────
main().catch(err => {
  console.error('[Bot] Fatal error:', err);
  releasePidLock();
  process.exit(1);
});
