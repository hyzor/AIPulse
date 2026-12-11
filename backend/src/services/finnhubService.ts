import { TRACKED_STOCKS } from '@aipulse/shared';
import { isMarketOpen, getMarketStatus } from '@aipulse/shared';


import { cacheService } from './cacheService';
import { databaseService } from './databaseService';
import { finnhubRateLimiter, profileRateLimiter } from './rateLimiter';
import { redisService } from './redisService';
import { logger } from '../utils/logger';

import type { UsageStats } from './rateLimiter';
import type { StockQuote, FinnhubQuote, FinnhubProfile, EarningsEvent, FinnhubEarningsCalendar } from '../types';
import type { StockSplit } from '@aipulse/shared';

const FINNHUB_API_URL = 'https://finnhub.io/api/v1';

class FinnhubService {
  private baseUrl: string;
  private consecutiveErrors: number = 0;
  private maxConsecutiveErrors: number = 5;
  private backoffMs: number = 1000;

  constructor() {
    this.baseUrl = FINNHUB_API_URL;
  }

  private getApiKey(): string {
    return process.env.FINNHUB_API_KEY || '';
  }

  // Rate-limit contract: exactly ONE token is consumed per Finnhub call.
  // Callers that already reserved a token with canMakeCall() (getQuote,
  // getHistoricalCandles) must pass useRateLimiter=false so fetchFromApi
  // does not charge a second token for the same call. Callers without a
  // pre-check (getCompanyProfile, getEarningsCalendar) use the default
  // true and are charged once here.
  private async fetchFromApi<T>(endpoint: string, useRateLimiter: boolean = true): Promise<T | null> {
    const apiKey = this.getApiKey();

    if (!apiKey) {
      throw new Error('FINNHUB_API_KEY not configured');
    }

    // Apply rate limiting if enabled
    if (useRateLimiter) {
      const limiter = endpoint.includes('profile') ? profileRateLimiter : finnhubRateLimiter;

      if (!limiter.canMakeCall()) {
        logger.warn(`[Finnhub] Rate limit would be exceeded. Skipping ${endpoint}`);
        throw new Error('Rate limit exceeded - try again later');
      }

      // Log warning if near limit
      if (limiter.isNearLimit()) {
        const stats = limiter.getStats();
        logger.warn(`[Finnhub] Approaching rate limit: ${stats.callsInCurrentWindow}/${limiter.getConfig().maxCallsPerMinute} calls used`);
      }
    }

    const url = `${this.baseUrl}${endpoint}${endpoint.includes('?') ? '&' : '?'}token=${apiKey}`;

    const response = await fetch(url);

    if (!response.ok) {
      if (response.status === 429) {
        this.consecutiveErrors++;
        logger.error(`[Finnhub] Rate limit hit (429). Consecutive errors: ${this.consecutiveErrors}`);

        // Exponential backoff
        if (this.consecutiveErrors < this.maxConsecutiveErrors) {
          const delay = this.backoffMs * Math.pow(2, this.consecutiveErrors - 1);
          logger.info(`[Finnhub] Backing off for ${delay}ms`);
          await this.sleep(delay);
        }

        throw new Error('Rate limit exceeded. Please try again later.');
      }

      if (response.status === 401) {
        throw new Error('Invalid API key. Please check your FINNHUB_API_KEY.');
      }

      throw new Error(`Finnhub API error: ${response.status} - ${response.statusText}`);
    }

    // Reset consecutive errors on success
    this.consecutiveErrors = 0;

    return await response.json() as T;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async getQuote(symbol: string, skipCache: boolean = false): Promise<StockQuote | null> {
    const cacheKey = `quote:${symbol}`;

    // Check cache first (unless skipping)
    if (!skipCache) {
      const cached = cacheService.get<StockQuote>(cacheKey);
      if (cached) {
        return cached;
      }

      // Check Redis (L2 cache) - survives server restarts
      try {
        const redisQuote = await redisService.getLatestQuote(symbol);
        if (redisQuote) {
          const quote: StockQuote = {
            symbol,
            currentPrice: redisQuote.currentPrice,
            change: redisQuote.change,
            changePercent: redisQuote.changePercent,
            highPrice: redisQuote.high,
            lowPrice: redisQuote.low,
            openPrice: redisQuote.open,
            previousClose: redisQuote.previousClose,
            volume: redisQuote.volume,
            timestamp: Math.floor(redisQuote.timestamp / 1000), // Convert ms to seconds
          };
          // Also cache in memory for faster access
          cacheService.set(cacheKey, quote, 60);
          logger.info(`[Finnhub] Serving ${symbol} from Redis cache (post-restart recovery)`);
          return quote;
        }
      } catch (error) {
        // Redis error, continue to DB fallback
      }

      // Check database (L3 cache) - latest_quotes table
      try {
        const dbQuote = await databaseService.getLatestQuote(symbol);
        if (dbQuote) {
          const quote: StockQuote = {
            symbol,
            currentPrice: dbQuote.currentPrice,
            change: dbQuote.change,
            changePercent: dbQuote.changePercent,
            highPrice: dbQuote.highPrice || 0,
            lowPrice: dbQuote.lowPrice || 0,
            openPrice: dbQuote.openPrice || 0,
            previousClose: dbQuote.previousClose || 0,
            volume: dbQuote.volume || 0,
            timestamp: new Date(dbQuote.timestamp).getTime() / 1000,
          };
          // Also cache in memory
          cacheService.set(cacheKey, quote, 60);
          logger.info(`[Finnhub] Serving ${symbol} from database (post-restart recovery)`);
          return quote;
        }
      } catch (error) {
        // DB error, continue to API
      }
    }

    // Check if market is closed - if so and we have cached data, serve it without API call
    // This preserves API quota during weekends, holidays, and after-hours
    if (!isMarketOpen()) {
      // Try to get any cached data (even expired) since prices don't change when market is closed
      const l1Cached = cacheService.get<StockQuote>(cacheKey);
      if (l1Cached) {
        logger.info(`[Finnhub] Market closed - serving L1 cached data for ${symbol} without API call`);
        // Mark as market closed - serving last known price
        return { ...l1Cached, isMarketClosed: true };
      }

      // Check L2 (Redis) for cached data
      try {
        const redisQuote = await redisService.getLatestQuote(symbol);
        if (redisQuote) {
          const quote: StockQuote = {
            symbol,
            currentPrice: redisQuote.currentPrice,
            change: redisQuote.change,
            changePercent: redisQuote.changePercent,
            highPrice: redisQuote.high,
            lowPrice: redisQuote.low,
            openPrice: redisQuote.open,
            previousClose: redisQuote.previousClose,
            volume: redisQuote.volume,
            timestamp: Math.floor(redisQuote.timestamp / 1000), // Convert ms to seconds (Redis stores ms; StockQuote.timestamp is seconds)
          };
          cacheService.set(cacheKey, quote, 60);
          logger.info(`[Finnhub] Market closed - serving Redis cached data for ${symbol} without API call`);
          // Mark as market closed - serving last known price
          return { ...quote, isMarketClosed: true };
        }
      } catch (error) {
        // Redis error, continue
      }

      // Check L3 (database) for cached data
      try {
        const dbQuote = await databaseService.getLatestQuote(symbol);
        if (dbQuote) {
          const quote: StockQuote = {
            symbol,
            currentPrice: dbQuote.currentPrice,
            change: dbQuote.change,
            changePercent: dbQuote.changePercent,
            highPrice: dbQuote.highPrice || 0,
            lowPrice: dbQuote.lowPrice || 0,
            openPrice: dbQuote.openPrice || 0,
            previousClose: dbQuote.previousClose || 0,
            volume: dbQuote.volume || 0,
            timestamp: new Date(dbQuote.timestamp).getTime() / 1000,
          };
          cacheService.set(cacheKey, quote, 60);
          logger.info(`[Finnhub] Market closed - serving database cached data for ${symbol} without API call`);
          // Mark as market closed - serving last known price
          return { ...quote, isMarketClosed: true };
        }
      } catch (error) {
        // DB error, continue
      }

      // Market is closed but we have no cached data - we must fetch
      logger.info(`[Finnhub] Market closed but no cached data for ${symbol} - fetching from API`);
    }

    // Check rate limit before making request
    if (!finnhubRateLimiter.canMakeCall()) {
      logger.info(`[Finnhub] Rate limit reached, serving cached data for ${symbol}`);
      // Return cached data even if expired, rather than fail
      const expired = cacheService.get<StockQuote>(cacheKey);
      if (expired) {
        // Mark as cached data
        return { ...expired, isCached: true };
      }
      throw new Error('Rate limit exceeded and no cached data available');
    }

    try {
      // Token already reserved by the canMakeCall() pre-check above —
      // pass false so fetchFromApi does not charge a second token.
      const data = await this.fetchFromApi<FinnhubQuote>(`/quote?symbol=${symbol}`, false);

      if (!data) {
        return null;
      }

      const quote: StockQuote = {
        symbol,
        currentPrice: data.c,
        change: data.d,
        changePercent: data.dp,
        highPrice: data.h,
        lowPrice: data.l,
        openPrice: data.o,
        previousClose: data.pc,
        volume: data.v || 0,
        timestamp: data.t,
        isCached: false, // Fresh data from API
      };

      // Cache the result
      const ttl = parseInt(process.env.CACHE_TTL_SECONDS || '60', 10);
      cacheService.set(cacheKey, quote, ttl);

      return quote;
    } catch (error) {
      // If we hit rate limit, try to return cached data
      if (error instanceof Error && error.message.includes('Rate limit')) {
        const cached = cacheService.get<StockQuote>(cacheKey);
        if (cached) {
          logger.info(`[Finnhub] Returning cached data for ${symbol} due to rate limit`);
          // Mark as cached data
          return { ...cached, isCached: true };
        }
      }

      logger.error(`[Finnhub] Error fetching quote for ${symbol}:`, error);
      return null;
    }
  }

  async getCompanyProfile(symbol: string): Promise<FinnhubProfile | null> {
    const cacheKey = `profile:${symbol}`;

    const cached = cacheService.get<FinnhubProfile>(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const data = await this.fetchFromApi<FinnhubProfile>(`/stock/profile2?symbol=${symbol}`, true);

      if (!data?.name) {
        return null;
      }

      cacheService.set(cacheKey, data, 3600); // Profile data changes less frequently

      return data;
    } catch (error) {
      logger.error(`[Finnhub] Error fetching profile for ${symbol}:`, error);
      return null;
    }
  }

  /**
   * Get multiple quotes with rate limit awareness and batching
   * Respects market hours - skips API calls when market is closed and cached data exists
   */
  async getQuotes(symbols: string[], options: { batchSize?: number; delayMs?: number } = {}): Promise<StockQuote[]> {
    const { batchSize = 5, delayMs = 200 } = options;
    const results: StockQuote[] = [];
    let rateLimitReached = false;

    // Check if market is closed - if so, serve all from cache to preserve API quota
    if (!isMarketOpen()) {
      const marketStatus = getMarketStatus();
      logger.info(`[Finnhub] Market closed (${marketStatus.message}). Serving ${symbols.length} symbols from cache to preserve API quota.`);

      let fromL1 = 0, fromL2 = 0, fromL3 = 0, _missing = 0;

      for (const symbol of symbols) {
        const cacheKey = `quote:${symbol}`;

        // Check L1 cache first
        const l1Cached = cacheService.get<StockQuote>(cacheKey);
        if (l1Cached) {
          results.push({ ...l1Cached, isMarketClosed: true }); // Mark as market closed
          fromL1++;
          continue;
        }

        // Try L2 (Redis)
        try {
          const redisQuote = await redisService.getLatestQuote(symbol);
          if (redisQuote) {
            const quote: StockQuote = {
              symbol,
              currentPrice: redisQuote.currentPrice,
              change: redisQuote.change,
              changePercent: redisQuote.changePercent,
              highPrice: redisQuote.high,
              lowPrice: redisQuote.low,
              openPrice: redisQuote.open,
              previousClose: redisQuote.previousClose,
              volume: redisQuote.volume,
              timestamp: Math.floor(redisQuote.timestamp / 1000), // Convert ms to seconds
            };
            cacheService.set(cacheKey, quote, 60);
            results.push({ ...quote, isMarketClosed: true }); // Mark as market closed
            fromL2++;
            continue;
          }
        } catch (error) {
          // Redis error, continue to L3
        }

        // Try L3 (database)
        try {
          const dbQuote = await databaseService.getLatestQuote(symbol);
          if (dbQuote) {
            const quote: StockQuote = {
              symbol,
              currentPrice: dbQuote.currentPrice,
              change: dbQuote.change,
              changePercent: dbQuote.changePercent,
              highPrice: dbQuote.highPrice || 0,
              lowPrice: dbQuote.lowPrice || 0,
              openPrice: dbQuote.openPrice || 0,
              previousClose: dbQuote.previousClose || 0,
              volume: dbQuote.volume || 0,
              timestamp: new Date(dbQuote.timestamp).getTime() / 1000,
            };
            cacheService.set(cacheKey, quote, 60);
            results.push({ ...quote, isMarketClosed: true }); // Mark as market closed
            fromL3++;
            continue;
          }
        } catch (error) {
          // DB error
        }

        // No cached data found - must fetch even though market is closed
        _missing++;
        logger.info(`[Finnhub] No cached data for ${symbol} - will fetch from API despite market being closed`);
      }

      // If we got all symbols from cache, return early
      if (results.length === symbols.length) {
        logger.info(`[Finnhub] All ${symbols.length} symbols served from cache (L1: ${fromL1}, L2: ${fromL2}, L3: ${fromL3}). API quota preserved.`);
        return results;
      }

      // Otherwise, we need to fetch the missing symbols directly
      const fetchedSymbols = results.map((r) => r.symbol);
      const missingSymbols = symbols.filter((s) => !fetchedSymbols.includes(s));
      logger.info(`[Finnhub] ${missingSymbols.length} symbols missing from cache, fetching from API despite market being closed...`);

      // Fetch missing symbols directly (don't recurse - that would cause infinite loop)
      // Process in batches with rate limiting
      for (let i = 0; i < missingSymbols.length; i += batchSize) {
        const batch = missingSymbols.slice(i, i + batchSize);

        // Check rate limit before fetching
        const stats = finnhubRateLimiter.getStats();
        if (stats.callsRemaining < batch.length) {
          logger.warn(`[Finnhub] Rate limit too low for missing symbols batch. Skipping ${batch.length} symbols.`);
          break;
        }

        const batchPromises = batch.map(async (symbol) => {
          const quote = await this.getQuote(symbol); // Use cache if available
          return quote;
        });

        const batchResults = await Promise.all(batchPromises);
        results.push(...batchResults.filter((q): q is StockQuote => q !== null));

        // Delay between batches
        if (i + batchSize < missingSymbols.length && delayMs > 0) {
          await this.sleep(delayMs);
        }
      }

      return results;
    }

    // Market is open - process normally with rate limiting
    // Process in batches to avoid rate limit spikes
    for (let i = 0; i < symbols.length; i += batchSize) {
      const batch = symbols.slice(i, i + batchSize);

      // Check if we can make these calls
      const stats = finnhubRateLimiter.getStats();

      if (rateLimitReached || stats.callsRemaining < batch.length) {
        if (!rateLimitReached) {
          logger.warn(`[Finnhub] Rate limit reached. Remaining: ${stats.callsRemaining}, Needed for batch: ${batch.length}. Serving cached data for remaining symbols.`);
          rateLimitReached = true;
        }

        // Try to get ALL remaining symbols from cache
        const remainingSymbols = symbols.slice(i);
        logger.info(`[Finnhub] Fetching ${remainingSymbols.length} symbols from cache...`);

        for (const symbol of remainingSymbols) {
          const cached = cacheService.get<StockQuote>(`quote:${symbol}`);
          if (cached) {
            // Mark as cached data due to rate limiting
            results.push({ ...cached, isCached: true });
          } else {
            logger.warn(`[Finnhub] No cached data available for ${symbol}`);
          }
        }

        break; // Stop processing more batches - we've handled all remaining symbols from cache
      }

      // Process this batch normally
      const batchPromises = batch.map(async (symbol) => {
        const quote = await this.getQuote(symbol); // Allow cache for normal flow
        return quote;
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults.filter((q): q is StockQuote => q !== null));

      // Delay between batches to smooth out requests
      if (i + batchSize < symbols.length && delayMs > 0) {
        await this.sleep(delayMs);
      }
    }

    return results;
  }

  /**
   * Get historical candles from Finnhub
   * Used for backfilling when database has no data
   */
  async getHistoricalCandles(
    symbol: string,
    resolution: '1' | '5' | '15' | '30' | '60' | 'D' | 'W' | 'M',
    from: number, // Unix timestamp
    to: number, // Unix timestamp
  ): Promise<Array<{ t: number; o: number; h: number; l: number; c: number; v: number }> | null> {
    // Check rate limit first
    if (!finnhubRateLimiter.canMakeCall()) {
      logger.info(`[Finnhub] Rate limit reached, skipping historical fetch for ${symbol}`);
      return null;
    }

    try {
      const fromStr = Math.floor(from);
      const toStr = Math.floor(to);

      logger.info(`[Finnhub] Fetching candles for ${symbol}: ${resolution} from ${new Date(fromStr * 1000).toISOString()} to ${new Date(toStr * 1000).toISOString()}`);

      // Token already reserved by the canMakeCall() pre-check above —
      // pass false so fetchFromApi does not charge a second token.
      const data = await this.fetchFromApi<{
        c: number[]; // Close prices
        h: number[]; // High prices
        l: number[]; // Low prices
        o: number[]; // Open prices
        t: number[]; // Timestamps
        v: number[]; // Volumes
        s: string; // Status
      }>(`/stock/candle?symbol=${symbol}&resolution=${resolution}&from=${fromStr}&to=${toStr}`, false);

      logger.info(`[Finnhub] Response for ${symbol}: status=${data?.s}, candles=${data?.c?.length || 0}`);

      if (!data || data.s === 'no_data' || !data.c || data.c.length === 0) {
        logger.info(`[Finnhub] No historical data for ${symbol}: ${data?.s || 'null response'}`);
        return [];
      }

      // Transform array format to candle objects
      const candles = data.t.map((timestamp, i) => ({
        t: timestamp * 1000, // Convert to milliseconds
        o: data.o[i],
        h: data.h[i],
        l: data.l[i],
        c: data.c[i],
        v: data.v[i],
      }));

      logger.info(`[Finnhub] Fetched ${candles.length} candles for ${symbol} (date range: ${new Date(candles[0].t).toISOString()} to ${new Date(candles[candles.length - 1].t).toISOString()})`);
      return candles;
    } catch (error) {
      logger.error(`[Finnhub] Error fetching historical candles for ${symbol}:`, error);
      return null;
    }
  }

  /**
   * Get stock splits for a symbol from Finnhub (/stock/split).
   *
   * NOTE: this endpoint is premium-only ("Premium required" in Finnhub's
   * own API spec) — on the app's free key it returns 403. A 403 is
   * permanent for this key, so it is re-thrown: callers must treat it as
   * "unavailable, back off" and fall back to the curated KNOWN_SPLITS
   * registry (see splitService). Every other failure is transient
   * (rate limit, network) and returns null, so the caller retries on the
   * next cache expiry instead of backing off for a week.
   */
  async getStockSplits(symbol: string, from: string, to: string): Promise<StockSplit[] | null> {
    try {
      const data = await this.fetchFromApi<Array<{
        symbol: string;
        date: string;
        fromFactor: number;
        toFactor: number;
      }>>(`/stock/split?symbol=${symbol}&from=${from}&to=${to}`);

      if (!data) { return null; }

      return data
        .filter((s) => s?.symbol && s?.date && s.fromFactor > 0 && s.toFactor > 0)
        .map((s) => ({
          symbol: s.symbol.toUpperCase(),
          date: s.date,
          fromFactor: s.fromFactor,
          toFactor: s.toFactor,
        }));
    } catch (error) {
      // fetchFromApi throws `Finnhub API error: 403 - ...` for a 403.
      // Re-throw it (and only it) so splitService can distinguish the
      // permanent premium-only case from a transient failure.
      if (error instanceof Error && error.message.startsWith('Finnhub API error: 403')) {
        throw error;
      }
      logger.error(`[Finnhub] Error fetching splits for ${symbol}:`, error);
      return null;
    }
  }

  /**
   * Get earnings calendar for a date range
   * Returns earnings events filtered to tracked stocks
   *
   * NOTE: We query per-symbol because Finnhub's bulk calendar endpoint
   * caps results at ~1500 events. During busy earnings seasons, this
   * causes tracked stocks to be silently truncated from the response.
   *
   * Each symbol is cached individually so progress is never lost mid-loop.
   * If rate limited, we wait for the window to reset and retry the same
   * symbol rather than skipping it.
   */
  async getEarningsCalendar(from: string, to: string): Promise<EarningsEvent[]> {
    const aggregateCacheKey = `earnings:${from}:${to}`;
    const redisAggregateKey = `aipulse:earnings:aggregate:${from}:${to}`;

    // Fast path 1: L1 memory cache
    const cached = cacheService.get<EarningsEvent[]>(aggregateCacheKey);
    if (cached) {
      logger.info(`[Finnhub] Serving earnings calendar from L1 memory cache (${cached.length} events)`);
      return cached;
    }

    // Fast path 2: L2 Redis cache (survives container restarts)
    const redisCached = await redisService.getJson<EarningsEvent[]>(redisAggregateKey);
    if (redisCached) {
      // Promote to L1 for faster access
      cacheService.set(aggregateCacheKey, redisCached, 86400);
      logger.info(`[Finnhub] Serving earnings calendar from L2 Redis cache (${redisCached.length} events)`);
      return redisCached;
    }

    const allEvents: EarningsEvent[] = [];
    const missingSymbols: string[] = [];

    // Phase 1: Pull already-cached per-symbol results (L1 then L2)
    for (const symbol of TRACKED_STOCKS) {
      const symbolCacheKey = `earnings:symbol:${symbol}:${from}:${to}`;
      const redisSymbolKey = `aipulse:earnings:symbol:${symbol}:${from}:${to}`;

      const symbolCached = cacheService.get<EarningsEvent[]>(symbolCacheKey);
      if (symbolCached) {
        allEvents.push(...symbolCached);
        continue;
      }

      const redisSymbolCached = await redisService.getJson<EarningsEvent[]>(redisSymbolKey);
      if (redisSymbolCached) {
        cacheService.set(symbolCacheKey, redisSymbolCached, 86400);
        allEvents.push(...redisSymbolCached);
      } else {
        missingSymbols.push(symbol);
      }
    }

    if (missingSymbols.length === 0) {
      // Everything was cached individually — cache aggregate and return
      cacheService.set(aggregateCacheKey, allEvents, 86400);
      await redisService.setJson(redisAggregateKey, allEvents, 86400);
      logger.info(`[Finnhub] Earnings calendar fully cached (${allEvents.length} events)`);
      return allEvents;
    }

    // Phase 2: Fetch missing symbols with rate-limit resilience
    for (let i = 0; i < missingSymbols.length; i++) {
      const symbol = missingSymbols[i];
      let attempts = 0;
      const maxAttempts = 3;
      let fetched = false;

      while (attempts < maxAttempts && !fetched) {
        // If we're at the limit, wait for the window to reset before trying
        const stats = finnhubRateLimiter.getStats();
        if (stats.callsRemaining === 0) {
          const delay = finnhubRateLimiter.getRecommendedDelayMs();
          logger.info(
            `[Finnhub] Rate limit window full (${stats.callsInCurrentWindow}/${stats.callsInCurrentWindow + stats.callsRemaining}), waiting ${delay}ms before fetching ${symbol}...`,
          );
          await this.sleep(delay + 100);
        }

        try {
          const data = await this.fetchFromApi<{
            earningsCalendar: FinnhubEarningsCalendar[];
          }>(`/calendar/earnings?from=${from}&to=${to}&symbol=${symbol}`);

          const events: EarningsEvent[] = (data?.earningsCalendar || []).map((e) => ({
            symbol: e.symbol,
            date: e.date,
            epsEstimate: e.epsEstimate,
            epsActual: e.epsActual,
            revenueEstimate: e.revenueEstimate,
            revenueActual: e.revenueActual,
            hour: e.hour === 'bmo' ? 'bmo' : e.hour === 'amc' ? 'amc' : null,
          }));

          // Cache to L1 (memory) + L2 (Redis) immediately so progress survives crashes / restarts
          const symbolCacheKey = `earnings:symbol:${symbol}:${from}:${to}`;
          const redisSymbolKey = `aipulse:earnings:symbol:${symbol}:${from}:${to}`;
          cacheService.set(symbolCacheKey, events, 86400);
          await redisService.setJson(redisSymbolKey, events, 86400);

          allEvents.push(...events);
          fetched = true;
        } catch (error) {
          attempts++;
          if (error instanceof Error && error.message.includes('Rate limit exceeded')) {
            if (attempts >= maxAttempts) {
              logger.warn(`[Finnhub] Rate limit persists for ${symbol} after ${maxAttempts} attempts, skipping`);
              break;
            }
            const delay = finnhubRateLimiter.getRecommendedDelayMs();
            if (delay > 0) {
              logger.info(
                `[Finnhub] Rate limited on ${symbol}, waiting ${delay}ms (attempt ${attempts}/${maxAttempts})...`,
              );
              await this.sleep(delay + 100);
            }
          } else {
            logger.error(`[Finnhub] Error fetching earnings for ${symbol}:`, error);
            break;
          }
        }
      }

      // Small delay between requests to smooth out load
      if (i < missingSymbols.length - 1) {
        await this.sleep(200);
      }
    }

    // Cache the fully assembled calendar to L1 + L2
    cacheService.set(aggregateCacheKey, allEvents, 86400);
    await redisService.setJson(redisAggregateKey, allEvents, 86400);
    logger.info(
      `[Finnhub] Fetched ${allEvents.length} earnings events (${TRACKED_STOCKS.length - missingSymbols.length} from cache, ${missingSymbols.length} fetched live)`,
    );

    return allEvents;
  }

  /**
   * Get current rate limit status
   */
  getRateLimitStatus(): UsageStats & { percentUsed: number; callsRemaining: number } {
    return finnhubRateLimiter.getStats();
  }

  /** Live rate-limit configuration (max calls/min, warning threshold). */
  getRateLimitConfig(): { maxCallsPerMinute: number; warningThreshold: number } {
    return finnhubRateLimiter.getConfig();
  }

  isConfigured(): boolean {
    const apiKey = this.getApiKey();
    return !!apiKey && apiKey !== 'your_finnhub_api_key_here';
  }
}

export const finnhubService = new FinnhubService();
