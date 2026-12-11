import { TRACKED_STOCKS } from '@aipulse/shared';

import { cacheService } from './cacheService';
import { candleBufferService } from './candleBufferService';
import { finnhubService } from './finnhubService';
import { logger } from '../utils/logger';

import type { RefreshAllResult, RefreshAllSymbolResult } from '../types';

/**
 * Refresh all tracked stocks in one rate-limited sweep (B10).
 *
 * The frontend used to fire 15 parallel POST /api/stocks/:symbol/refresh
 * requests, each forcing a fresh Finnhub call with skipCache=true — ~15
 * tokens in one click, nearly a third of the 50/min budget, even when the
 * data had been fetched seconds earlier. The per-request capacity guard
 * (`callsRemaining < 15`) could not help: all 15 requests read the status
 * before any token was consumed, so all 15 proceeded.
 *
 * This sweep instead goes through finnhubService.getQuotes(), which is
 * cache-aware and batched (5 symbols per batch, 200ms between batches):
 * a symbol whose L1 quote is still fresh is served from cache for 0 tokens,
 * and a batch is only fetched when the limiter can afford the whole batch —
 * otherwise the remaining symbols are served from cache. One click therefore
 * costs at most the number of symbols with stale cache (0 in the common
 * case, since the 60s auto-refresh keeps L1 warm), never 15 in parallel.
 *
 * Fresh quotes are persisted exactly like the per-symbol refresh does
 * (candle buffer + latest quote), so charts and the DB see the same data.
 * Cached quotes are not re-fed to the buffer: they were already ingested
 * when first fetched. A failed persist for one symbol is logged and does
 * not fail the other symbols' results.
 */
export async function refreshAllStocks(): Promise<RefreshAllResult> {
  // Snapshot L1 freshness before the sweep. getQuotes() returns an L1 hit
  // without marking it cached (the stored quote still says isCached: false
  // from when it was fetched), so without this snapshot a cached quote
  // would be indistinguishable from a fresh one.
  const cachedBefore = new Set(
    TRACKED_STOCKS.filter((symbol) => cacheService.get(`quote:${symbol}`) !== undefined),
  );

  const quotes = await finnhubService.getQuotes([...TRACKED_STOCKS]);
  const bySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));

  const results: RefreshAllSymbolResult[] = [];
  let freshCount = 0;

  for (const symbol of TRACKED_STOCKS) {
    const quote = bySymbol.get(symbol);

    if (!quote) {
      results.push({ symbol, success: false, cached: false, data: null });
      continue;
    }

    const cached =
      cachedBefore.has(symbol) || quote.isCached === true || quote.isMarketClosed === true;

    if (!cached) {
      freshCount++;
      try {
        // Update candle buffer with fresh data (for historical charts).
        // /quote `v` is cumulative daily volume — the buffer adds only the
        // increase since the previous sample (B3).
        candleBufferService.updatePrice(
          symbol,
          quote.currentPrice,
          quote.volume,
          Date.now(),
          'api',
          'cumulative',
        );

        // Also update latest quote in DB immediately (so stats show this
        // symbol has data). Pass the ORIGINAL timestamp from Finnhub (in
        // seconds), not current time.
        await candleBufferService.updateLatestQuote(
          symbol,
          {
            currentPrice: quote.currentPrice,
            change: quote.change,
            changePercent: quote.changePercent,
            high: quote.highPrice,
            low: quote.lowPrice,
            open: quote.openPrice,
            previousClose: quote.previousClose,
            volume: quote.volume,
          },
          'api',
          quote.timestamp * 1000, // Convert seconds to ms for storage
        );
      } catch (error) {
        // The quote itself was fetched; a persist failure must not fail
        // this symbol's refresh or the other symbols.
        logger.error(`[RefreshAll] Failed to persist fresh quote for ${symbol}:`, error);
      }
    }

    results.push({ symbol, success: true, cached, data: quote });
  }

  const successful = results.filter((r) => r.success);
  const cachedCount = successful.filter((r) => r.cached).length;

  return {
    results,
    freshCount,
    cachedCount,
    failedCount: TRACKED_STOCKS.length - successful.length,
  };
}
