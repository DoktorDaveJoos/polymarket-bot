// ============================================================
// Polymarket Bot - Type Definitions
// ============================================================

/** A Polymarket prediction market */
export interface Market {
  id: string;
  conditionId: string;
  questionId: string;
  question: string;
  description: string;
  category: string;
  endDate: string;
  active: boolean;
  closed: boolean;
  volume: number;
  liquidity: number;
  outcomes: string[];
  outcomePrices: number[];
  /** Keywords extracted for news search */
  keywords: string[];
  lastUpdated: number;
}

/** A news article or search result */
export interface NewsItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
  publishedAt: string;
  relevantMarketIds: string[];
}

/** AI-generated trading signal */
export type SignalDirection = 'BUY_YES' | 'BUY_NO' | 'SKIP';

export interface Signal {
  id: string;
  marketId: string;
  market: string;
  direction: SignalDirection;
  /** AI's estimated fair probability (0-1) */
  fairProbability: number;
  /** Current market price (0-1) */
  currentPrice: number;
  /** Edge = |fairProbability - currentPrice| */
  edge: number;
  confidence: number;
  reasoning: string;
  newsContext: string[];
  timestamp: number;
}

/** Position sizing from risk manager */
export interface PositionSize {
  /** Amount in USDC to allocate */
  amount: number;
  /** Kelly fraction used */
  kellyFraction: number;
  /** Whether this trade was approved */
  approved: boolean;
  /** Rejection reason if not approved */
  rejectionReason?: string;
}

/** A trade (paper or real) */
export interface Trade {
  id: string;
  signalId: string;
  marketId: string;
  market: string;
  direction: SignalDirection;
  /** Amount in USDC */
  amount: number;
  /** Price at entry (0-1) */
  entryPrice: number;
  /** Number of shares bought */
  shares: number;
  /** Current value of the position */
  currentValue: number;
  /** Unrealized P&L */
  unrealizedPnl: number;
  /** Realized P&L (if closed) */
  realizedPnl?: number;
  status: 'open' | 'closed' | 'stopped' | 'profit-taken';
  openedAt: number;
  closedAt?: number;
  mode: 'paper' | 'live';
}

/** Portfolio state */
export interface Portfolio {
  balance: number;
  initialCapital: number;
  totalPnl: number;
  openPositions: Trade[];
  closedTrades: Trade[];
  lastUpdated: number;
}

/** Config shape loaded from config.json */
export interface Config {
  tradingMode: 'paper' | 'live';
  portfolio: {
    initialCapital: number;
    currency: string;
  };
  intervals: {
    marketRefreshMs: number;
    newsRefreshMs: number;
    portfolioCheckMs: number;
  };
  marketFilters: {
    minVolume: number;
    minLiquidity: number;
    maxMarkets: number;
    activeOnly: boolean;
  };
  risk: {
    maxPositionPct: number;
    maxOpenPositions: number;
    minEdge: number;
    stopLossPct: number;
    takeProfitPct: number;
    kellyFraction: number;
  };
  analyst: {
    model: string;
    maxTokens: number;
    minConfidence: number;
  };
  alerts: {
    console: boolean;
    telegram: boolean;
  };
}

/** Daily P&L summary */
export interface DailySummary {
  date: string;
  startingBalance: number;
  endingBalance: number;
  pnl: number;
  pnlPct: number;
  tradesOpened: number;
  tradesClosed: number;
  signalsGenerated: number;
  signalsSkipped: number;
}
