// ============================================================
// Data Collector - Markets + News
// ============================================================

import type { Market, NewsItem, Config } from './types.js';

const GAMMA_API = 'https://gamma-api.polymarket.com';
const CLOB_API = 'https://clob.polymarket.com';

/** Fetch active markets from Polymarket Gamma API */
export async function fetchMarkets(config: Config): Promise<Market[]> {
  const { minVolume, minLiquidity, maxMarkets, activeOnly } = config.marketFilters;

  try {
    console.log('[Collector] Fetching markets from Polymarket...');

    // Gamma API returns market metadata with better filtering
    const url = new URL(`${GAMMA_API}/markets`);
    url.searchParams.set('limit', String(maxMarkets * 2)); // fetch extra, filter later
    url.searchParams.set('active', String(activeOnly));
    url.searchParams.set('closed', 'false');
    url.searchParams.set('order', 'volume24hr');
    url.searchParams.set('ascending', 'false');

    const resp = await fetch(url.toString(), {
      headers: { 'Accept': 'application/json' },
    });

    if (!resp.ok) {
      throw new Error(`Gamma API ${resp.status}: ${resp.statusText}`);
    }

    const rawMarkets: any[] = await resp.json();

    const markets: Market[] = rawMarkets
      .filter((m: any) => {
        const vol = parseFloat(m.volume24hr || m.volume || '0');
        const liq = parseFloat(m.liquidity || '0');
        return vol >= minVolume || liq >= minLiquidity;
      })
      .slice(0, maxMarkets)
      .map((m: any) => parseGammaMarket(m));

    console.log(`[Collector] Found ${markets.length} markets meeting criteria`);
    return markets;
  } catch (err) {
    console.error('[Collector] Failed to fetch markets:', (err as Error).message);
    return [];
  }
}

/** Parse a Gamma API market response into our Market type */
function parseGammaMarket(m: any): Market {
  // Parse outcome prices - Gamma returns them as JSON strings or arrays
  let outcomePrices: number[] = [0.5, 0.5];
  try {
    if (typeof m.outcomePrices === 'string') {
      outcomePrices = JSON.parse(m.outcomePrices).map(Number);
    } else if (Array.isArray(m.outcomePrices)) {
      outcomePrices = m.outcomePrices.map(Number);
    }
  } catch {
    // fallback to bestAsk/bestBid from CLOB if available
  }

  let outcomes: string[] = ['Yes', 'No'];
  try {
    if (typeof m.outcomes === 'string') {
      outcomes = JSON.parse(m.outcomes);
    } else if (Array.isArray(m.outcomes)) {
      outcomes = m.outcomes;
    }
  } catch {}

  const question = m.question || m.title || '';
  const description = m.description || '';

  return {
    id: m.id || m.condition_id || '',
    conditionId: m.conditionId || m.condition_id || '',
    questionId: m.questionID || '',
    question,
    description,
    category: m.category || 'Unknown',
    endDate: m.endDate || m.end_date_iso || '',
    active: m.active !== false,
    closed: m.closed === true,
    volume: parseFloat(m.volume24hr || m.volume || '0'),
    liquidity: parseFloat(m.liquidity || '0'),
    outcomes,
    outcomePrices,
    keywords: extractKeywords(question, description),
    lastUpdated: Date.now(),
  };
}

/** Extract search keywords from market question */
function extractKeywords(question: string, description: string): string[] {
  const text = `${question} ${description}`;

  // Remove common words and extract meaningful terms
  const stopWords = new Set([
    'will', 'the', 'be', 'is', 'are', 'was', 'were', 'a', 'an', 'and', 'or',
    'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as',
    'into', 'through', 'during', 'before', 'after', 'above', 'below', 'than',
    'this', 'that', 'these', 'those', 'it', 'its', 'they', 'them', 'their',
    'has', 'have', 'had', 'do', 'does', 'did', 'not', 'no', 'yes', 'what',
    'which', 'who', 'whom', 'how', 'when', 'where', 'why', 'if', 'then',
    'so', 'more', 'most', 'other', 'some', 'such', 'can', 'could', 'would',
    'should', 'may', 'might', 'shall', 'must', 'about', 'up', 'out', 'over',
  ]);

  const words = text
    .replace(/[^a-zA-Z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !stopWords.has(w.toLowerCase()))
    .map(w => w.trim())
    .filter(Boolean);

  // Take unique keywords, prioritize capitalized words (proper nouns)
  const seen = new Set<string>();
  const keywords: string[] = [];

  // Proper nouns first
  for (const w of words) {
    const lower = w.toLowerCase();
    if (!seen.has(lower) && w[0] === w[0].toUpperCase()) {
      seen.add(lower);
      keywords.push(w);
    }
  }

  // Then remaining
  for (const w of words) {
    const lower = w.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      keywords.push(w);
    }
  }

  return keywords.slice(0, 8); // top 8 keywords
}

/** Fetch CLOB orderbook prices for more accurate pricing */
export async function fetchClobPrices(market: Market): Promise<{ yes: number; no: number } | null> {
  try {
    // The CLOB API uses token_id, which maps to the conditionId
    const url = `${CLOB_API}/midpoint?token_id=${market.conditionId}`;
    const resp = await fetch(url, {
      headers: { 'Accept': 'application/json' },
    });

    if (!resp.ok) return null;
    const data = await resp.json();
    const mid = parseFloat(data.mid || '0');
    return mid > 0 ? { yes: mid, no: 1 - mid } : null;
  } catch {
    return null;
  }
}

/** Search for news related to markets using Brave Search API */
export async function fetchNews(
  markets: Market[],
  braveApiKey: string,
): Promise<NewsItem[]> {
  if (!braveApiKey) {
    console.warn('[Collector] No Brave API key, skipping news fetch');
    return [];
  }

  const allNews: NewsItem[] = [];
  // Batch: pick top markets by volume to search news for
  const topMarkets = markets
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 10);

  for (const market of topMarkets) {
    try {
      const query = buildNewsQuery(market);
      const items = await searchBrave(query, braveApiKey, market.id);
      allNews.push(...items);

      // Rate limit: brief pause between searches
      await sleep(300);
    } catch (err) {
      console.error(`[Collector] News search failed for "${market.question}":`, (err as Error).message);
    }
  }

  console.log(`[Collector] Collected ${allNews.length} news items for ${topMarkets.length} markets`);
  return deduplicateNews(allNews);
}

/** Build a focused search query from market data */
function buildNewsQuery(market: Market): string {
  // Use top 3-4 keywords for a focused query
  const keywords = market.keywords.slice(0, 4).join(' ');
  return keywords || market.question.slice(0, 80);
}

/** Search Brave API */
async function searchBrave(
  query: string,
  apiKey: string,
  marketId: string,
): Promise<NewsItem[]> {
  const url = new URL('https://api.search.brave.com/res/v1/news/search');
  url.searchParams.set('q', query);
  url.searchParams.set('count', '5');
  url.searchParams.set('freshness', 'pd'); // past day

  const resp = await fetch(url.toString(), {
    headers: {
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip',
      'X-Subscription-Token': apiKey,
    },
  });

  if (!resp.ok) {
    // Fallback to web search if news search fails
    const webUrl = new URL('https://api.search.brave.com/res/v1/web/search');
    webUrl.searchParams.set('q', query);
    webUrl.searchParams.set('count', '5');
    webUrl.searchParams.set('freshness', 'pd');

    const webResp = await fetch(webUrl.toString(), {
      headers: {
        'Accept': 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': apiKey,
      },
    });

    if (!webResp.ok) return [];

    const webData = await webResp.json();
    return (webData.web?.results || []).slice(0, 3).map((r: any) => ({
      title: r.title || '',
      url: r.url || '',
      snippet: r.description || '',
      source: new URL(r.url || 'https://unknown').hostname,
      publishedAt: r.age || new Date().toISOString(),
      relevantMarketIds: [marketId],
    }));
  }

  const data = await resp.json();
  return (data.results || []).slice(0, 3).map((r: any) => ({
    title: r.title || '',
    url: r.url || '',
    snippet: r.description || '',
    source: r.meta_url?.hostname || new URL(r.url || 'https://unknown').hostname,
    publishedAt: r.age || new Date().toISOString(),
    relevantMarketIds: [marketId],
  }));
}

/** Deduplicate news by URL */
function deduplicateNews(news: NewsItem[]): NewsItem[] {
  const seen = new Set<string>();
  return news.filter(n => {
    if (seen.has(n.url)) return false;
    seen.add(n.url);
    return true;
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
