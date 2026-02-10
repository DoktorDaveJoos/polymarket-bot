// ============================================================
// Risk Manager - Kelly Criterion & Position Sizing
// ============================================================

import type { Signal, PositionSize, Portfolio, Config } from './types.js';

/**
 * Evaluate a signal and determine position sizing using Kelly Criterion.
 * Returns approved=false if the trade doesn't meet risk criteria.
 */
export function evaluateSignal(
  signal: Signal,
  portfolio: Portfolio,
  config: Config,
): PositionSize {
  const { maxPositionPct, maxOpenPositions, minEdge, kellyFraction, stopLossPct, takeProfitPct } = config.risk;

  // Check: max open positions
  if (portfolio.openPositions.length >= maxOpenPositions) {
    return {
      amount: 0,
      kellyFraction: 0,
      approved: false,
      rejectionReason: `Max open positions reached (${maxOpenPositions})`,
    };
  }

  // Check: already have a position in this market
  const existingPosition = portfolio.openPositions.find(
    p => p.marketId === signal.marketId
  );
  if (existingPosition) {
    return {
      amount: 0,
      kellyFraction: 0,
      approved: false,
      rejectionReason: `Already have open position in this market`,
    };
  }

  // Check: minimum edge
  if (signal.edge < minEdge) {
    return {
      amount: 0,
      kellyFraction: 0,
      approved: false,
      rejectionReason: `Edge ${(signal.edge * 100).toFixed(1)}% below minimum ${(minEdge * 100).toFixed(0)}%`,
    };
  }

  // Kelly Criterion calculation
  // f* = (bp - q) / b
  // where: b = odds received (payout ratio), p = probability of winning, q = 1-p
  const entryPrice = signal.currentPrice;
  const winPayout = (1 / entryPrice) - 1; // If we buy at 0.40, we get 1/0.40 = 2.5x, so profit is 1.5x
  // [Fix #3] For BUY_NO, use 1 - fairProbability (probability that NO wins)
  const p = signal.direction === 'BUY_YES' ? signal.fairProbability : 1 - signal.fairProbability;
  const q = 1 - p;
  const b = winPayout;

  let kellyPct = (b * p - q) / b;

  // Apply fractional Kelly (more conservative)
  kellyPct = kellyPct * kellyFraction;

  // Clamp to max position size
  kellyPct = Math.max(0, Math.min(kellyPct, maxPositionPct));

  if (kellyPct <= 0.001) {
    return {
      amount: 0,
      kellyFraction: kellyPct,
      approved: false,
      rejectionReason: `Kelly suggests zero/negative sizing (edge insufficient for risk)`,
    };
  }

  // Calculate actual amount
  const amount = Math.floor(portfolio.balance * kellyPct * 100) / 100; // Round down to cents

  // Minimum trade size check
  if (amount < 0.50) {
    return {
      amount: 0,
      kellyFraction: kellyPct,
      approved: false,
      rejectionReason: `Position size $${amount.toFixed(2)} below minimum $0.50`,
    };
  }

  console.log(
    `[Risk] Approved: ${signal.direction} $${amount.toFixed(2)} on "${signal.market.slice(0, 50)}..." ` +
    `(Kelly: ${(kellyPct * 100).toFixed(1)}%, Edge: ${(signal.edge * 100).toFixed(1)}%)`
  );

  return {
    amount,
    kellyFraction: kellyPct,
    approved: true,
  };
}

/**
 * Check open positions for stop-loss and take-profit triggers.
 * Returns list of position IDs that should be closed and why.
 */
export function checkPositionLimits(
  portfolio: Portfolio,
  currentPrices: Map<string, number[]>,
  config: Config,
): Array<{ tradeId: string; reason: 'stop-loss' | 'take-profit'; currentPrice: number }> {
  const triggers: Array<{ tradeId: string; reason: 'stop-loss' | 'take-profit'; currentPrice: number }> = [];

  for (const trade of portfolio.openPositions) {
    const prices = currentPrices.get(trade.marketId);
    if (!prices) continue;

    // Get current price for our side
    const currentPrice = trade.direction === 'BUY_YES' ? prices[0] : prices[1];
    const pnlPct = (currentPrice - trade.entryPrice) / trade.entryPrice;

    if (pnlPct <= config.risk.stopLossPct) {
      triggers.push({
        tradeId: trade.id,
        reason: 'stop-loss',
        currentPrice,
      });
      console.log(
        `[Risk] STOP-LOSS triggered for "${trade.market.slice(0, 40)}..." ` +
        `(P&L: ${(pnlPct * 100).toFixed(1)}%)`
      );
    } else if (pnlPct >= config.risk.takeProfitPct) {
      triggers.push({
        tradeId: trade.id,
        reason: 'take-profit',
        currentPrice,
      });
      console.log(
        `[Risk] TAKE-PROFIT triggered for "${trade.market.slice(0, 40)}..." ` +
        `(P&L: ${(pnlPct * 100).toFixed(1)}%)`
      );
    }
  }

  return triggers;
}

/** Calculate maximum drawable amount (balance minus reserved for open positions) */
export function availableBalance(portfolio: Portfolio): number {
  return portfolio.balance;
}
