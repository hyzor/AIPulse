import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { getAllCachedQuotes, getCachedQuote } from './cacheLookupService';
import { cacheService } from './cacheService';

import type { LatestQuote } from './databaseService';
import type { RedisLatestQuote } from './redisService';
import type { StockQuote } from '../types';

const { mockRedisGetLatestQuote, mockDbGetLatestQuote } = vi.hoisted(() => ({
  mockRedisGetLatestQuote: vi.fn(),
  mockDbGetLatestQuote: vi.fn(),
}));

vi.mock('./redisService', () => ({
  redisService: { getLatestQuote: mockRedisGetLatestQuote },
}));

vi.mock('./databaseService', () => ({
  databaseService: { getLatestQuote: mockDbGetLatestQuote },
}));

function redisQuote(overrides: Partial<RedisLatestQuote> = {}): RedisLatestQuote {
  return {
    currentPrice: 150.25,
    change: 2.5,
    changePercent: 1.69,
    high: 152.0,
    low: 148.5,
    open: 149.0,
    previousClose: 147.75,
    volume: 1000000,
    timestamp: 1760000000000, // milliseconds
    source: 'api',
    ...overrides,
  };
}

function dbQuote(overrides: Partial<LatestQuote> = {}): LatestQuote {
  return {
    symbol: 'NVDA',
    currentPrice: 150.25,
    change: 2.5,
    changePercent: 1.69,
    highPrice: 152.0,
    lowPrice: 148.5,
    openPrice: 149.0,
    previousClose: 147.75,
    volume: 1000000,
    timestamp: new Date(1760000000000),
    source: 'api',
    ...overrides,
  };
}

describe('getCachedQuote', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the L1 memory quote without touching Redis or the DB', async () => {
    const l1Quote: StockQuote = {
      symbol: 'NVDA',
      currentPrice: 150.25,
      change: 2.5,
      changePercent: 1.69,
      highPrice: 152.0,
      lowPrice: 148.5,
      openPrice: 149.0,
      previousClose: 147.75,
      volume: 1000000,
      timestamp: 1760000000,
    };
    cacheService.set('quote:NVDA', l1Quote, 60);

    const result = await getCachedQuote('NVDA');

    expect(result).toEqual({ quote: l1Quote, source: 'l1' });
    expect(mockRedisGetLatestQuote).not.toHaveBeenCalled();
    expect(mockDbGetLatestQuote).not.toHaveBeenCalled();
  });

  it('falls back to Redis (L2) and converts the millisecond timestamp to seconds', async () => {
    mockRedisGetLatestQuote.mockResolvedValue(redisQuote());

    const result = await getCachedQuote('NVDA');

    expect(result?.source).toBe('l2');
    expect(result?.quote.symbol).toBe('NVDA');
    expect(result?.quote.currentPrice).toBe(150.25);
    // Redis stores timestamps in ms; StockQuote.timestamp is seconds.
    expect(result?.quote.timestamp).toBe(1760000000);
    expect(mockDbGetLatestQuote).not.toHaveBeenCalled();
  });

  it('backfills L1 after a Redis hit, so the next lookup is L1', async () => {
    mockRedisGetLatestQuote.mockResolvedValue(redisQuote());

    await getCachedQuote('NVDA');
    const second = await getCachedQuote('NVDA');

    expect(second?.source).toBe('l1');
    expect(mockRedisGetLatestQuote).toHaveBeenCalledTimes(1);
  });

  it('falls back to the database (L3) and converts the Date timestamp to seconds', async () => {
    mockRedisGetLatestQuote.mockResolvedValue(null);
    mockDbGetLatestQuote.mockResolvedValue(dbQuote());

    const result = await getCachedQuote('NVDA');

    expect(result?.source).toBe('l3');
    expect(result?.quote.timestamp).toBe(1760000000);
  });

  it('continues to L3 when Redis throws', async () => {
    mockRedisGetLatestQuote.mockRejectedValue(new Error('Redis down'));
    mockDbGetLatestQuote.mockResolvedValue(dbQuote());

    const result = await getCachedQuote('NVDA');

    expect(result?.source).toBe('l3');
  });

  it('returns null when no cache layer has the quote', async () => {
    mockRedisGetLatestQuote.mockResolvedValue(null);
    mockDbGetLatestQuote.mockResolvedValue(null);

    expect(await getCachedQuote('NVDA')).toBeNull();
  });

  it('returns null when both Redis and the DB throw', async () => {
    mockRedisGetLatestQuote.mockRejectedValue(new Error('Redis down'));
    mockDbGetLatestQuote.mockRejectedValue(new Error('DB down'));

    expect(await getCachedQuote('NVDA')).toBeNull();
  });
});

describe('getAllCachedQuotes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the quotes it finds and skips the ones it does not', async () => {
    mockRedisGetLatestQuote.mockImplementation(async (symbol: string) => {
      if (symbol === 'NVDA') { return redisQuote(); }
      return null;
    });
    mockDbGetLatestQuote.mockResolvedValue(null);

    const results = await getAllCachedQuotes(['NVDA', 'AMD', 'TSLA']);

    expect(results).toHaveLength(1);
    expect(results[0]?.quote.symbol).toBe('NVDA');
    expect(results[0]?.source).toBe('l2');
  });
});
