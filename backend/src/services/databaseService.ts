import { isMarketOpen, roundQuoteToMarketClose } from '@aipulse/shared';
import { Pool } from 'pg';

import { logger } from '../utils/logger';

export interface StockCandle {
  time: Date;
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source?: string;
}

export interface LatestQuote {
  symbol: string;
  currentPrice: number;
  change: number;
  changePercent: number;
  highPrice: number;
  lowPrice: number;
  openPrice: number;
  previousClose: number;
  volume: number;
  timestamp: Date;
  source: string;
}

class DatabaseService {
  private pool: Pool;
  private isConnected: boolean = false;
  // pg's pool.end() throws when called twice; shutdown must be able to run
  // (and be retried) without that turning into a fatal error (B12).
  private disconnectCalled: boolean = false;

  constructor() {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error(
        '[Database] DATABASE_URL is not set. Set it in .env (see .env.example) — '
        + 'the server refuses to start with built-in default credentials.',
      );
    }

    this.pool = new Pool({
      connectionString,
      max: 20, // Maximum number of clients in the pool
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });

    this.pool.on('error', (err) => {
      logger.error('[Database] Unexpected error on idle client', err);
      this.isConnected = false;
    });
  }

  async connect(): Promise<boolean> {
    try {
      const client = await this.pool.connect();
      await client.query('SELECT NOW()');
      client.release();

      this.isConnected = true;
      this.disconnectCalled = false;
      logger.info('[Database] Connected to TimescaleDB');
      return true;
    } catch (error) {
      logger.error('[Database] Connection failed:', error);
      this.isConnected = false;
      return false;
    }
  }

  // Idempotent and never throws (B12): safe to call when the pool never
  // connected, when the DB is down, or twice in one shutdown.
  async disconnect(): Promise<void> {
    if (this.disconnectCalled) { return; }
    this.disconnectCalled = true;

    try {
      await this.pool.end();
    } catch (error) {
      logger.error('[Database] Error disconnecting:', error);
    } finally {
      this.isConnected = false;
    }

    logger.info('[Database] Disconnected from TimescaleDB');
  }

  getConnectionStatus(): boolean {
    return this.isConnected;
  }

  // Insert 1-minute candles (batch insert for efficiency)
  async insertCandles1m(candles: StockCandle[]): Promise<number> {
    if (candles.length === 0) { return 0; }

    // Deduplicate candles by (time, symbol) - keep last occurrence
    // This prevents "ON CONFLICT DO UPDATE command cannot affect row a second time" errors
    const uniqueCandles = new Map<string, StockCandle>();
    for (const candle of candles) {
      const key = `${candle.symbol}:${candle.time.getTime()}`;
      uniqueCandles.set(key, candle); // Later candles overwrite earlier ones
    }
    const dedupedCandles = Array.from(uniqueCandles.values());

    if (dedupedCandles.length !== candles.length) {
      logger.info(`[Database] Deduplicated ${candles.length - dedupedCandles.length} duplicate candles (${dedupedCandles.length} unique)`);
    }

    const values: (string | number | Date)[] = [];
    const placeholders: string[] = [];

    dedupedCandles.forEach((candle, index) => {
      const offset = index * 8;
      placeholders.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8})`);
      values.push(
        candle.time,
        candle.symbol,
        candle.open,
        candle.high,
        candle.low,
        candle.close,
        candle.volume,
        candle.source || 'finnhub',
      );
    });

    const query = `
      INSERT INTO stock_candles_1m (time, symbol, open, high, low, close, volume, source)
      VALUES ${placeholders.join(', ')}
      ON CONFLICT (time, symbol) DO UPDATE SET
        open = EXCLUDED.open,
        high = EXCLUDED.high,
        low = EXCLUDED.low,
        close = EXCLUDED.close,
        volume = EXCLUDED.volume,
        source = EXCLUDED.source
    `;

    try {
      const result = await this.pool.query(query, values);
      return result.rowCount || 0;
    } catch (error) {
      logger.error('[Database] Error inserting candles:', error);
      throw error;
    }
  }

  // Get candles for a symbol in a time range
  async getCandles1m(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<StockCandle[]> {
    const query = `
      SELECT time, symbol, open, high, low, close, volume, source
      FROM stock_candles_1m
      WHERE symbol = $1 AND time >= $2 AND time <= $3
      ORDER BY time ASC
    `;

    try {
      const result = await this.pool.query(query, [symbol, from, to]);
      return result.rows.map((row) => ({
        time: row.time,
        symbol: row.symbol,
        open: parseFloat(row.open),
        high: parseFloat(row.high),
        low: parseFloat(row.low),
        close: parseFloat(row.close),
        volume: parseInt(row.volume, 10),
        source: row.source,
      }));
    } catch (error) {
      logger.error('[Database] Error fetching candles:', error);
      throw error;
    }
  }

  // Get candles with resolution (uses continuous aggregates for 1h and 1d, generates others from 1m)
  async getCandles(
    symbol: string,
    from: Date,
    to: Date,
    resolution: '1m' | '5m' | '10m' | '30m' | '1h' | '4h' | '1d',
  ): Promise<StockCandle[]> {
    // For generated resolutions (5m, 10m, 30m, 4h), create from 1m data using time_bucket
    const generatedResolutions: Record<string, string> = {
      '5m': '5 minutes',
      '10m': '10 minutes',
      '30m': '30 minutes',
      '4h': '4 hours',
    };

    if (generatedResolutions[resolution]) {
      const bucketSize = generatedResolutions[resolution];
      const query = `
        SELECT 
          time_bucket('${bucketSize}', time) as bucket_time,
          symbol,
          first(open, time) as open,
          max(high) as high,
          min(low) as low,
          last(close, time) as close,
          sum(volume) as volume,
          'generated' as source
        FROM stock_candles_1m
        WHERE symbol = $1 AND time >= $2 AND time <= $3
        GROUP BY bucket_time, symbol
        ORDER BY bucket_time ASC
      `;

      try {
        const result = await this.pool.query(query, [symbol, from, to]);
        return result.rows.map((row) => ({
          time: row.bucket_time,
          symbol: row.symbol,
          open: parseFloat(row.open),
          high: parseFloat(row.high),
          low: parseFloat(row.low),
          close: parseFloat(row.close),
          volume: parseInt(row.volume, 10),
          source: row.source,
        }));
      } catch (error) {
        logger.error(`[Database] Error fetching ${resolution} candles:`, error);
        throw error;
      }
    }

    // Use continuous aggregate views for 1h and 1d, actual table for 1m
    const tableOrView = resolution === '1h'
      ? 'stock_candles_1h_aggregation'
      : resolution === '1d'
        ? 'stock_candles_1d_aggregation'
        : 'stock_candles_1m';

    const query = `
      SELECT time, symbol, open, high, low, close, volume, source
      FROM ${tableOrView}
      WHERE symbol = $1 AND time >= $2 AND time <= $3
      ORDER BY time ASC
    `;

    try {
      const result = await this.pool.query(query, [symbol, from, to]);
      return result.rows.map((row) => ({
        time: row.time,
        symbol: row.symbol,
        open: parseFloat(row.open),
        high: parseFloat(row.high),
        low: parseFloat(row.low),
        close: parseFloat(row.close),
        volume: parseInt(row.volume, 10),
        source: row.source,
      }));
    } catch (error) {
      logger.error('[Database] Error fetching candles:', error);
      throw error;
    }
  }

  /**
   * Get smooth 1D candles: hourly open prices with current real-time price appended
   * Shows the price AT each hour mark (not the close), plus current real-time price
   */
  async getSmooth1DCandles(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<StockCandle[]> {
    try {
      // Query 1: Get 1h aggregates for the full range
      const hourlyQuery = `
        SELECT time, symbol, open, high, low, close, volume, source
        FROM stock_candles_1h_aggregation
        WHERE symbol = $1 AND time >= $2 AND time <= $3
        ORDER BY time ASC
      `;

      const hourlyResult = await this.pool.query(hourlyQuery, [symbol, from, to]);
      // Use OPEN price for each hour - this shows the price AT that hour mark
      // More intuitive than close price which represents end of hour
      const candles: StockCandle[] = hourlyResult.rows.map((row) => ({
        time: row.time,
        symbol: row.symbol,
        open: parseFloat(row.open),
        high: parseFloat(row.open), // Use open as high/low/close for the hour mark point
        low: parseFloat(row.open),
        close: parseFloat(row.open), // Show open price (what stock was at this hour)
        volume: parseInt(row.volume, 10),
        source: 'aggregated',
      }));

      // Query 2: Get latest real-time quote to append as current price
      // This adds a separate point showing current price at current time
      const latestQuote = await this.getLatestQuote(symbol);

      if (latestQuote && candles.length > 0) {
        const lastCandle = candles[candles.length - 1];
        const lastCandleTime = new Date(lastCandle.time).getTime();
        const quoteTime = latestQuote.timestamp.getTime();

        // Check if quote is in the same hour as the last candle
        const lastCandleHour = new Date(lastCandle.time).setMinutes(0, 0, 0);
        const quoteHour = new Date(latestQuote.timestamp).setMinutes(0, 0, 0);
        const sameHour = lastCandleHour === quoteHour;

        if (sameHour) {
          // Same hour: update the last candle with the latest price
          lastCandle.close = latestQuote.currentPrice;
          lastCandle.high = Math.max(lastCandle.high, latestQuote.currentPrice);
          lastCandle.low = Math.min(lastCandle.low, latestQuote.currentPrice);
          lastCandle.source = 'realtime';
          logger.info(`[Database] Smooth 1D query for ${symbol}: Updated last candle to ${latestQuote.currentPrice} (same hour)`);
        } else if (quoteTime > lastCandleTime) {
          // Different hour and quote is newer: add as new point
          // Check if market is closed - if so, use market close hour
          let displayTime = latestQuote.timestamp;
          const marketOpen = isMarketOpen();

          if (!marketOpen) {
            // Market is closed - a quote from before/during the close is
            // displayed at the close of its trading day (DST-aware:
            // 21:00 UTC in EST, 20:00 UTC in EDT); a quote from after the
            // close keeps its own time.
            displayTime = roundQuoteToMarketClose(latestQuote.timestamp);
          }

          // Add current real-time price as a separate data point
          candles.push({
            time: displayTime,
            symbol,
            open: latestQuote.currentPrice,
            high: latestQuote.currentPrice,
            low: latestQuote.currentPrice,
            close: latestQuote.currentPrice,
            volume: latestQuote.volume,
            source: 'realtime',
          });

          logger.info(`[Database] Smooth 1D query for ${symbol}: ${candles.length} candles (added new point at ${latestQuote.currentPrice})`);
        }
      }

      return candles;
    } catch (error) {
      logger.error('[Database] Error fetching smooth candles:', error);
      // Fall back to regular 1h query on error
      return this.getCandles(symbol, from, to, '1h');
    }
  }

  // Get latest quote for a symbol
  async getLatestQuote(symbol: string): Promise<LatestQuote | null> {
    const query = `
      SELECT symbol, current_price, change, change_percent, high_price, low_price,
             open_price, previous_close, volume, timestamp, source
      FROM latest_quotes
      WHERE symbol = $1
    `;

    try {
      const result = await this.pool.query(query, [symbol]);
      if (result.rows.length === 0) { return null; }

      const row = result.rows[0];
      return {
        symbol: row.symbol,
        currentPrice: parseFloat(row.current_price),
        change: parseFloat(row.change),
        changePercent: parseFloat(row.change_percent),
        highPrice: parseFloat(row.high_price),
        lowPrice: parseFloat(row.low_price),
        openPrice: parseFloat(row.open_price),
        previousClose: parseFloat(row.previous_close),
        volume: parseInt(row.volume, 10),
        timestamp: row.timestamp,
        source: row.source,
      };
    } catch (error) {
      logger.error('[Database] Error fetching latest quote:', error);
      throw error;
    }
  }

  // Update latest quote
  async updateLatestQuote(quote: LatestQuote): Promise<void> {
    const query = `
      INSERT INTO latest_quotes (symbol, current_price, change, change_percent, 
                                high_price, low_price, open_price, previous_close, 
                                volume, timestamp, source)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      ON CONFLICT (symbol) DO UPDATE SET
        current_price = EXCLUDED.current_price,
        change = EXCLUDED.change,
        change_percent = EXCLUDED.change_percent,
        high_price = EXCLUDED.high_price,
        low_price = EXCLUDED.low_price,
        open_price = EXCLUDED.open_price,
        previous_close = EXCLUDED.previous_close,
        volume = EXCLUDED.volume,
        timestamp = EXCLUDED.timestamp,
        source = EXCLUDED.source
    `;

    try {
      await this.pool.query(query, [
        quote.symbol,
        quote.currentPrice,
        quote.change,
        quote.changePercent,
        quote.highPrice,
        quote.lowPrice,
        quote.openPrice,
        quote.previousClose,
        quote.volume,
        quote.timestamp,
        quote.source,
      ]);
    } catch (error) {
      logger.error('[Database] Error updating latest quote:', error);
      throw error;
    }
  }

  // Get data range for a symbol (earliest and latest data we have)
  async getDataRange(symbol: string): Promise<{ oldest: Date | null; newest: Date | null }> {
    const query = `
      SELECT MIN(time) as oldest, MAX(time) as newest
      FROM stock_candles_1m
      WHERE symbol = $1
    `;

    try {
      const result = await this.pool.query(query, [symbol]);
      if (result.rows.length === 0 || !result.rows[0].oldest) {
        return { oldest: null, newest: null };
      }

      return {
        oldest: result.rows[0].oldest,
        newest: result.rows[0].newest,
      };
    } catch (error) {
      logger.error('[Database] Error fetching data range:', error);
      throw error;
    }
  }

  // Check if specific time range exists (for gap detection)
  async hasDataInRange(symbol: string, from: Date, to: Date): Promise<boolean> {
    const query = `
      SELECT EXISTS(
        SELECT 1 FROM stock_candles_1m
        WHERE symbol = $1 AND time >= $2 AND time <= $3
        LIMIT 1
      ) as has_data
    `;

    try {
      const result = await this.pool.query(query, [symbol, from, to]);
      return result.rows[0].has_data;
    } catch (error) {
      logger.error('[Database] Error checking data range:', error);
      throw error;
    }
  }

  // Count candles in range (for deduplication/verification)
  async countCandlesInRange(symbol: string, from: Date, to: Date): Promise<number> {
    const query = `
      SELECT COUNT(*) as count
      FROM stock_candles_1m
      WHERE symbol = $1 AND time >= $2 AND time <= $3
    `;

    try {
      const result = await this.pool.query(query, [symbol, from, to]);
      return parseInt(result.rows[0].count, 10);
    } catch (error) {
      logger.error('[Database] Error counting candles:', error);
      throw error;
    }
  }

  // Get system state value
  async getSystemState(key: string): Promise<string | null> {
    const query = 'SELECT value FROM system_state WHERE key = $1';

    try {
      const result = await this.pool.query(query, [key]);
      return result.rows.length > 0 ? result.rows[0].value : null;
    } catch (error) {
      logger.error('[Database] Error fetching system state:', error);
      return null;
    }
  }

  // Set system state value
  async setSystemState(key: string, value: string): Promise<void> {
    const query = `
      INSERT INTO system_state (key, value, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = EXCLUDED.updated_at
    `;

    try {
      await this.pool.query(query, [key, value]);
    } catch (error) {
      logger.error('[Database] Error setting system state:', error);
    }
  }

  // Get health status
  async getHealthStatus(): Promise<{ connected: boolean; latency: number }> {
    const start = Date.now();

    try {
      await this.pool.query('SELECT 1');
      return {
        connected: true,
        latency: Date.now() - start,
      };
    } catch (error) {
      return {
        connected: false,
        latency: -1,
      };
    }
  }

  // Get database stats
  async getStats(): Promise<{
    total1mCandles: number;
    total1hCandles: number;
    total1dCandles: number;
    symbols: string[];
    symbols1h: string[];
    symbols1d: string[];
  }> {
    try {
      // Query continuous aggregate views for 1h and 1d, actual table for 1m
      const [candles1m, candles1h, candles1d, candleSymbols, latestQuoteSymbols, symbols1h, symbols1d] = await Promise.all([
        this.pool.query('SELECT COUNT(*) FROM stock_candles_1m'),
        this.pool.query('SELECT COUNT(*) FROM stock_candles_1h_aggregation'),
        this.pool.query('SELECT COUNT(*) FROM stock_candles_1d_aggregation'),
        this.pool.query('SELECT DISTINCT symbol FROM stock_candles_1m ORDER BY symbol'),
        this.pool.query('SELECT DISTINCT symbol FROM latest_quotes ORDER BY symbol'),
        this.pool.query('SELECT DISTINCT symbol FROM stock_candles_1h_aggregation ORDER BY symbol'),
        this.pool.query('SELECT DISTINCT symbol FROM stock_candles_1d_aggregation ORDER BY symbol'),
      ]);

      // Merge symbols from both candles and latest_quotes tables
      const symbolsFromCandles = candleSymbols.rows.map((r) => r.symbol);
      const symbolsFromLatest = latestQuoteSymbols.rows.map((r) => r.symbol);
      const allSymbols = [...new Set([...symbolsFromCandles, ...symbolsFromLatest])].sort();

      return {
        total1mCandles: parseInt(candles1m.rows[0].count, 10),
        total1hCandles: parseInt(candles1h.rows[0].count, 10),
        total1dCandles: parseInt(candles1d.rows[0].count, 10),
        symbols: allSymbols,
        symbols1h: symbols1h.rows.map((r) => r.symbol),
        symbols1d: symbols1d.rows.map((r) => r.symbol),
      };
    } catch (error) {
      logger.error('[Database] Error fetching stats:', error);
      return {
        total1mCandles: 0,
        total1hCandles: 0,
        total1dCandles: 0,
        symbols: [],
        symbols1h: [],
        symbols1d: [],
      };
    }
  }
}

export const databaseService = new DatabaseService();
