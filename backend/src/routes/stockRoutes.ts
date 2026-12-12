import { TRACKED_STOCKS, isTrackedStock } from '@aipulse/shared';
import { isMarketOpen, isTradingDay, getMarketStatus, getTradingDayBounds, getPreviousTradingDayBounds, getNextTradingDay, getHolidayName, adjustCandlesForSplits } from '@aipulse/shared';
import { Router } from 'express';

import { requireAdmin } from '../middleware/requireAdmin';
import { getCachedQuote, getAllCachedQuotes } from '../services/cacheLookupService';
import { cacheService } from '../services/cacheService';
import { candleBufferService } from '../services/candleBufferService';
import { databaseService } from '../services/databaseService';
import { finnhubService } from '../services/finnhubService';
import { gapDetectionService } from '../services/gapDetectionService';
import { redisService, type RedisCandle } from '../services/redisService';
import { splitService } from '../services/splitService';
import { logger } from '../utils/logger';


import type { HistoryResponse, CandleData, FlushResult, StockSplit } from '../types';

/**
 * Aggregate candles to a higher resolution (5m, 10m, 30m, 4h, 1d).
 * This is used when merging Redis 1m data with DB data for chart freshness,
 * and to build daily bars from adjusted 1h rows (see the history handler:
 * native 1d aggregates bucket by UTC day, which mis-dates the split
 * ex-date bucket). Buckets are UTC-aligned; for 1d that is sound because
 * a trading session (09:30-16:00 ET) never crosses a UTC midnight, so all
 * of one session's candles land in one daily bucket.
 */
function aggregateCandles(candles: CandleData[], targetResolution: string): CandleData[] {
  const resolutionMs: Record<string, number> = {
    '5m': 5 * 60 * 1000,
    '10m': 10 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
  };

  const bucketSize = resolutionMs[targetResolution];
  if (!bucketSize || candles.length === 0) {
    return candles;
  }

  const buckets = new Map<number, CandleData>();

  for (const candle of candles) {
    // Round timestamp to bucket start
    const bucketTime = Math.floor(candle.t / bucketSize) * bucketSize;

    const existing = buckets.get(bucketTime);
    if (existing) {
      // Aggregate: first open, max high, min low, last close, sum volume
      existing.h = Math.max(existing.h, candle.h);
      existing.l = Math.min(existing.l, candle.l);
      existing.c = candle.c; // Last close wins
      existing.v = (existing.v || 0) + (candle.v || 0);
    } else {
      // First candle in bucket
      buckets.set(bucketTime, {
        t: bucketTime,
        o: candle.o,
        h: candle.h,
        l: candle.l,
        c: candle.c,
        v: candle.v || 0,
      });
    }
  }

  // Convert map to sorted array
  return Array.from(buckets.values()).sort((a, b) => a.t - b.t);
}

const router = Router();

// Reject unknown symbols before any handler can forward them to
// Finnhub (B11): arbitrary strings used to burn API quota.
router.param('symbol', (req, res, next, symbol) => {
  const upperSymbol = symbol.toUpperCase();
  if (!isTrackedStock(upperSymbol)) {
    res.status(400).json({
      success: false,
      error: `Unknown symbol: ${upperSymbol}. Tracked symbols: ${TRACKED_STOCKS.join(', ')}`,
    });
    return;
  }
  req.params.symbol = upperSymbol;
  next();
});

// Get all tracked stocks quotes
router.get('/stocks', async (_req, res) => {
  try {
    // Check if market is closed - if so, serve from cache only
    if (!isMarketOpen()) {
      const marketStatus = getMarketStatus();
      logger.info(`[API] Market closed (${marketStatus.message}) - serving all stocks from cache`);

      const cachedResults = await getAllCachedQuotes(TRACKED_STOCKS);

      // If we have cached data for all stocks, return it with market closed flag
      if (cachedResults.length === TRACKED_STOCKS.length) {
        // Add isMarketClosed flag since we're serving from cache when market is closed
        const cachedQuotes = cachedResults.map((r) => ({ ...r.quote, isMarketClosed: true }));
        return res.json({
          success: true,
          data: cachedQuotes,
          count: cachedQuotes.length,
          cached: true,
          marketStatus: marketStatus.message,
          timestamp: Date.now(),
        });
      }

      // Some symbols missing from cache - fall through to API call
      logger.info(`[API] Only ${cachedResults.length}/${TRACKED_STOCKS.length} symbols in cache, fetching missing from API`);
    }

    const quotes = await finnhubService.getQuotes([...TRACKED_STOCKS]);

    return res.json({
      success: true,
      data: quotes,
      count: quotes.length,
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error('[API] Error fetching stocks:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch stock data',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Get quote for specific symbol
router.get('/stocks/:symbol', async (req, res) => {
  const { symbol } = req.params;
  const uppercaseSymbol = symbol.toUpperCase();

  try {
    // Check if market is closed - if so, try cache first
    if (!isMarketOpen()) {
      const marketStatus = getMarketStatus();
      const cachedResult = await getCachedQuote(uppercaseSymbol);

      if (cachedResult) {
        logger.info(`[API] Market closed - serving ${uppercaseSymbol} from cache (${cachedResult.source})`);
        return res.json({
          success: true,
          data: { ...cachedResult.quote, isMarketClosed: true },
          cached: true,
          marketStatus: marketStatus.message,
          timestamp: Date.now(),
        });
      }

      // No cached data - fall through to API call
      logger.info(`[API] Market closed but no cache for ${uppercaseSymbol} - fetching from API`);
    }

    const quote = await finnhubService.getQuote(uppercaseSymbol);

    return res.json({
      success: true,
      data: quote,
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error(`[API] Error fetching ${uppercaseSymbol}:`, error);
    return res.status(500).json({
      success: false,
      error: `Failed to fetch data for ${uppercaseSymbol}`,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Get company profile
router.get('/profile/:symbol', async (req, res) => {
  const { symbol } = req.params;
  const uppercaseSymbol = symbol.toUpperCase();

  try {
    const profile = await finnhubService.getCompanyProfile(uppercaseSymbol);

    if (!profile) {
      return res.status(404).json({
        success: false,
        error: `Profile not found for ${uppercaseSymbol}`,
      });
    }

    return res.json({
      success: true,
      data: {
        symbol: uppercaseSymbol,
        ...profile,
      },
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error(`[API] Error fetching profile for ${uppercaseSymbol}:`, error);
    return res.status(500).json({
      success: false,
      error: `Failed to fetch profile for ${uppercaseSymbol}`,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Clear cache (admin endpoint)
router.post('/cache/clear', requireAdmin, async (_req, res) => {
  cacheService.flush();

  // Also clear persistent Redis earnings cache so fresh data is fetched
  await redisService.clearPattern('aipulse:earnings:*');

  res.json({
    success: true,
    message: 'Cache cleared successfully (L1 memory + L2 Redis earnings)',
    timestamp: Date.now(),
  });
});

// Rate limit status
router.get('/rate-limit', (_req, res) => {
  const status = finnhubService.getRateLimitStatus();

  res.json({
    success: true,
    data: {
      ...status,
      maxPerMinute: finnhubService.getRateLimitConfig().maxCallsPerMinute,
      tier: 'free',
    },
    timestamp: Date.now(),
  });
});

// Get historical price data for a symbol
router.get('/stocks/:symbol/history', async (req, res) => {
  const { symbol } = req.params;
  const uppercaseSymbol = symbol.toUpperCase();

  // Parse query parameters
  const range = (req.query.range as string) || '7d';
  // Chart resolution strategy (trading-hours focused, not 24h):
  // - 1D: 5m resolution (granular intraday view, ~78 points for 6.5h trading day)
  // - 7D: 30m resolution (30-min buckets, ~91 points for 6.5h × 7 days)
  // - 30D: 1h resolution (hourly candles from aggregates, ~195 points for 30 days)
  // - 3M (90d): 1d resolution (daily bars, ~63 points for 90 calendar days)
  // - 6M (180d): 1d resolution (daily bars, ~126 points for 180 calendar days)
  // - 1Y (365d): 1d resolution (daily bars, ~252 points for 365 calendar days;
  //   the legacy '1y' alias resolves the same way)
  let resolution = (req.query.resolution as '1m' | '5m' | '10m' | '30m' | '1h' | '4h' | '1d');
  if (!resolution) {
    switch (range) {
      case '1d':
        resolution = '5m';
        break;
      case '7d':
        resolution = '30m';
        break;
      case '30d':
        resolution = '1h';
        break;
      case '90d':
      case '180d':
      case '365d':
      case '1y':
        resolution = '1d';
        break;
      default:
        resolution = '1h';
    }
  }

  // Use client's timestamp if provided (for timezone-aware ranges), otherwise use server time
  // Protect against clients with wrong system time or malicious future dates
  const MAX_TIME_DRIFT_MS = 24 * 60 * 60 * 1000; // 1 day tolerance
  const clientNow = req.query.now ? new Date(parseInt(req.query.now as string, 10)) : null;

  let now: Date;
  if (clientNow) {
    const drift = Math.abs(clientNow.getTime() - Date.now());
    if (drift > MAX_TIME_DRIFT_MS) {
      logger.warn(`[API] Rejecting suspicious client time (drift: ${Math.round(drift / 1000 / 60)}min), using server time`);
      now = new Date();
    } else {
      now = clientNow;
    }
  } else {
    now = new Date();
  }
  let from: Date;
  let to: Date = now;

  switch (range) {
    case '1d': {
      // 1D view: Show the last trading day's market hours (9:30 AM ET to the day's close)
      // If market is open, show current trading day from market open
      // If market is closed, show the most recent completed trading day
      if (isMarketOpen(now)) {
        // Market is open - show from today's market open to now
        const bounds = getTradingDayBounds(now);
        ({ from } = bounds);
      } else {
        // Market is closed - show the most recent completed trading day
        if (isTradingDay(now)) {
          // Today is a trading day and market has closed - show today's data
          const bounds = getTradingDayBounds(now);
          ({ from, to } = bounds);
        } else {
          // Today is not a trading day (weekend/holiday) - show previous trading day
          const bounds = getPreviousTradingDayBounds(now);
          ({ from, to } = bounds);
        }
      }
      break;
    }
    case '7d':
      from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      break;
    case '30d':
      from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      break;
    case '90d':
      from = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      break;
    case '180d':
      from = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
      break;
    case '365d':
    case '1y':
      from = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
      break;
    default: {
      // Try to parse as number of days
      const days = parseInt(range, 10);
      if (!isNaN(days)) {
        from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
      } else {
        from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      }
      break;
    }
  }

  // Resolutions that need to be generated from 1m data
  const generatedResolutions = ['5m', '10m', '30m', '4h'];
  const isGeneratedResolution = generatedResolutions.includes(resolution);

  // Resolution to fetch from the DB. Native '1d' aggregates bucket by UTC
  // day, so the split ex-date bucket starts 2026-11-20 00:00Z = 19:00 ET
  // on 19 Nov — its ET date is before the ex-date, so split adjustment
  // divides it a second time (PR #47 review: the 20 Nov SNDK bar read
  // 10.12 instead of 80.98, a new -89%/+705% cliff). So '1d' is generated
  // from 1h rows instead, like the other generated resolutions: hourly UTC
  // buckets align to ET hours, so per-candle dating is sound, and the
  // daily bar is built from already-adjusted hours. ~1.6k rows/symbol/year.
  const dbResolution = resolution === '1d' ? '1h' : resolution;

  try {
    // Fetch from database first. The data-range lookup (reported in
    // meta.dbRange) is independent of the candle query, so run them in
    // parallel instead of paying two serial DB roundtrips per request —
    // a range change is 15 of these at once.
    // Use smooth query for 1D view with 1h resolution: hourly data with current price appended
    const fetchDbCandles = (): Promise<Awaited<ReturnType<typeof databaseService.getCandles>>> => {
      if (range === '1d' && resolution === '1h') {
        // Smooth: 1h aggregates with latest real-time price (no jagged minute data)
        return databaseService.getSmooth1DCandles(uppercaseSymbol, from, to);
      }
      if (isGeneratedResolution) {
        // For generated resolutions (5m, 10m, 30m, 4h), fetch 1m first
        // We'll merge with Redis and aggregate in JS for fresh data
        return databaseService.getCandles(uppercaseSymbol, from, to, '1m');
      }
      // '1h' fetches the hourly aggregates; '1d' fetches 1h too (see
      // dbResolution above) and is aggregated to days after adjustment.
      return databaseService.getCandles(uppercaseSymbol, from, to, dbResolution);
    };
    const [dataRange, initialDbCandles] = await Promise.all([
      databaseService.getDataRange(uppercaseSymbol),
      fetchDbCandles(),
    ]);
    let dbCandles = initialDbCandles;

    // If no data in DB and Finnhub is configured, fetch from API
    // BUT: Only fetch if rate limit allows (save calls for real-time data)
    // NOTE: Historical fetching requires paid Finnhub tier (free tier = 403 Forbidden)
    // This is DISABLED by default - only enabled for users with paid Finnhub tier
    // who want to backfill historical data instead of waiting for collector
    let fetchedFromApi = false;
    const rateLimitStatus = finnhubService.getRateLimitStatus();
    const enableHistoricalFetch = process.env.ENABLE_HISTORICAL_FETCH === 'true';

    if (dbCandles.length === 0 && finnhubService.isConfigured() && enableHistoricalFetch) {
      // Require at least 20 calls remaining to fetch historical (protect rate limit)
      if (rateLimitStatus.callsRemaining < 20) {
        logger.info(`[API] Skipping historical fetch for ${uppercaseSymbol} - rate limit too low (${rateLimitStatus.callsRemaining} remaining)`);
      } else {
        logger.info(`[API] No data in DB for ${uppercaseSymbol}, fetching from Finnhub...`);

        // Map resolution to Finnhub format
        const finnhubResolution: '60' | 'D' = resolution === '1d' ? 'D' : '60';

        try {
          // Fetch from Finnhub - ALWAYS use server time for API calls
          // Client time is only used for database queries, never external API
          const serverNow = new Date();
          const apiCandles = await finnhubService.getHistoricalCandles(
            uppercaseSymbol,
            finnhubResolution,
            from.getTime() / 1000,
            serverNow.getTime() / 1000,
          );

          if (apiCandles && apiCandles.length > 0) {
            // NOTE on splits: Finnhub daily candles arrive already
            // split-adjusted, while this app stores raw prices and adjusts
            // at read time (see the history handler below). If this path
            // ever runs with resolution 'D', those rows would be
            // double-adjusted on read — un-adjust them at insert (multiply
            // by getSplitAdjustmentFactor) before enabling it for 1d
            // ranges. The path is off by default, so this is dormant.
            const dbFormatCandles = apiCandles.map((c) => ({
              time: new Date(c.t),
              symbol: uppercaseSymbol,
              open: c.o,
              high: c.h,
              low: c.l,
              close: c.c,
              volume: c.v,
              source: 'finnhub' as const,
            }));

            await databaseService.insertCandles1m(dbFormatCandles);

            // Re-fetch from DB to get the stored data
            dbCandles = await databaseService.getCandles(uppercaseSymbol, from, now, dbResolution);
            fetchedFromApi = true;

            logger.info(`[API] Stored ${dbCandles.length} candles for ${uppercaseSymbol}`);
          }
        } catch (error) {
          // Silently fail on 403/429 errors - don't spam logs
          logger.info(`[API] Historical fetch failed for ${uppercaseSymbol}: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
      }
    } else if (dbCandles.length === 0 && finnhubService.isConfigured() && !enableHistoricalFetch) {
      // Historical fetching disabled (default for free tier)
      logger.info(`[API] Historical fetch disabled for ${uppercaseSymbol} (ENABLE_HISTORICAL_FETCH not set)`);
    }

    // Check if we have recent data in Redis and merge it with DB data
    // This ensures charts show the most recent data (Redis is updated every 30s, DB every 5min)
    const dbLatest = dbCandles.length > 0 ? dbCandles[dbCandles.length - 1].time.getTime() : 0;

    // Fetch from Redis only the tail the merge below can actually use:
    // candles newer than the last DB candle. Querying the whole window
    // pulled up to 7 days of 1m members (~1,950/symbol, each JSON.parse'd
    // in redisService.getCandles) and then discarded all but a handful.
    // Starting at dbLatest is behaviour-identical — the merge filter
    // (rc.time > dbLatest) already enforces exactly this cut — and with
    // no DB candles dbLatest is 0, so the full window is queried as
    // before.
    let redisCandles: RedisCandle[] = [];
    if (redisService.getConnectionStatus()) {
      try {
        const redisFrom = Math.max(from.getTime(), dbLatest);
        redisCandles = await redisService.getCandles(uppercaseSymbol, redisFrom, to.getTime());
      } catch (err) {
        logger.info(`[API] Redis fetch failed for ${uppercaseSymbol}:`, err);
      }
    }

    // Merge DB and Redis data:
    // - Use DB data for all candles up to dbLatest
    // - Use Redis data for candles after dbLatest (newer data not yet flushed to DB)
    const mergedCandles: CandleData[] = [];

    // Add all DB candles first
    for (const c of dbCandles) {
      mergedCandles.push({
        t: c.time.getTime(),
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
        v: c.volume,
      });
    }

    // Add Redis candles that are newer than the last DB candle
    const lastDbTimestamp = dbLatest;
    const newRedisCandles = redisCandles.filter((rc) => rc.time > lastDbTimestamp);

    for (const rc of newRedisCandles) {
      mergedCandles.push({
        t: rc.time,
        o: rc.open,
        h: rc.high,
        l: rc.low,
        c: rc.close,
        v: rc.volume,
      });
    }

    // Sort by timestamp to ensure proper order
    mergedCandles.sort((a, b) => a.t - b.t);

    // Adjust for stock splits before anything is charted or compared across
    // time. Stored candles are raw live-collected prices (Finnhub intraday
    // data is unadjusted for splits), so without this a split reads as a
    // cliff — SNDK's 8-for-1 on 20 Nov 2026 shows as an ~89% crash. The
    // adjustment is by candle date, so the merged realtime point (today,
    // post-split) is never touched, and the stored data needs no migration:
    // the cliff disappears the moment this ships. The same adjustment fixes
    // the frontend change% math (SectorHeatmap, CategoryPerformance), which
    // derives change from these candles.
    let splitsApplied: StockSplit[] = [];
    let adjustedCandles = mergedCandles;
    if (mergedCandles.length > 0) {
      try {
        const splits = await splitService.getSplits(uppercaseSymbol);
        if (splits.length > 0) {
          adjustedCandles = adjustCandlesForSplits(mergedCandles, splits);
          splitsApplied = splits;
        }
      } catch (error) {
        // Never fail a history request over splits: serve unadjusted.
        logger.warn(`[API] Split adjustment skipped for ${uppercaseSymbol}:`, error);
      }
    }

    // If we need to aggregate to a higher resolution (5m, 10m, 30m, 4h, 1d),
    // do it now. '1d' is aggregated from the adjusted 1h rows fetched above
    // (see dbResolution) — never from the native UTC-bucketed 1d aggregates.
    let finalCandles = adjustedCandles;
    if ((isGeneratedResolution || resolution === '1d') && adjustedCandles.length > 0) {
      finalCandles = aggregateCandles(adjustedCandles, resolution);
    }

    // Determine if we have partial data (using fallback to Redis)
    const isPartial = newRedisCandles.length > 0;

    const response: HistoryResponse = {
      symbol: uppercaseSymbol,
      resolution,
      from: from.toISOString(),
      to: to.toISOString(),
      candles: finalCandles,
      cached: !fetchedFromApi, // True if came from DB, false if fetched from API
      partial: isPartial,
    };

    res.json({
      success: true,
      data: response,
      meta: {
        dbRange: dataRange,
        totalCandles: finalCandles.length,
        fetchedFromApi,
        redisAugmented: isPartial, // Indicate that Redis data was merged
        splitsApplied: splitsApplied.map((s) => ({ date: s.date, fromFactor: s.fromFactor, toFactor: s.toFactor })),
      },
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error(`[API] Error fetching history for ${uppercaseSymbol}:`, error);
    res.status(500).json({
      success: false,
      error: `Failed to fetch history for ${uppercaseSymbol}`,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Admin: Manual flush cache to persistent storage (development use)
router.post('/admin/flush-cache', requireAdmin, async (_req, res) => {
  try {
    logger.info('[Admin] Manual cache flush requested');

    const result = await candleBufferService.manualFlush();

    const response: FlushResult = {
      l1ToRedis: result.l1ToRedis,
      redisToDb: result.redisToDb,
      timestamp: new Date().toISOString(),
      message: `Flushed ${result.l1ToRedis} L1 buffers and ${result.redisToDb} candles to persistent storage`,
    };

    res.json({
      success: true,
      data: response,
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error('[Admin] Error during manual flush:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to flush cache',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Admin: Get candle buffer stats
router.get('/admin/buffer-stats', requireAdmin, (_req, res) => {
  const stats = candleBufferService.getStats();

  res.json({
    success: true,
    data: stats,
    timestamp: Date.now(),
  });
});

// Get next trading day information
router.get('/market/next-trading-day', (_req, res) => {
  const nextTradingDay = getNextTradingDay();

  res.json({
    success: true,
    data: nextTradingDay,
    timestamp: Date.now(),
  });
});

// Get today's market status (holiday info, etc.)
router.get('/market/today-status', (_req, res) => {
  const now = new Date();
  const holidayName = getHolidayName(now);

  res.json({
    success: true,
    data: {
      isHoliday: holidayName !== null,
      holidayName,
      isTradingDay: isTradingDay(now),
    },
    timestamp: Date.now(),
  });
});

// Get earnings calendar for tracked stocks
router.get('/earnings', async (_req, res) => {
  try {
    // Default: fetch next 30 days of earnings
    const today = new Date();
    const from = today.toISOString().split('T')[0];
    const to = new Date(today.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const events = await finnhubService.getEarningsCalendar(from, to);

    res.json({
      success: true,
      data: events,
      count: events.length,
      range: { from, to },
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error('[API] Error fetching earnings calendar:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch earnings calendar',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Get collection gaps for all tracked symbols
router.get('/gaps', async (req, res) => {
  try {
    const range = (req.query.range as '1d' | '7d' | '30d') || '1d';
    const threshold = parseInt(req.query.threshold as string, 10) || 3;
    const summaryOnly = req.query.summary === 'true';

    if (summaryOnly) {
      const summary = await gapDetectionService.getSummary(range, threshold);
      res.json({
        success: true,
        data: summary,
        timestamp: Date.now(),
      });
      return;
    }

    const results = await gapDetectionService.detectGapsForAll(range, threshold);

    res.json({
      success: true,
      data: results,
      count: results.length,
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error('[API] Error detecting gaps:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to detect collection gaps',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Get collection gaps for a specific symbol
router.get('/gaps/:symbol', async (req, res) => {
  try {
    const { symbol } = req.params;
    const uppercaseSymbol = symbol.toUpperCase();
    const range = (req.query.range as '1d' | '7d' | '30d') || '1d';
    const threshold = parseInt(req.query.threshold as string, 10) || 3;

    const result = await gapDetectionService.detectGaps(uppercaseSymbol, range, threshold);

    res.json({
      success: true,
      data: result,
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error(`[API] Error detecting gaps for ${req.params.symbol}:`, error);
    res.status(500).json({
      success: false,
      error: `Failed to detect collection gaps for ${req.params.symbol}`,
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

export default router;
