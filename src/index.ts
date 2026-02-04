// ============================================================
// Polymarket AI Trading Bot - Main Orchestrator
// ============================================================
//
// Runs a continuous loop:
//   1. Collect market data + news
//   2. AI analysis → trading signals
//   3. Risk management → position sizing
//   4. Execute trades (paper mode)
//   5. Monitor open positions
//

import { config as dotenvConfig } from 'dotenv';
dotenvConfig();

import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { Config, Market, Signal, Portfolio } from './types.js';
import { fetchMarkets, fetchNews } from './collector.js';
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

// Override trading mode from env if set
if (process.env.TRADING_MODE) {
  config.tradingMode = process.env.TRADING_MODE as 'paper' | 'live';
}

const BRAVE_API_KEY = process.env.BRAVE_API_KEY || '';

// ── State ────────────────────────────────────────────────────
let portfolio: Portfolio;
let markets: Market[] = [];
let running = true;
let cycleCount = 0;
let lastSummaryDate = '';

// ── Graceful Shutdown ────────────────────────────────────────
process.on('SIGINT', () => {
  console.log('\n[Bot] Shutting down gracefully...');
  running = false;
});
process.on('SIGTERM', () => {
  console.log('\n[Bot] Received SIGTERM, shutting down...');
  running = false;
});

// ── Main Loop ────────────────────────────────────────────────
async function main(): Promise<void> {
  console.log('╔══════════════════════════════════════════════════════════╗');
  console.log('║       🤖 Polymarket AI Trading Bot                     ║');
  console.log('║       Mode: ' + config.tradingMode.toUpperCase().padEnd(44) + '║');
  console.log('║       Capital: $' + config.portfolio.initialCapital.toFixed(2).padEnd(40) + '║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log('');

  // Validate environment
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('❌ ANTHROPIC_API_KEY not set. Add it to .env file.');
    process.exit(1);
  }
  if (!BRAVE_API_KEY) {
    console.warn('⚠️  BRAVE_API_KEY not set. News collection will be disabled.');
  }

  // Load or create portfolio
  portfolio = loadPortfolio(config);
  printSummary(portfolio);

  console.log('[Bot] Starting main loop...');
  console.log(`[Bot] Market refresh: every ${config.intervals.marketRefreshMs / 1000}s`);
  console.log(`[Bot] News refresh: every ${config.intervals.newsRefreshMs / 1000}s`);
  console.log('');

  // Timing trackers
  let lastMarketFetch = 0;
  let lastNewsFetch = 0;
  let lastPositionCheck = 0;

  while (running) {
    const now = Date.now();
    cycleCount++;

    try {
      // ── Step 1: Refresh Markets ──
      if (now - lastMarketFetch >= config.intervals.marketRefreshMs || lastMarketFetch === 0) {
        console.log(`\n[Bot] ── Cycle ${cycleCount}: Fetching markets ──`);
        markets = await fetchMarkets(config);
        lastMarketFetch = now;
      }

      // ── Step 2: Fetch News ──
      if (markets.length > 0 && (now - lastNewsFetch >= config.intervals.newsRefreshMs || lastNewsFetch === 0)) {
        console.log(`[Bot] ── Cycle ${cycleCount}: Fetching news ──`);
        const news = await fetchNews(markets, BRAVE_API_KEY);
        lastNewsFetch = now;

        // ── Step 3: AI Analysis ──
        if (news.length > 0) {
          console.log(`[Bot] ── Cycle ${cycleCount}: Analyzing ${news.length} news items ──`);
          const signals = await analyzeMarkets(markets, news, config);

          // ── Step 4: Risk Management + Execution ──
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

      // ── Step 5: Monitor Positions ──
      if (portfolio.openPositions.length > 0 && now - lastPositionCheck >= config.intervals.portfolioCheckMs) {
        // Build current prices map from market data
        const priceMap = new Map<string, number[]>();
        for (const m of markets) {
          priceMap.set(m.id, m.outcomePrices);
        }

        // Update position values
        portfolio = updatePositionValues(portfolio, priceMap);

        // Check stop-loss / take-profit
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
      }

      // ── Daily Summary ──
      const today = new Date().toISOString().slice(0, 10);
      if (today !== lastSummaryDate && new Date().getHours() >= 0) {
        if (lastSummaryDate !== '') {
          // Print daily summary at midnight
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
      // Continue running despite errors
    }

    // Wait before next cycle
    if (running) {
      await sleep(Math.min(
        config.intervals.newsRefreshMs,
        config.intervals.marketRefreshMs,
        config.intervals.portfolioCheckMs,
      ));
    }
  }

  // Final save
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
  process.exit(1);
});
