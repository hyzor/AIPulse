import { cacheService } from './cacheService';
import { databaseService } from './databaseService';
import { redisService } from './redisService';
import { logger } from '../utils/logger';

import type { StockCandle, LatestQuote } from './databaseService';
import type { RedisCandle, RedisLatestQuote } from './redisService';

export interface CandleBuffer {
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  startTime: number; // Unix timestamp in milliseconds
  updates: number;
  source: 'websocket' | 'api' | 'cache'; // Origin of the ticks aggregated into this bar
}

export type CandleVolumeKind = 'per-trade' | 'cumulative';

export class CandleBufferService {
  private buffers: Map<string, CandleBuffer> = new Map();
  // Closed-minute buffers whose Redis write failed (B8). A buffer leaves
  // `buffers` the moment the minute rolls over, so a failed rollover flush
  // has nowhere to go back to — without this map the closed minute would
  // be lost forever. Entries are keyed by symbol + minute so several
  // failed rollovers for one symbol are all kept, and are removed only
  // once their contents are durably written (Redis upserts by
  // (symbol, minute), so a retry can never duplicate a candle).
  private pendingFlushes: Map<string, CandleBuffer> = new Map();
  // Last cumulative daily volume seen per symbol, from 'cumulative' ticks
  // (Finnhub /quote `v`). REST samples arrive ~60s apart — typically one per
  // minute — so the baseline must live on the service, not on the per-minute
  // buffer: a per-minute baseline would see only one sample per bar and every
  // bar would come out as volume 0. The delta between consecutive samples is
  // attributed to the minute the later sample lands in, which is the best
  // estimate sparse sampling allows (the same sampling error the OHLC prices
  // in these bars already carry).
  private lastCumulativeVolume: Map<string, number> = new Map();
  private l1ToRedisInterval: number;
  private redisToDbInterval: number;
  private l1ToRedisTimer: NodeJS.Timeout | null = null;
  private redisToDbTimer: NodeJS.Timeout | null = null;

  constructor() {
    const isDev = process.env.NODE_ENV === 'development';

    this.l1ToRedisInterval = parseInt(
      process.env.L1_TO_REDIS_INTERVAL || (isDev ? '15' : '30'),
      10,
    ) * 1000;

    this.redisToDbInterval = parseInt(
      process.env.REDIS_TO_DB_INTERVAL || (isDev ? '60' : '300'),
      10,
    ) * 1000;

    logger.info(`[CandleBuffer] Initialized with L1→Redis: ${this.l1ToRedisInterval}ms, Redis→DB: ${this.redisToDbInterval}ms`);
  }

  // Start the persistence timers
  start(): void {
    this.l1ToRedisTimer = setInterval(() => {
      this.flushL1ToRedis();
    }, this.l1ToRedisInterval);

    this.redisToDbTimer = setInterval(() => {
      this.flushRedisToDatabase();
    }, this.redisToDbInterval);

    logger.info('[CandleBuffer] Persistence timers started');
  }

  // Stop the persistence timers
  stop(): void {
    if (this.l1ToRedisTimer) {
      clearInterval(this.l1ToRedisTimer);
      this.l1ToRedisTimer = null;
    }
    if (this.redisToDbTimer) {
      clearInterval(this.redisToDbTimer);
      this.redisToDbTimer = null;
    }
    logger.info('[CandleBuffer] Persistence timers stopped');
  }

  // Update with a new price tick.
  //
  // `volume` means different things per source, and the buffer must not treat
  // them the same (B3):
  // - 'per-trade' (Finnhub WebSocket trades): `volume` is the size of this
  //   one trade, so it is added to the bar as-is.
  // - 'cumulative' (Finnhub REST /quote `v`): `volume` is the cumulative
  //   daily volume. Adding it per tick inflates the bar by roughly the whole
  //   day's volume on every sample, so only the increase since the previous
  //   cumulative sample for this symbol is added. The first cumulative sample
  //   only sets the baseline and contributes 0 — the trades before it cannot
  //   be attributed to any minute from a single snapshot.
  // A decrease (day rollover, or a Finnhub correction) contributes 0 and
  // re-bases, so the bar can never go negative from a cumulative sample.
  updatePrice(
    symbol: string,
    price: number,
    volume: number = 0,
    timestamp: number = Date.now(),
    source: 'websocket' | 'api' | 'cache' = 'api',
    volumeKind: CandleVolumeKind = 'per-trade',
  ): void {
    const incrementalVolume = this.toIncrementalVolume(symbol, volume, volumeKind);

    // Round timestamp to the minute (1m candles)
    const minuteTimestamp = Math.floor(timestamp / 60000) * 60000;

    let buffer = this.buffers.get(symbol);

    if (buffer?.startTime !== minuteTimestamp) {
      // If we have an existing buffer from a different minute, flush it first.
      // updatePrice is synchronous and sits on the hot WebSocket trade path,
      // so the flush cannot be awaited here — but a failed rollover flush
      // must not drop the bar (B8): the old buffer leaves `buffers` as soon
      // as the new minute's buffer replaces it, so retain it in
      // `pendingFlushes` for the next flushL1ToRedis retry instead.
      if (buffer && buffer.startTime !== minuteTimestamp) {
        const closedBuffer = buffer;
        void this.flushBufferToRedis(closedBuffer).then(
          (flushed) => {
            if (!flushed) {
              this.retainForRetry(closedBuffer);
            }
          },
          () => {
            // flushBufferToRedis swallows its own errors today; if that ever
            // changes, a rejection must still retain the bar, never drop it.
            this.retainForRetry(closedBuffer);
          },
        );
      }

      // Create new buffer for this minute
      buffer = {
        symbol,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: incrementalVolume,
        startTime: minuteTimestamp,
        updates: 1,
        source,
      };
      this.buffers.set(symbol, buffer);
    } else {
      // Update existing buffer
      buffer.high = Math.max(buffer.high, price);
      buffer.low = Math.min(buffer.low, price);
      buffer.close = price;
      buffer.volume += incrementalVolume;
      buffer.updates++;
      // A real-time trade is the most authoritative source for a minute bar;
      // upgrade the source if a REST fallback sample created the buffer first.
      if (source === 'websocket') {
        buffer.source = source;
      }
    }
  }

  // Convert a tick's volume to the amount that belongs in this minute's bar.
  private toIncrementalVolume(symbol: string, volume: number, volumeKind: CandleVolumeKind): number {
    if (volumeKind === 'cumulative') {
      const previous = this.lastCumulativeVolume.get(symbol);
      // A 0 once a real baseline exists can only be a missing/glitch `v`
      // (getQuote maps an absent `v` to 0) — a cumulative daily total never
      // returns to 0 intraday. Keep the baseline instead of re-basing to 0,
      // which would make the next real sample add the whole day's volume.
      if (volume === 0 && previous !== undefined && previous > 0) {
        return 0;
      }
      this.lastCumulativeVolume.set(symbol, volume);
      // No previous sample: this snapshot only establishes the baseline.
      // A decrease re-bases without contributing (see updatePrice).
      return previous === undefined ? 0 : Math.max(0, volume - previous);
    }

    // Per-trade volume also advances the cumulative baseline when one is
    // known: Finnhub's daily cumulative includes every trade, so a later
    // REST sample must not re-count trades the WebSocket already delivered
    // (e.g. a manual refresh while WS mode is active).
    const baseline = this.lastCumulativeVolume.get(symbol);
    if (baseline !== undefined) {
      this.lastCumulativeVolume.set(symbol, baseline + volume);
    }
    return volume;
  }

  // Retain a closed-minute buffer whose Redis write failed, for retry by
  // the next flushL1ToRedis. Keyed by symbol + minute so several failed
  // rollovers for one symbol are all kept.
  private retainForRetry(buffer: CandleBuffer): void {
    this.pendingFlushes.set(`${buffer.symbol}:${buffer.startTime}`, buffer);
    logger.warn(`[CandleBuffer] Keeping ${buffer.symbol} @ ${new Date(buffer.startTime).toISOString()} for retry after failed flush`);
  }

  // Flush a single buffer to Redis. Returns true when the candle was
  // written, false when the write failed (the error is logged). The caller
  // decides what happens to a failed buffer — it must never be dropped.
  private async flushBufferToRedis(buffer: CandleBuffer): Promise<boolean> {
    if (buffer.updates === 0) { return true; }

    const candle: RedisCandle = {
      time: buffer.startTime,
      symbol: buffer.symbol,
      open: buffer.open,
      high: buffer.high,
      low: buffer.low,
      close: buffer.close,
      volume: buffer.volume,
      source: buffer.source,
    };

    try {
      await redisService.addCandle(buffer.symbol, candle);
      logger.info(`[CandleBuffer] Flushed 1m candle to Redis: ${buffer.symbol} @ ${new Date(buffer.startTime).toISOString()}`);
      return true;
    } catch (error) {
      logger.error(`[CandleBuffer] Error flushing to Redis: ${buffer.symbol}`, error);
      return false;
    }
  }

  // Flush all L1 buffers to Redis (called on timer or shutdown)
  // NOTE: buffers are NOT cleared here. With WebSocket mode, trades arrive
  // continuously within a minute; clearing mid-minute would truncate the bar
  // (Redis upserts per minute, so the last write would win with partial data).
  // Buffers accumulate until the minute rolls over and are flushed complete.
  // Failed rollover flushes are retried here too: buffers whose write failed
  // at rollover are held in `pendingFlushes` and removed only once their
  // contents are durably written (B8).
  async flushL1ToRedis(): Promise<void> {
    const attempts: { pendingKey: string | null; buffer: CandleBuffer }[] = [];

    for (const [, buffer] of this.buffers.entries()) {
      if (buffer.updates > 0) {
        attempts.push({ pendingKey: null, buffer });
      }
    }
    for (const [pendingKey, buffer] of this.pendingFlushes.entries()) {
      attempts.push({ pendingKey, buffer });
    }

    const results = await Promise.all(
      attempts.map(async ({ pendingKey, buffer }) => ({
        pendingKey,
        flushed: await this.flushBufferToRedis(buffer),
      })),
    );

    let pendingRetried = 0;
    for (const { pendingKey, flushed } of results) {
      if (pendingKey === null) { continue; }
      pendingRetried++;
      if (flushed) {
        this.pendingFlushes.delete(pendingKey);
      }
    }

    const stillPending = this.pendingFlushes.size;
    const pendingNote =
      pendingRetried > 0 || stillPending > 0
        ? ` (${pendingRetried} pending retried, ${stillPending} still pending)`
        : '';
    logger.info(`[CandleBuffer] Flushed ${attempts.length} buffers to Redis${pendingNote}`);
  }

  // Flush Redis candles to TimescaleDB
  async flushRedisToDatabase(): Promise<number> {
    try {
      const symbols = await redisService.getTrackedSymbols();
      let totalFlushed = 0;

      // The in-progress minute must stay in Redis until it closes. Flushing it
      // to the DB would persist partial OHLCV, and the history endpoint only
      // overlays Redis candles strictly *newer* than the last DB candle - so a
      // later completed bar with the same timestamp would never override the
      // partial one until the next flush (up to a full interval later).
      const currentMinute = Math.floor(Date.now() / 60000) * 60000;

      for (const symbol of symbols) {
        const candles = await redisService.getAllCandles(symbol);

        if (candles.length === 0) { continue; }

        const closedCandles = candles.filter((c) => c.time < currentMinute);
        if (closedCandles.length === 0) { continue; }

        // Store in pending first (for recovery safety)
        await redisService.setPendingFlush(symbol, closedCandles);

        // Convert to database format
        const dbCandles: StockCandle[] = closedCandles.map((c) => ({
          time: new Date(c.time),
          symbol: c.symbol,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          source: c.source ?? 'cached',
        }));

        try {
          const inserted = await databaseService.insertCandles1m(dbCandles);
          totalFlushed += inserted;

          // Remove only the flushed (closed) candles, keeping the open minute
          // in Redis until it finalizes.
          await redisService.clearCandlesBefore(symbol, currentMinute);
          await redisService.clearPendingFlush(symbol);

          // Trim old candles (keep last 7 days in Redis)
          await redisService.trimOldCandles(symbol, 7);

          logger.info(`[CandleBuffer] Flushed ${inserted} candles to TimescaleDB: ${symbol}`);
        } catch (error) {
          logger.error(`[CandleBuffer] Error flushing ${symbol} to DB:`, error);
          // Data remains in pending for recovery
        }
      }

      return totalFlushed;
    } catch (error) {
      logger.error('[CandleBuffer] Error in flushRedisToDatabase:', error);
      return 0;
    }
  }

  // Persist closed-minute buffers that could not be written to Redis (B12
  // shutdown fallback, B8 residual). Only the closed minutes held in
  // `pendingFlushes` are written — the open minute in `buffers` is a partial
  // bar and must never reach the DB (see flushRedisToDatabase). Writes go
  // through insertCandles1m, which upserts by (time, symbol), so a bar that
  // already reached Redis/DB cannot duplicate. Buffers leave `pendingFlushes`
  // only once written; on failure they stay pending and are reported lost
  // (the process is exiting, so there is no later retry).
  async flushPendingBuffersToDatabase(): Promise<{ saved: number; lost: number }> {
    const pending = [...this.pendingFlushes.values()];
    if (pending.length === 0) { return { saved: 0, lost: 0 }; }

    const dbCandles: StockCandle[] = pending.map((buffer) => ({
      time: new Date(buffer.startTime),
      symbol: buffer.symbol,
      open: buffer.open,
      high: buffer.high,
      low: buffer.low,
      close: buffer.close,
      volume: buffer.volume,
      source: buffer.source,
    }));

    try {
      const saved = await databaseService.insertCandles1m(dbCandles);
      for (const buffer of pending) {
        this.pendingFlushes.delete(`${buffer.symbol}:${buffer.startTime}`);
      }
      logger.info(`[CandleBuffer] Saved ${saved} pending bar(s) directly to DB at shutdown`);
      return { saved, lost: pending.length - saved };
    } catch (error) {
      logger.error('[CandleBuffer] Could not save pending bars to DB at shutdown:', error);
      return { saved: 0, lost: pending.length };
    }
  }

  // Update latest quote (real-time price)
  async updateLatestQuote(
    symbol: string,
    quote: {
      currentPrice: number;
      change: number;
      changePercent: number;
      high: number;
      low: number;
      open: number;
      previousClose: number;
      volume: number;
    },
    source: 'websocket' | 'api' | 'cache' = 'api',
    timestamp: number = Date.now(), // Allow passing original timestamp
  ): Promise<void> {
    const redisQuote: RedisLatestQuote = {
      ...quote,
      timestamp,
      source,
    };

    // Update Redis (fast, persistent)
    await redisService.updateLatestQuote(symbol, redisQuote);

    // Update cache (L1, very fast)
    cacheService.set(`latest:${symbol}`, redisQuote, 60);

    // Update TimescaleDB latest_quotes table (async, don't block)
    const dbQuote: LatestQuote = {
      symbol,
      currentPrice: quote.currentPrice,
      change: quote.change,
      changePercent: quote.changePercent,
      highPrice: quote.high,
      lowPrice: quote.low,
      openPrice: quote.open,
      previousClose: quote.previousClose,
      volume: quote.volume,
      timestamp: new Date(timestamp),
      source,
    };

    try {
      await databaseService.updateLatestQuote(dbQuote);
    } catch (error) {
      logger.error(`[CandleBuffer] Error updating latest quote in DB: ${symbol}`, error);
    }
  }

  // Recovery: Check for orphaned data in Redis after restart
  async recoverFromRestart(): Promise<number> {
    try {
      const symbols = await redisService.getPendingSymbols();
      let totalRecovered = 0;

      for (const symbol of symbols) {
        const pending = await redisService.getPendingFlush(symbol);

        if (!pending || pending.length === 0) {
          await redisService.clearPendingFlush(symbol);
          continue;
        }

        // Check which candles are already in DB (deduplication)
        const from = new Date(pending[0].time);
        const to = new Date(pending[pending.length - 1].time);
        const existingCount = await databaseService.countCandlesInRange(symbol, from, to);

        if (existingCount >= pending.length) {
          // All candles already in DB
          logger.info(`[Recovery] ${symbol}: All ${pending.length} candles already in DB`);
          await redisService.clearPendingFlush(symbol);
          continue;
        }

        // Filter out existing candles (simple timestamp-based dedup)
        const existingTimestamps = new Set<number>();
        const existingCandles = await databaseService.getCandles1m(symbol, from, to);
        existingCandles.forEach((c) => existingTimestamps.add(c.time.getTime()));

        const newCandles = pending.filter((c) => !existingTimestamps.has(c.time));

        if (newCandles.length > 0) {
          const dbCandles: StockCandle[] = newCandles.map((c) => ({
            time: new Date(c.time),
            symbol: c.symbol,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            source: 'recovered',
          }));

          const inserted = await databaseService.insertCandles1m(dbCandles);
          totalRecovered += inserted;
          logger.info(`[Recovery] Recovered ${inserted} candles for ${symbol} (skipped ${existingTimestamps.size})`);
        }

        await redisService.clearPendingFlush(symbol);
      }

      // Also check for candles not in pending but in Redis
      const trackedSymbols = await redisService.getTrackedSymbols();
      for (const symbol of trackedSymbols) {
        if (symbols.includes(symbol)) { continue; } // Already processed

        const candles = await redisService.getAllCandles(symbol);
        if (candles.length === 0) { continue; }

        const from = new Date(candles[0].time);
        const to = new Date(candles[candles.length - 1].time);

        const existingTimestamps = new Set<number>();
        const existingCandles = await databaseService.getCandles1m(symbol, from, to);
        existingCandles.forEach((c) => existingTimestamps.add(c.time.getTime()));

        const newCandles = candles.filter((c) => !existingTimestamps.has(c.time));

        if (newCandles.length > 0) {
          const dbCandles: StockCandle[] = newCandles.map((c) => ({
            time: new Date(c.time),
            symbol: c.symbol,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
            volume: c.volume,
            source: 'recovered',
          }));

          const inserted = await databaseService.insertCandles1m(dbCandles);
          totalRecovered += inserted;

          await redisService.clearCandles(symbol);
          logger.info(`[Recovery] Recovered ${inserted} orphaned candles for ${symbol}`);
        }
      }

      logger.info(`[Recovery] Total recovered: ${totalRecovered} candles`);
      return totalRecovered;
    } catch (error) {
      logger.error('[Recovery] Error during recovery:', error);
      return 0;
    }
  }

  // Manual flush for development/emergency
  async manualFlush(): Promise<{ l1ToRedis: number; redisToDb: number }> {
    const l1Buffers = this.buffers.size;
    await this.flushL1ToRedis();
    const dbFlushed = await this.flushRedisToDatabase();

    return {
      l1ToRedis: l1Buffers,
      redisToDb: dbFlushed,
    };
  }

  // Get current buffer stats
  getStats(): {
    l1Buffers: number;
    l1TotalUpdates: number;
    pendingFlushes: number;
  } {
    let totalUpdates = 0;
    for (const buffer of this.buffers.values()) {
      totalUpdates += buffer.updates;
    }

    return {
      l1Buffers: this.buffers.size,
      l1TotalUpdates: totalUpdates,
      pendingFlushes: this.pendingFlushes.size,
    };
  }
}

export const candleBufferService = new CandleBufferService();
