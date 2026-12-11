import { createClient } from 'redis';

import { logger } from '../utils/logger';
import { withTimeout } from '../utils/shutdown';

import type { RedisClientType } from 'redis';

export interface RedisCandle {
  time: number; // Unix timestamp in milliseconds
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source?: 'websocket' | 'api' | 'cache';
}

export interface RedisLatestQuote {
  currentPrice: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  open: number;
  previousClose: number;
  volume: number;
  timestamp: number;
  source: 'websocket' | 'api' | 'cache';
}

// How long boot waits for the FIRST Redis connection (ms). Only the
// initial connect is bounded; once connected, the reconnectStrategy in
// connect() still retries forever. Override with REDIS_CONNECT_TIMEOUT_MS.
const REDIS_CONNECT_TIMEOUT_MS_DEFAULT = 15000;

function getRedisConnectTimeoutMs(): number {
  const parsed = parseInt(process.env.REDIS_CONNECT_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : REDIS_CONNECT_TIMEOUT_MS_DEFAULT;
}

class RedisService {
  private client: RedisClientType | null = null;
  private isConnected: boolean = false;

  async connect(): Promise<boolean> {
    const url = process.env.REDIS_URL || 'redis://localhost:6379';
    const timeoutMs = getRedisConnectTimeoutMs();
    const timeoutError = new Error(
      `[Redis] Initial connection timed out after ${timeoutMs}ms `
      + `(REDIS_CONNECT_TIMEOUT_MS=${timeoutMs}). Is Redis reachable at ${url}?`,
    );

    try {
      this.client = createClient({
        url,
        socket: {
          reconnectStrategy: (retries) => Math.min(retries * 50, 500),
        },
      });

      this.client.on('error', (err) => {
        logger.error('[Redis] Client error:', err);
        this.isConnected = false;
      });

      this.client.on('connect', () => {
        logger.info('[Redis] Connected to Redis');
        this.isConnected = true;
      });

      this.client.on('disconnect', () => {
        logger.info('[Redis] Disconnected from Redis');
        this.isConnected = false;
      });

      // Bound ONLY the initial connect: node-redis retries forever (see
      // reconnectStrategy above), so awaiting client.connect() with no
      // timeout never settles when Redis is unreachable and server boot
      // hangs. Once connected, reconnects still retry forever, as before.
      const connectPromise = this.client.connect();
      // If the timeout fires we destroy the client below; its pending
      // connect promise may reject later — swallow that so it never
      // surfaces as an unhandled rejection.
      connectPromise.catch(() => undefined);

      let timeoutId: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          connectPromise,
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => reject(timeoutError), timeoutMs);
          }),
        ]);
      } finally {
        if (timeoutId !== undefined) { clearTimeout(timeoutId); }
      }
      return true;
    } catch (error) {
      if (error === timeoutError) {
        // Fail fast instead of hanging: stop the retry loop and let the
        // error propagate — initializeServer's fatal handler exits, and
        // compose (restart: unless-stopped) restarts the container.
        this.client?.removeAllListeners();
        this.client?.destroy();
        this.client = null;
        this.isConnected = false;
        throw error;
      }
      logger.error('[Redis] Connection failed:', error);
      this.isConnected = false;
      return false;
    }
  }

  // Disconnect safely from any client state (B12). `quit()` hangs forever
  // when the server is unreachable — it waits for a reply that never comes
  // — and throws when the client was never connected, so a bare
  // `await client.quit()` used to hang shutdown (or surface as an unhandled
  // rejection) whenever Redis was down. QUIT only runs while the socket is
  // live; otherwise the client is destroyed, which also stops the reconnect
  // loop so the process can exit. Never throws.
  async disconnect(): Promise<void> {
    const { client } = this;
    if (!client) { return; }
    this.client = null;
    this.isConnected = false;

    try {
      if (client.isReady) {
        await withTimeout(client.quit(), 2000, 'Redis QUIT');
      }
    } catch (error) {
      logger.error('[Redis] Error during disconnect:', error);
    } finally {
      // destroy() is synchronous and safe on any client state.
      try {
        client.destroy();
      } catch {
        // Already destroyed.
      }
    }

    logger.info('[Redis] Disconnected');
  }

  getConnectionStatus(): boolean {
    return this.isConnected && this.client?.isReady || false;
  }

  // Add a 1m candle to the sorted set for a symbol
  async addCandle(symbol: string, candle: RedisCandle): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const value = JSON.stringify({
      o: candle.open,
      h: candle.high,
      l: candle.low,
      c: candle.close,
      v: candle.volume,
      source: candle.source,
    });

    // Remove any existing entries with the same timestamp first (UPSERT behavior)
    // This prevents duplicates when the same minute is flushed multiple times
    await this.client.zRemRangeByScore(key, candle.time, candle.time);

    // Use the timestamp as the score for sorted set ordering
    await this.client.zAdd(key, { score: candle.time, value });
  }

  // Add multiple candles (batch insert)
  async addCandles(symbol: string, candles: RedisCandle[]): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;

    // Remove existing entries for timestamps we're about to add (prevent duplicates)
    for (const candle of candles) {
      await this.client.zRemRangeByScore(key, candle.time, candle.time);
    }

    const members = candles.map((candle) => ({
      score: candle.time,
      value: JSON.stringify({
        o: candle.open,
        h: candle.high,
        l: candle.low,
        c: candle.close,
        v: candle.volume,
        source: candle.source,
      }),
    }));

    if (members.length > 0) {
      await this.client.zAdd(key, members);
    }
  }

  // Get candles for a symbol in a time range
  async getCandles(symbol: string, from: number, to: number): Promise<RedisCandle[]> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const results = await this.client.zRangeByScoreWithScores(key, from, to);

    return results.map((result) => {
      const data = JSON.parse(result.value);
      return {
        time: result.score,
        symbol,
        open: data.o,
        high: data.h,
        low: data.l,
        close: data.c,
        volume: data.v,
        source: data.source,
      };
    });
  }

  // Get candles by index range (more efficient for "last N candles" queries)
  async getCandlesByRange(symbol: string, start: number, stop: number): Promise<RedisCandle[]> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const results = await this.client.zRangeWithScores(key, start, stop);

    return results.map((result) => {
      const data = JSON.parse(result.value);
      return {
        time: result.score,
        symbol,
        open: data.o,
        high: data.h,
        low: data.l,
        close: data.c,
        volume: data.v,
        source: data.source,
      };
    });
  }

  // Get the latest candle for a symbol
  async getLatestCandle(symbol: string): Promise<RedisCandle | null> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const results = await this.client.zRangeWithScores(key, -1, -1);

    if (results.length === 0) { return null; }

    const result = results[0];
    const data = JSON.parse(result.value);

    return {
      time: result.score,
      symbol,
      open: data.o,
      high: data.h,
      low: data.l,
      close: data.c,
      volume: data.v,
      source: data.source,
    };
  }

  // Get all candles for a symbol (for flush to DB)
  async getAllCandles(symbol: string): Promise<RedisCandle[]> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const results = await this.client.zRangeWithScores(key, 0, -1);

    return results.map((result) => {
      const data = JSON.parse(result.value);
      return {
        time: result.score,
        symbol,
        open: data.o,
        high: data.h,
        low: data.l,
        close: data.c,
        volume: data.v,
        source: data.source,
      };
    });
  }

  // Trim old candles (keep only last 7 days)
  async trimOldCandles(symbol: string, keepDays: number = 7): Promise<number> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const cutoff = Date.now() - (keepDays * 24 * 60 * 60 * 1000);

    // Remove all entries with score < cutoff
    return this.client.zRemRangeByScore(key, 0, cutoff);
  }

  // Update latest quote (real-time price)
  async updateLatestQuote(symbol: string, quote: RedisLatestQuote): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `latest:${symbol}`;
    await this.client.hSet(key, {
      currentPrice: quote.currentPrice.toString(),
      change: quote.change.toString(),
      changePercent: quote.changePercent.toString(),
      high: quote.high.toString(),
      low: quote.low.toString(),
      open: quote.open.toString(),
      previousClose: quote.previousClose.toString(),
      volume: quote.volume.toString(),
      timestamp: quote.timestamp.toString(),
      source: quote.source,
    });
  }

  // Get latest quote
  async getLatestQuote(symbol: string): Promise<RedisLatestQuote | null> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `latest:${symbol}`;
    const data = await this.client.hGetAll(key);

    if (Object.keys(data).length === 0) { return null; }

    return {
      currentPrice: parseFloat(data.currentPrice),
      change: parseFloat(data.change),
      changePercent: parseFloat(data.changePercent),
      high: parseFloat(data.high),
      low: parseFloat(data.low),
      open: parseFloat(data.open),
      previousClose: parseFloat(data.previousClose),
      volume: parseInt(data.volume, 10),
      timestamp: parseInt(data.timestamp, 10),
      source: data.source as 'websocket' | 'api' | 'cache',
    };
  }

  // Store pending candles that need to be flushed to TimescaleDB
  // Used for recovery if the server restarts before flush
  async setPendingFlush(symbol: string, candles: RedisCandle[]): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `pending:timescale_flush:${symbol}`;
    const data = JSON.stringify(candles);
    // Expire after 24 hours (if not recovered by then, data is likely stale)
    await this.client.setEx(key, 24 * 60 * 60, data);
  }

  // Get pending candles for recovery
  async getPendingFlush(symbol: string): Promise<RedisCandle[] | null> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `pending:timescale_flush:${symbol}`;
    const data = await this.client.get(key);

    if (!data) { return null; }

    return JSON.parse(data);
  }

  // Clear pending flush after successful DB write
  async clearPendingFlush(symbol: string): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `pending:timescale_flush:${symbol}`;
    await this.client.del(key);
  }

  // Get all symbols with pending data (for recovery)
  async getPendingSymbols(): Promise<string[]> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const keys = await this.client.keys('pending:timescale_flush:*');
    return keys.map((key) => key.replace('pending:timescale_flush:', ''));
  }

  // Clear all candles for a symbol (after successful DB flush)
  async clearCandles(symbol: string): Promise<void> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    await this.client.del(key);
  }

  // Remove candles with a timestamp strictly before `cutoff` (ms), keeping any
  // candle at/after the cutoff (i.e. the still-open minute).
  async clearCandlesBefore(symbol: string, cutoff: number): Promise<number> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    return this.client.zRemRangeByScore(key, 0, cutoff - 1);
  }

  // Get all tracked symbols (any symbol with data in Redis)
  async getTrackedSymbols(): Promise<string[]> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const keys = await this.client.keys('quotes:*');
    return keys.map((key) => key.replace('quotes:', ''));
  }

  // Health check
  async ping(): Promise<boolean> {
    if (!this.client) { return false; }

    try {
      const result = await this.client.ping();
      return result === 'PONG';
    } catch {
      return false;
    }
  }

  // Get Redis memory stats
  async getMemoryStats(): Promise<{ used: number; keys: number }> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const info = await this.client.info('memory');
    const usedMatch = info.match(/used_memory:(\d+)/);
    const used = usedMatch ? parseInt(usedMatch[1], 10) : 0;

    const keys = await this.client.dbSize();

    return { used, keys };
  }

  // Get the last timestamp for a symbol (for gap detection)
  async getLatestTimestamp(symbol: string): Promise<number | null> {
    if (!this.client) { throw new Error('Redis not connected'); }

    const key = `quotes:${symbol}`;
    const results = await this.client.zRangeWithScores(key, -1, -1);

    if (results.length === 0) { return null; }

    return results[0].score;
  }

  // Generic JSON get/set for persistent caching across restarts
  async getJson<T>(key: string): Promise<T | null> {
    if (!this.client) { return null; }
    try {
      const data = await this.client.get(key);
      if (!data) { return null; }
      return JSON.parse(data) as T;
    } catch {
      return null;
    }
  }

  async setJson<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    if (!this.client) { return; }
    try {
      await this.client.setEx(key, ttlSeconds, JSON.stringify(value));
    } catch (err) {
      logger.error(`[Redis] Failed to set ${key}:`, err);
    }
  }

  async delJson(key: string): Promise<void> {
    if (!this.client) { return; }
    try {
      await this.client.del(key);
    } catch {
      // ignore
    }
  }

  // Clear all keys matching a pattern (use carefully)
  async clearPattern(pattern: string): Promise<void> {
    if (!this.client) { return; }
    try {
      const keys = await this.client.keys(pattern);
      if (keys.length > 0) {
        await this.client.del(keys);
      }
    } catch {
      // ignore
    }
  }
}

export const redisService = new RedisService();
