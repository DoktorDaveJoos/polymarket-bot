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

    const url = new URL(`${GAMMA_API}/markets`);
    url.searchParams.set('limit', String(maxMarkets * 2));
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

    const now = Date.now();
    const markets: Market[] = rawMarkets
      .filter((m: any) => {
        const vol = parseFloat(m.volume24hr || m.volume || '0');
        const liq = parseFloat(m.liquidity || '0');
        // [Fix #8] Skip expired markets
        const endDate = m.endDate || m.end_date_iso || '';
        if (endDate && new Date(endDate).getTime() < now) return false;
        // [Fix #12] Skip non-binary markets
        let outcomes: string[];
        try {
          outcomes = typeof m.outcomes === 'string' ? JSON.parse(m.outcomes) : (m.outcomes || []);
        } catch { outcomes = []; }
        if (outcomes.length !== 2) {
          // Log non-binary markets we're skipping
          if (outcomes.length > 2) {
            console.log(`[Collector] Skipping non-binary market (${outcomes.length} outcomes): "${(m.question || '').slice(0, 50)}"`);
          }
          return false;
        }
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

/** Fetch ALL markets (including closed) for resolution checking */
export async function fetchMarketsByIds(ids: string[]): Promise<any[]> {
  const results: any[] = [];
  for (const id of ids) {
    try {
      const resp = await fetch(`${GAMMA_API}/markets?id=${id}`, {
        headers: { 'Accept': 'application/json' },
      });
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data) && data.length > 0) results.push(data[0]);
      }
    } catch {}
  }
  return results;
}

/** Parse a Gamma API market response into our Market type */
function parseGammaMarket(m: any): Market {
  let outcomePrices: number[] = [0.5, 0.5];
  try {
    if (typeof m.outcomePrices === 'string') {
      outcomePrices = JSON.parse(m.outcomePrices).map(Number);
    } else if (Array.isArray(m.outcomePrices)) {
      outcomePrices = m.outcomePrices.map(Number);
    }
  } catch {}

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

  const seen = new Set<string>();
  const keywords: string[] = [];

  for (const w of words) {
    const lower = w.toLowerCase();
    if (!seen.has(lower) && w[0] === w[0].toUpperCase()) {
      seen.add(lower);
      keywords.push(w);
    }
  }
  for (const w of words) {
    const lower = w.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      keywords.push(w);
    }
  }

  return keywords.slice(0, 8);
}

/** Fetch CLOB orderbook prices for more accurate pricing */
export async function fetchClobPrices(market: Market): Promise<{ yes: number; no: number } | null> {
  try {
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

  // [Fix #10] Mix top 5 by volume + 5 random from the rest for better edge discovery
  const sorted = [...markets].sort((a, b) => b.volume - a.volume);
  const top5 = sorted.slice(0, 5);
  const rest = sorted.slice(5);
  const random5 = rest.sort(() => Math.random() - 0.5).slice(0, 5);
  const selectedMarkets = [...top5, ...random5];

  let rateLimited = false;
  for (const market of selectedMarkets) {
    if (rateLimited) break; // Stop if we hit rate limit
    try {
      const query = buildNewsQuery(market);
      const items = await searchBrave(query, braveApiKey, market.id);
      if (items === null as any) { rateLimited = true; break; } // sentinel for rate limit
      allNews.push(...items);
      await sleep(350); // Rate limit
    } catch (err) {
      if ((err as Error).message === 'BRAVE_RATE_LIMITED') { rateLimited = true; break; }
      console.error(`[Collector] News search failed for "${market.question.slice(0, 50)}":`, (err as Error).message);
    }
  }

  console.log(`[Collector] Collected ${allNews.length} news items for ${selectedMarkets.length} markets`);
  return deduplicateNews(allNews);
}

/** Build a focused search query from market data */
function buildNewsQuery(market: Market): string {
  const keywords = market.keywords.slice(0, 4).join(' ');
  return keywords || market.question.slice(0, 80);
}

/** Search Brave API — tries news endpoint first, falls back to web search.
 *  Throws 'BRAVE_RATE_LIMITED' if quota/rate limit hit. */
async function searchBrave(
  query: string,
  apiKey: string,
  marketId: string,
): Promise<NewsItem[]> {
  const headers = {
    'Accept': 'application/json',
    'Accept-Encoding': 'gzip',
    'X-Subscription-Token': apiKey,
  };

  // Helper to parse results
  const parseResults = (results: any[], isNews: boolean): NewsItem[] =>
    (results || []).slice(0, 3).map((r: any) => ({
      title: r.title || '',
      url: r.url || '',
      snippet: r.description || '',
      source: isNews ? (r.meta_url?.hostname || extractHostname(r.url)) : extractHostname(r.url),
      publishedAt: r.age || new Date().toISOString(),
      relevantMarketIds: [marketId],
    }));

  // Try news search first
  const newsUrl = new URL('https://api.search.brave.com/res/v1/news/search');
  newsUrl.searchParams.set('q', query);
  newsUrl.searchParams.set('count', '5');
  newsUrl.searchParams.set('freshness', 'pw');

  const resp = await fetch(newsUrl.toString(), { headers });

  if (resp.status === 429) {
    console.warn('[Collector] Brave API rate/quota limited — stopping news searches this cycle');
    throw new Error('BRAVE_RATE_LIMITED');
  }

  if (resp.ok) {
    const data = await resp.json();
    const results = parseResults(data.results, true);
    if (results.length > 0) return results;
  }

  // Fallback to web search
  const webUrl = new URL('https://api.search.brave.com/res/v1/web/search');
  webUrl.searchParams.set('q', query);
  webUrl.searchParams.set('count', '5');
  webUrl.searchParams.set('freshness', 'pw');

  const webResp = await fetch(webUrl.toString(), { headers });

  if (webResp.status === 429) {
    console.warn('[Collector] Brave API rate/quota limited — stopping news searches this cycle');
    throw new Error('BRAVE_RATE_LIMITED');
  }

  if (!webResp.ok) return [];

  const webData = await webResp.json();
  return parseResults(webData.web?.results, false);
}

function extractHostname(url: string): string {
  try { return new URL(url || 'https://unknown').hostname; } catch { return 'unknown'; }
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
