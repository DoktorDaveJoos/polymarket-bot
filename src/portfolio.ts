// ============================================================
// Portfolio State Management
// ============================================================

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { dirname, resolve } from 'path';
import type { Portfolio, Trade, DailySummary, Config } from './types.js';

const DATA_DIR = resolve(process.cwd(), 'data');
const PORTFOLIO_FILE = resolve(DATA_DIR, 'portfolio.json');
const TRADES_FILE = resolve(DATA_DIR, 'trades.json');

/** Ensure data directory exists */
function ensureDataDir(): void {
  if (!existsSync(DATA_DIR)) {
    mkdirSync(DATA_DIR, { recursive: true });
  }
}

/** Load portfolio from disk, or create a fresh one */
export function loadPortfolio(config: Config): Portfolio {
  ensureDataDir();

  if (existsSync(PORTFOLIO_FILE)) {
    try {
      const data = readFileSync(PORTFOLIO_FILE, 'utf-8');
      const portfolio = JSON.parse(data) as Portfolio;
      console.log(
        `[Portfolio] Loaded: Balance $${portfolio.balance.toFixed(2)}, ` +
        `${portfolio.openPositions.length} open positions, ` +
        `P&L $${portfolio.totalPnl.toFixed(2)}`
      );
      return portfolio;
    } catch (err) {
      console.warn('[Portfolio] Failed to load, creating fresh portfolio');
    }
  }

  const portfolio: Portfolio = {
    balance: config.portfolio.initialCapital,
    initialCapital: config.portfolio.initialCapital,
    totalPnl: 0,
    openPositions: [],
    closedTrades: [],
    lastUpdated: Date.now(),
  };

  savePortfolio(portfolio);
  console.log(`[Portfolio] Created new portfolio with $${portfolio.balance.toFixed(2)} USDC`);
  return portfolio;
}

/** Save portfolio to disk */
export function savePortfolio(portfolio: Portfolio): void {
  ensureDataDir();
  portfolio.lastUpdated = Date.now();
  writeFileSync(PORTFOLIO_FILE, JSON.stringify(portfolio, null, 2));
}

/** Record a new trade (open position) */
export function openTrade(portfolio: Portfolio, trade: Trade): Portfolio {
  portfolio.balance -= trade.amount;
  portfolio.openPositions.push(trade);
  logTrade(trade);
  savePortfolio(portfolio);

  console.log(
    `[Portfolio] Opened: ${trade.direction} $${trade.amount.toFixed(2)} on "${trade.market.slice(0, 50)}..." ` +
    `@ ${(trade.entryPrice * 100).toFixed(1)}¢ (${trade.shares.toFixed(2)} shares)`
  );

  return portfolio;
}

/** Close a trade and realize P&L */
export function closeTrade(
  portfolio: Portfolio,
  tradeId: string,
  exitPrice: number,
  reason: 'stop-loss' | 'take-profit' | 'manual' | 'expired',
): Portfolio {
  const idx = portfolio.openPositions.findIndex(t => t.id === tradeId);
  if (idx === -1) {
    console.warn(`[Portfolio] Trade ${tradeId} not found in open positions`);
    return portfolio;
  }

  const trade = portfolio.openPositions[idx];
  const exitValue = trade.shares * exitPrice;
  const realizedPnl = exitValue - trade.amount;

  // Update trade
  trade.realizedPnl = realizedPnl;
  trade.currentValue = exitValue;
  trade.unrealizedPnl = 0;
  trade.status = reason === 'stop-loss' ? 'stopped' : reason === 'take-profit' ? 'profit-taken' : 'closed';
  trade.closedAt = Date.now();

  // Move from open to closed
  portfolio.openPositions.splice(idx, 1);
  portfolio.closedTrades.push(trade);

  // Update balance
  portfolio.balance += exitValue;
  portfolio.totalPnl += realizedPnl;

  logTrade(trade);
  savePortfolio(portfolio);

  const pnlSign = realizedPnl >= 0 ? '+' : '';
  console.log(
    `[Portfolio] Closed (${reason}): "${trade.market.slice(0, 50)}..." ` +
    `P&L: ${pnlSign}$${realizedPnl.toFixed(2)} (${pnlSign}${((realizedPnl / trade.amount) * 100).toFixed(1)}%)`
  );

  return portfolio;
}

/** Update unrealized P&L for open positions */
export function updatePositionValues(
  portfolio: Portfolio,
  currentPrices: Map<string, number[]>,
): Portfolio {
  for (const trade of portfolio.openPositions) {
    const prices = currentPrices.get(trade.marketId);
    if (!prices) continue;

    const currentPrice = trade.direction === 'BUY_YES' ? prices[0] : prices[1];
    trade.currentValue = trade.shares * currentPrice;
    trade.unrealizedPnl = trade.currentValue - trade.amount;
  }

  savePortfolio(portfolio);
  return portfolio;
}

/** Log trade to trades.json */
function logTrade(trade: Trade): void {
  ensureDataDir();

  let trades: Trade[] = [];
  if (existsSync(TRADES_FILE)) {
    try {
      trades = JSON.parse(readFileSync(TRADES_FILE, 'utf-8'));
    } catch {}
  }

  // Update existing or append
  const idx = trades.findIndex(t => t.id === trade.id);
  if (idx >= 0) {
    trades[idx] = trade;
  } else {
    trades.push(trade);
  }

  writeFileSync(TRADES_FILE, JSON.stringify(trades, null, 2));
}

/** Generate daily P&L summary */
export function dailySummary(portfolio: Portfolio): DailySummary {
  const today = new Date().toISOString().slice(0, 10);
  const dayStart = new Date(today).getTime();

  const todayTrades = portfolio.closedTrades.filter(
    t => (t.closedAt || 0) >= dayStart
  );
  const todayOpened = portfolio.openPositions.filter(
    t => t.openedAt >= dayStart
  );

  const totalValue = portfolio.balance +
    portfolio.openPositions.reduce((sum, t) => sum + t.currentValue, 0);

  const unrealizedPnl = portfolio.openPositions.reduce(
    (sum, t) => sum + t.unrealizedPnl, 0
  );

  const summary: DailySummary = {
    date: today,
    startingBalance: portfolio.initialCapital,
    endingBalance: totalValue,
    pnl: portfolio.totalPnl + unrealizedPnl,
    pnlPct: ((totalValue - portfolio.initialCapital) / portfolio.initialCapital) * 100,
    tradesOpened: todayOpened.length,
    tradesClosed: todayTrades.length,
    signalsGenerated: 0, // Filled by caller
    signalsSkipped: 0,   // Filled by caller
  };

  return summary;
}

/** Print a formatted portfolio summary to console */
export function printSummary(portfolio: Portfolio): void {
  const totalValue = portfolio.balance +
    portfolio.openPositions.reduce((sum, t) => sum + t.currentValue, 0);
  const unrealizedPnl = portfolio.openPositions.reduce(
    (sum, t) => sum + t.unrealizedPnl, 0
  );

  console.log('\n' + '='.repeat(60));
  console.log('📊 PORTFOLIO SUMMARY');
  console.log('='.repeat(60));
  console.log(`  💰 Cash Balance:    $${portfolio.balance.toFixed(2)} USDC`);
  console.log(`  📈 Total Value:     $${totalValue.toFixed(2)} USDC`);
  console.log(`  📊 Total P&L:       $${portfolio.totalPnl.toFixed(2)} (realized)`);
  console.log(`  📊 Unrealized P&L:  $${unrealizedPnl.toFixed(2)}`);
  console.log(`  🔓 Open Positions:  ${portfolio.openPositions.length}`);
  console.log(`  ✅ Closed Trades:   ${portfolio.closedTrades.length}`);

  if (portfolio.openPositions.length > 0) {
    console.log('\n  Open Positions:');
    for (const t of portfolio.openPositions) {
      const pnlSign = t.unrealizedPnl >= 0 ? '+' : '';
      console.log(
        `    • ${t.direction} "${t.market.slice(0, 45)}..."` +
        ` $${t.amount.toFixed(2)} @ ${(t.entryPrice * 100).toFixed(1)}¢` +
        ` → ${pnlSign}$${t.unrealizedPnl.toFixed(2)}`
      );
    }
  }
  console.log('='.repeat(60) + '\n');
}
