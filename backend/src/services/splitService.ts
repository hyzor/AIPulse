import { KNOWN_SPLITS } from '@aipulse/shared';

import { cacheService } from './cacheService';
import { finnhubService } from './finnhubService';
import { redisService } from './redisService';
import { logger } from '../utils/logger';

import type { StockSplit } from '@aipulse/shared';

// Splits change rarely, so cache aggressively — but not so aggressively
// that a newly announced split takes a week to appear: L1 memory and Redis
// both hold entries for a day, so a new split is picked up within 24h.
// Worst case is one API token per symbol per day, and only for symbols
// whose history is actually requested.
const L1_TTL_SECONDS = 24 * 60 * 60;
const REDIS_TTL_SECONDS = 24 * 60 * 60;
// After the API says no (403 on the free plan — /stock/split is
// premium-only), don't burn a token retrying it for a week. The registry
// still answers in the meantime.
const API_BACKOFF_MS = 7 * 24 * 60 * 60 * 1000;
// Earliest date worth asking the API about: stored candles go back to the
// app's first collection season, and the registry covers anything older.
const SPLITS_FROM = '2024-01-01';

function dedupeSplits(splits: StockSplit[]): StockSplit[] {
  const seen = new Map<string, StockSplit>();
  for (const split of splits) {
    seen.set(`${split.symbol}:${split.date}`, split);
  }
  return [...seen.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export class SplitService {
  private apiUnavailableUntil: number = 0;

  /**
   * Splits for a symbol: Finnhub /stock/split merged with the curated
   * KNOWN_SPLITS registry, deduplicated by (symbol, date), sorted by date.
   * Never throws — on any failure it returns the registry entries, so the
   * history endpoint always renders (possibly unadjusted) instead of 500ing.
   */
  async getSplits(symbol: string): Promise<StockSplit[]> {
    const upperSymbol = symbol.toUpperCase();
    const registrySplits = KNOWN_SPLITS.filter((s) => s.symbol === upperSymbol);

    // Fast path 1: L1 memory cache
    const cacheKey = `splits:${upperSymbol}`;
    const cached = cacheService.get<StockSplit[]>(cacheKey);
    if (cached) { return cached; }

    // Fast path 2: L2 Redis cache (survives container restarts)
    const redisKey = `aipulse:splits:${upperSymbol}`;
    try {
      const redisCached = await redisService.getJson<StockSplit[]>(redisKey);
      if (redisCached) {
        cacheService.set(cacheKey, redisCached, L1_TTL_SECONDS);
        return redisCached;
      }
    } catch {
      // Redis error — fall through to the API/registry path.
    }

    // Slow path: try the API (unless it already told us no), then merge
    // with the registry so a premium-only 403 never leaves a symbol
    // without its known splits. The backoff below is service-wide — one
    // flag on this singleton, shared by every symbol — not per-symbol.
    let merged = registrySplits;
    if (Date.now() < this.apiUnavailableUntil) {
      logger.info(`[Splits] Finnhub /stock/split in service-wide backoff until ${new Date(this.apiUnavailableUntil).toISOString()} — serving registry only for ${upperSymbol}`);
    } else {
      try {
        const to = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const apiSplits = await finnhubService.getStockSplits(upperSymbol, SPLITS_FROM, to);
        if (apiSplits !== null) {
          merged = dedupeSplits([...registrySplits, ...apiSplits]);
        } else {
          // Null is a transient failure (rate limit, network) — serve the
          // registry, but do NOT back off: the API is retried on the next
          // cache expiry (at most one token per symbol per day). Only the
          // premium-only 403 below earns the 7-day backoff.
          logger.warn(`[Splits] Split fetch failed transiently for ${upperSymbol} — serving registry only, will retry on next cache expiry`);
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Finnhub API error: 403')) {
          // Premium-only endpoint on the free plan: it will never work on
          // this key, so back off for a week instead of burning a token
          // on every request. The registry still answers in the meantime.
          this.apiUnavailableUntil = Date.now() + API_BACKOFF_MS;
          logger.warn('[Splits] Finnhub /stock/split is premium-only (403) — serving registry only, service-wide backoff for 7 days');
        } else {
          logger.warn(`[Splits] Split fetch failed for ${upperSymbol}, serving registry only:`, error);
        }
      }
    }

    cacheService.set(cacheKey, merged, L1_TTL_SECONDS);
    try {
      await redisService.setJson(redisKey, merged, REDIS_TTL_SECONDS);
    } catch {
      // Redis write failure must not fail the request.
    }

    return merged;
  }
}

export const splitService = new SplitService();
