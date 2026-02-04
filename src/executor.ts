// ============================================================
// Executor - Paper Trading & (Future) Live Execution
// ============================================================

import { randomUUID } from 'crypto';
import type { Signal, PositionSize, Trade, Portfolio, Config } from './types.js';
import { openTrade, closeTrade } from './portfolio.js';

/**
 * Execute a trade signal.
 * In paper mode: simulates the trade instantly.
 * In live mode: (future) submits to Polymarket CLOB API.
 */
export function executeTrade(
  signal: Signal,
  sizing: PositionSize,
  portfolio: Portfolio,
  config: Config,
): Portfolio {
  if (!sizing.approved || sizing.amount <= 0) {
    return portfolio;
  }

  if (config.tradingMode === 'paper') {
    return executePaperTrade(signal, sizing, portfolio);
  } else {
    return executeLiveTrade(signal, sizing, portfolio);
  }
}

/** Simulate a paper trade */
function executePaperTrade(
  signal: Signal,
  sizing: PositionSize,
  portfolio: Portfolio,
): Portfolio {
  // In paper mode, we assume we buy at the current market price
  const entryPrice = signal.currentPrice;
  const shares = sizing.amount / entryPrice;

  const trade: Trade = {
    id: randomUUID(),
    signalId: signal.id,
    marketId: signal.marketId,
    market: signal.market,
    direction: signal.direction,
    amount: sizing.amount,
    entryPrice,
    shares,
    currentValue: sizing.amount, // At entry, value equals amount
    unrealizedPnl: 0,
    status: 'open',
    openedAt: Date.now(),
    mode: 'paper',
  };

  console.log(
    `[Executor] 📝 PAPER TRADE: ${trade.direction} $${trade.amount.toFixed(2)} ` +
    `on "${trade.market.slice(0, 50)}..." @ ${(entryPrice * 100).toFixed(1)}¢`
  );

  return openTrade(portfolio, trade);
}

/** Execute a live trade via Polymarket CLOB API */
function executeLiveTrade(
  signal: Signal,
  sizing: PositionSize,
  _portfolio: Portfolio,
): Portfolio {
  // STUB: Live trading not implemented yet
  // This would use @polymarket/clob-client to:
  // 1. Create a limit order at the current price
  // 2. Monitor for fill
  // 3. Track the position

  console.warn('[Executor] ⚠️  Live trading not yet implemented! Use paper mode.');
  throw new Error('Live trading not implemented. Set TRADING_MODE=paper');

  // Future implementation:
  // import { ClobClient } from '@polymarket/clob-client';
  // const client = new ClobClient(host, chainId, signer, creds);
  // const order = await client.createOrder({...});
  // const resp = await client.postOrder(order);
}

/** Close a position (paper or live) */
export function executeClose(
  portfolio: Portfolio,
  tradeId: string,
  currentPrice: number,
  reason: 'stop-loss' | 'take-profit' | 'manual' | 'expired',
  config: Config,
): Portfolio {
  if (config.tradingMode === 'paper') {
    console.log(
      `[Executor] 📝 PAPER CLOSE (${reason}): Trade ${tradeId.slice(0, 8)}... @ ${(currentPrice * 100).toFixed(1)}¢`
    );
    return closeTrade(portfolio, tradeId, currentPrice, reason);
  } else {
    // STUB: Live close not implemented
    console.warn('[Executor] ⚠️  Live trading close not yet implemented!');
    return closeTrade(portfolio, tradeId, currentPrice, reason);
  }
}
