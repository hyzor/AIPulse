import { TRACKED_STOCKS } from '@aipulse/shared';
import { isMarketOpen, getMarketStatus, isMarketClosingSoon, isMarketOpeningSoon } from '@aipulse/shared';

import { candleBufferService } from './candleBufferService';
import { finnhubService } from './finnhubService';
import { finnhubWebSocketService } from './finnhubWebSocketService';
import { logger } from '../utils/logger';

// Callback for notifying when historical data is updated
let onHistoricalUpdate: ((_symbol: string) => void) | null = null;

/**
 * Set callback for historical data updates
 * Called by server.ts to register WebSocket broadcast function
 */
export function setHistoricalUpdateCallback(callback: (_symbol: string) => void): void {
  onHistoricalUpdate = callback;
}

/**
 * Background Data Collection Service
 *
 * Continuously collects data for all tracked stocks during market hours.
 * - Runs independently of WebSocket clients
 * - Maximizes API usage within rate limits
 * - Stores data in TimescaleDB for historical charts
 * - Updates Redis for real-time serving
 */

class BackgroundCollector {
  private timer: NodeJS.Timeout | null = null;
  private isRunning: boolean = false;
  private lastCollectionTime: number = 0;
  private stats = {
    totalCollections: 0,
    totalCandlesCreated: 0,
    lastCollectionCount: 0,
    errors: 0,
  };

  // Collection interval in milliseconds
  // Default: 60s = 1 minute = ~60 calls/min for 18 stocks = 1,080 calls/hour
  // Well within 60/min = 3,600 calls/hour limit
  private readonly collectionInterval: number;

  // Batch size for API calls (how many stocks per batch)
  private readonly batchSize: number;

  // Delay between batches in milliseconds
  private readonly batchDelayMs: number;

  constructor() {
    // Parse config from environment
    this.collectionInterval = parseInt(
      process.env.BG_COLLECTION_INTERVAL_MS || '60000',
      10,
    );
    this.batchSize = parseInt(process.env.BG_COLLECTION_BATCH_SIZE || '6', 10);
    this.batchDelayMs = parseInt(process.env.BG_COLLECTION_BATCH_DELAY_MS || '1000', 10);

    logger.info(`[BackgroundCollector] Config: interval=${this.collectionInterval}ms, batchSize=${this.batchSize}, delay=${this.batchDelayMs}ms`);
  }

  /**
   * Start the background collection loop
   */
  start(): void {
    if (this.isRunning) {
      logger.info('[BackgroundCollector] Already running');
      return;
    }

    this.isRunning = true;
    logger.info('[BackgroundCollector] Starting background data collection...');

    // Immediate first collection if market is open
    if (isMarketOpen()) {
      logger.info('[BackgroundCollector] Market open - starting immediate collection');
      this.collectAll().catch((err) => {
        logger.error('[BackgroundCollector] Initial collection failed:', err);
      });
    } else {
      const status = getMarketStatus();
      logger.info(`[BackgroundCollector] Market closed (${status.message}) - will resume at market open`);
    }

    // Set up the collection interval
    this.timer = setInterval(() => {
      this.tick();
    }, this.collectionInterval);

    logger.info(`[BackgroundCollector] Collection loop started (interval: ${this.collectionInterval}ms)`);
  }

  /**
   * Stop the background collection loop
   */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
    logger.info('[BackgroundCollector] Stopped');
  }

  /**
   * Get current stats
   */
  getStats() {
    return { ...this.stats };
  }

  /**
   * Check if collector is running
   */
  isActive(): boolean {
    return this.isRunning;
  }

  /**
   * Main collection tick - called on each interval
   */
  private async tick(): Promise<void> {
    // Check if market is about to open (within 1 minute) - trigger immediate collection
    if (isMarketOpeningSoon(1)) {
      logger.info('[BackgroundCollector] Market opening soon - triggering opening bell collection');
      try {
        await this.collectAll();
        return; // Skip normal collection after opening fetch
      } catch (error) {
        logger.error('[BackgroundCollector] Opening collection failed:', error);
        this.stats.errors++;
      }
    }

    // Check if market is about to close (within 1 minute) - do final fetch
    if (isMarketClosingSoon(1)) {
      logger.info('[BackgroundCollector] Market closing soon - triggering final collection');
      try {
        await this.collectAll();
        return; // Skip normal collection after final fetch
      } catch (error) {
        logger.error('[BackgroundCollector] Final collection failed:', error);
        this.stats.errors++;
      }
    }

    // Skip if market is closed
    if (!isMarketOpen()) {
      return;
    }

    // Check if enough time has passed since last collection
    const now = Date.now();
    const timeSinceLastCollection = now - this.lastCollectionTime;

    if (timeSinceLastCollection < this.collectionInterval * 0.8) {
      // Too soon, skip this tick (prevents double-collection)
      return;
    }

    try {
      await this.collectAll();
    } catch (error) {
      logger.error('[BackgroundCollector] Collection failed:', error);
      this.stats.errors++;
    }
  }

  /**
   * Collect data for all tracked stocks
   */
  async collectAll(): Promise<number> {
    // When the Finnhub WebSocket feed is live, REST polling is redundant -
    // quotes and minute candles arrive via WS for free. Skipping preserves the
    // 60 calls/min budget. The collector automatically resumes if the WS drops.
    if (finnhubWebSocketService.isEnabled() && finnhubWebSocketService.isConnected()) {
      return 0;
    }

    const rateLimitStatus = finnhubService.getRateLimitStatus();

    // Check if we have enough API capacity
    // Need at least TRACKED_STOCKS.length calls + small buffer
    const minRequired = TRACKED_STOCKS.length + 5;
    if (rateLimitStatus.callsRemaining < minRequired) {
      logger.info(`[BackgroundCollector] Insufficient API capacity (${rateLimitStatus.callsRemaining}/${minRequired}), skipping collection`);
      return 0;
    }

    logger.info(`[BackgroundCollector] Collecting ${TRACKED_STOCKS.length} symbols (${rateLimitStatus.callsRemaining} API calls available)`);

    const symbols = [...TRACKED_STOCKS];
    let totalCollected = 0;
    let totalCandles = 0;

    // Process in batches to spread load and respect rate limits
    for (let i = 0; i < symbols.length; i += this.batchSize) {
      const batch = symbols.slice(i, i + this.batchSize);

      // Check rate limit before each batch
      const currentStatus = finnhubService.getRateLimitStatus();
      if (currentStatus.callsRemaining < batch.length) {
        logger.info(`[BackgroundCollector] Rate limit low, stopping after ${totalCollected} symbols`);
        break;
      }

      try {
        // Fetch each symbol individually with skipCache=true
        // This ensures we ALWAYS get fresh API data for accurate historical charts
        // getQuotes() uses cache which would return stale data every 60s cycle
        const batchPromises = batch.map(async (symbol) => {
          const quote = await finnhubService.getQuote(symbol, true); // Force fresh API call
          return quote;
        });

        const quotes = await Promise.all(batchPromises);

        // Update candle buffers
        for (const quote of quotes) {
          if (quote) {
            // Update candle buffer for historical chart data.
            // Finnhub /quote `v` is the cumulative daily volume, so the
            // buffer adds only the increase since the previous sample (B3) —
            // adding the raw value per tick would inflate every 1m bar by
            // roughly the whole day's volume.
            candleBufferService.updatePrice(
              quote.symbol,
              quote.currentPrice,
              quote.volume,
              Date.now(),
              'api',
              'cumulative',
            );

            // Update latest quote for real-time chart endpoint
            await candleBufferService.updateLatestQuote(quote.symbol, {
              currentPrice: quote.currentPrice,
              change: quote.change,
              changePercent: quote.changePercent,
              high: quote.highPrice,
              low: quote.lowPrice,
              open: quote.openPrice,
              previousClose: quote.previousClose,
              volume: quote.volume,
            }, 'api', Date.now());

            // Notify that historical data was updated (for real-time chart refresh)
            if (onHistoricalUpdate) {
              onHistoricalUpdate(quote.symbol);
            }

            totalCandles++;
          }
        }

        totalCollected += quotes.length;

        // Delay between batches
        if (i + this.batchSize < symbols.length) {
          await this.sleep(this.batchDelayMs);
        }
      } catch (error) {
        logger.error('[BackgroundCollector] Batch failed:', error);
        this.stats.errors++;
      }
    }

    this.lastCollectionTime = Date.now();
    this.stats.totalCollections++;
    this.stats.totalCandlesCreated += totalCandles;
    this.stats.lastCollectionCount = totalCollected;

    logger.info(`[BackgroundCollector] Complete: ${totalCollected}/${TRACKED_STOCKS.length} symbols, ${totalCandles} candles created`);

    return totalCollected;
  }

  /**
   * Force an immediate collection (for manual refresh)
   * Returns the number of symbols collected
   */
  async forceCollect(): Promise<{ collected: number; fromCache: number }> {
    const rateLimitStatus = finnhubService.getRateLimitStatus();
    const symbols = [...TRACKED_STOCKS];

    // Check if we can fetch all
    if (rateLimitStatus.callsRemaining >= symbols.length) {
      const collected = await this.collectAll();
      return { collected, fromCache: 0 };
    }

    // Not enough API capacity - serve from cache
    logger.info('[BackgroundCollector] Force collect: insufficient API capacity, serving from cache');
    return { collected: 0, fromCache: symbols.length };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

export const backgroundCollector = new BackgroundCollector();
