// ============================================================
// AI Analyst - Claude-powered market analysis
// ============================================================

import Anthropic from '@anthropic-ai/sdk';
import type { Market, NewsItem, Signal, Config } from './types.js';
import { randomUUID } from 'crypto';

let anthropic: Anthropic | null = null;

function getClient(): Anthropic {
  if (!anthropic) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY not set');
    }
    anthropic = new Anthropic({ apiKey });
  }
  return anthropic;
}

/** Analyze markets against news and generate trading signals */
export async function analyzeMarkets(
  markets: Market[],
  news: NewsItem[],
  config: Config,
): Promise<Signal[]> {
  const signals: Signal[] = [];
  const client = getClient();

  // Group news by market
  const newsByMarket = groupNewsByMarket(markets, news);

  // Analyze each market that has relevant news
  for (const [market, marketNews] of newsByMarket) {
    if (marketNews.length === 0) continue;

    try {
      const signal = await analyzeMarket(client, market, marketNews, config);
      if (signal) {
        signals.push(signal);
        console.log(
          `[Analyst] Signal: ${signal.direction} on "${market.question.slice(0, 60)}..." ` +
          `(edge: ${(signal.edge * 100).toFixed(1)}%, confidence: ${(signal.confidence * 100).toFixed(0)}%)`
        );
      }

      // Rate limit Claude calls
      await sleep(500);
    } catch (err) {
      console.error(`[Analyst] Analysis failed for "${market.question.slice(0, 50)}":`, (err as Error).message);
    }
  }

  return signals;
}

/** Group news items by their relevant markets */
function groupNewsByMarket(
  markets: Market[],
  news: NewsItem[],
): Map<Market, NewsItem[]> {
  const result = new Map<Market, NewsItem[]>();
  const marketMap = new Map(markets.map(m => [m.id, m]));

  // Direct mapping: news already has relevantMarketIds
  for (const item of news) {
    for (const marketId of item.relevantMarketIds) {
      const market = marketMap.get(marketId);
      if (market) {
        const existing = result.get(market) || [];
        existing.push(item);
        result.set(market, existing);
      }
    }
  }

  // Also try keyword matching for news without direct market links
  for (const item of news) {
    if (item.relevantMarketIds.length > 0) continue;

    const textLower = `${item.title} ${item.snippet}`.toLowerCase();
    for (const market of markets) {
      const matchCount = market.keywords.filter(k =>
        textLower.includes(k.toLowerCase())
      ).length;

      if (matchCount >= 2) {
        const existing = result.get(market) || [];
        if (!existing.some(n => n.url === item.url)) {
          existing.push(item);
          result.set(market, existing);
        }
      }
    }
  }

  return result;
}

/** Analyze a single market with its news using Claude */
async function analyzeMarket(
  client: Anthropic,
  market: Market,
  news: NewsItem[],
  config: Config,
): Promise<Signal | null> {
  const currentYesPrice = market.outcomePrices[0] || 0.5;
  const currentNoPrice = market.outcomePrices[1] || 0.5;

  const newsContext = news
    .map(n => `- [${n.source}] ${n.title}: ${n.snippet}`)
    .join('\n');

  const prompt = `You are a prediction market analyst. Analyze this market and recent news to determine if there's a trading opportunity.

MARKET: ${market.question}
DESCRIPTION: ${market.description?.slice(0, 500) || 'N/A'}
CATEGORY: ${market.category}
CURRENT YES PRICE: ${(currentYesPrice * 100).toFixed(1)}% (meaning the market thinks there's a ${(currentYesPrice * 100).toFixed(1)}% chance of YES)
CURRENT NO PRICE: ${(currentNoPrice * 100).toFixed(1)}%
END DATE: ${market.endDate || 'Unknown'}
VOLUME (24h): $${market.volume.toLocaleString()}

RECENT NEWS:
${newsContext}

Based on the news, estimate the TRUE probability of the YES outcome. Then compare to the market price.

Respond in EXACTLY this JSON format (no markdown, no code blocks):
{
  "fairProbability": 0.XX,
  "confidence": 0.XX,
  "direction": "BUY_YES" | "BUY_NO" | "SKIP",
  "reasoning": "Brief explanation (1-2 sentences)"
}

Rules:
- fairProbability: your estimate of the true YES probability (0.0 to 1.0)
- confidence: how confident you are in your estimate (0.0 to 1.0)
- direction: BUY_YES if you think YES is underpriced, BUY_NO if NO is underpriced, SKIP if no clear edge
- Only recommend BUY if the edge (difference between fair price and market price) is significant
- Be conservative. When uncertain, SKIP.`;

  const response = await client.messages.create({
    model: config.analyst.model,
    max_tokens: config.analyst.maxTokens,
    messages: [{ role: 'user', content: prompt }],
  });

  // Parse Claude's response
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('');

  try {
    // Try to extract JSON from the response
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      console.warn(`[Analyst] No JSON in response for "${market.question.slice(0, 40)}"`);
      return null;
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const fairProb = clamp(parseFloat(parsed.fairProbability), 0, 1);
    const confidence = clamp(parseFloat(parsed.confidence), 0, 1);
    const direction = parsed.direction as Signal['direction'];

    // Validate direction
    if (!['BUY_YES', 'BUY_NO', 'SKIP'].includes(direction)) {
      return null;
    }

    if (direction === 'SKIP') {
      return null;
    }

    // Filter low confidence
    if (confidence < config.analyst.minConfidence) {
      return null;
    }

    // Calculate edge
    const edge = direction === 'BUY_YES'
      ? fairProb - currentYesPrice
      : (1 - fairProb) - currentNoPrice;

    if (edge <= 0) {
      return null; // No actual edge
    }

    return {
      id: randomUUID(),
      marketId: market.id,
      market: market.question,
      direction,
      fairProbability: fairProb,
      currentPrice: direction === 'BUY_YES' ? currentYesPrice : currentNoPrice,
      edge,
      confidence,
      reasoning: parsed.reasoning || 'No reasoning provided',
      newsContext: news.map(n => n.title),
      timestamp: Date.now(),
    };
  } catch (err) {
    console.warn(`[Analyst] Failed to parse response for "${market.question.slice(0, 40)}":`, (err as Error).message);
    return null;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
