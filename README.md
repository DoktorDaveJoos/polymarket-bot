# 🤖 Polymarket AI Trading Bot

An automated prediction market trading bot that uses Claude AI to find mispriced markets on [Polymarket](https://polymarket.com) by analyzing news faster than the crowd.

## Architecture

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   Collector  │────▶│   Analyst   │────▶│    Risk     │────▶│  Executor   │
│              │     │   (Claude)  │     │  Manager    │     │             │
│ • Markets    │     │             │     │             │     │ • Paper     │
│ • News/RSS   │     │ • Fair prob │     │ • Kelly     │     │ • (Live)    │
│ • Prices     │     │ • Signals   │     │ • Limits    │     │             │
└─────────────┘     └─────────────┘     └─────────────┘     └─────────────┘
       │                                                           │
       └───────────────── Portfolio State ◀────────────────────────┘
```

### Layers

1. **Data Collector** — Fetches markets from Polymarket (Gamma + CLOB APIs) and searches recent news via Brave Search
2. **AI Analyst** — Uses Claude 3.5 Haiku to evaluate news against market prices, estimates fair probability, generates BUY_YES/BUY_NO/SKIP signals
3. **Risk Manager** — Kelly Criterion position sizing, max 10% per trade, 5 open positions max, 10% minimum edge
4. **Executor** — Paper trading mode (simulates trades), live mode stubbed for future

## Quick Start

### Prerequisites

- Node.js 18+
- Anthropic API key (Claude)
- Brave Search API key (optional but recommended)

### Setup

```bash
# Clone the repo
git clone https://github.com/DoktorDaveJoos/polymarket-bot.git
cd polymarket-bot

# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your API keys:
#   ANTHROPIC_API_KEY=sk-ant-...
#   BRAVE_API_KEY=BSAd...
```

### Run (Paper Trading)

```bash
npm start
```

The bot will:
1. Fetch active Polymarket markets (filtered by volume/liquidity)
2. Search for recent news related to top markets
3. Use Claude AI to analyze news vs market prices
4. Generate trading signals when it finds edges
5. Simulate trades using paper trading
6. Monitor positions for stop-loss/take-profit
7. Loop every 2-5 minutes

### Configuration

Edit `config.json` to adjust:

| Setting | Default | Description |
|---------|---------|-------------|
| `tradingMode` | `paper` | `paper` or `live` |
| `portfolio.initialCapital` | `50` | Starting USDC balance |
| `intervals.marketRefreshMs` | `300000` | Market data refresh (5 min) |
| `intervals.newsRefreshMs` | `120000` | News refresh (2 min) |
| `risk.maxPositionPct` | `0.10` | Max 10% portfolio per trade |
| `risk.maxOpenPositions` | `5` | Max concurrent positions |
| `risk.minEdge` | `0.10` | Minimum 10% edge required |
| `risk.stopLossPct` | `-0.20` | Close at -20% |
| `risk.takeProfitPct` | `0.30` | Close at +30% |
| `risk.kellyFraction` | `0.25` | Fractional Kelly (conservative) |
| `analyst.model` | `claude-3-5-haiku` | Claude model for analysis |

## Project Structure

```
polymarket-bot/
├── src/
│   ├── index.ts          # Main entry, orchestrator loop
│   ├── collector.ts      # Data collection (markets + news)
│   ├── analyst.ts        # AI analysis (Claude)
│   ├── risk.ts           # Risk management + Kelly Criterion
│   ├── executor.ts       # Paper trading + (future) live execution
│   ├── portfolio.ts      # Portfolio state management
│   └── types.ts          # TypeScript interfaces
├── data/
│   ├── trades.json       # Trade log (auto-generated)
│   └── portfolio.json    # Current portfolio state (auto-generated)
├── config.json           # Bot configuration
├── .env.example          # Environment variable template
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

## How It Works

### Signal Generation

For each market with recent news, Claude evaluates:
- What does this news imply for the market outcome?
- What's the fair probability of YES?
- Is there a meaningful edge vs the current market price?

A signal is generated only when:
- Confidence > 60%
- Edge > 10% (fair value vs market price)
- Direction is clear (BUY_YES or BUY_NO)

### Risk Management

Position sizing uses the **Kelly Criterion**:

```
f* = (bp - q) / b

where:
  b = odds received (payout ratio)
  p = estimated probability of winning
  q = 1 - p
```

Applied with a 25% Kelly fraction (quarter Kelly) for conservative sizing. Additional constraints:
- Max 10% of portfolio per trade
- Max 5 open positions
- Min trade size: $0.50

### Paper Trading

In paper mode, trades are simulated instantly at current market prices. The portfolio tracks:
- Cash balance
- Open positions with unrealized P&L
- Closed trades with realized P&L
- Daily P&L summaries

All trades are logged to `data/trades.json`.

## API Reference

- **Polymarket Gamma API**: `https://gamma-api.polymarket.com` — Market metadata, search, categories
- **Polymarket CLOB API**: `https://clob.polymarket.com` — Orderbook, prices, trading
- **Brave Search API**: News and web search for market-relevant information
- **Anthropic Claude API**: AI analysis and signal generation

## Future Roadmap

- [ ] Live trading via Polymarket CLOB SDK
- [ ] Polygon wallet integration (ethers.js)
- [ ] Telegram alerts
- [ ] Multi-market correlation analysis
- [ ] Historical backtesting
- [ ] Web dashboard for monitoring
- [ ] RSS feed integration for faster news

## ⚠️ Disclaimer

This bot is for educational and research purposes. Prediction market trading involves real financial risk. Always start with paper trading and small amounts. Never trade more than you can afford to lose.

## License

MIT
