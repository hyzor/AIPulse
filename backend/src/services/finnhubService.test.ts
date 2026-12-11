import { TRACKED_STOCKS } from '@aipulse/shared';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';


import { cacheService } from './cacheService';
import { finnhubService } from './finnhubService';
import { finnhubRateLimiter } from './rateLimiter';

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

const SYMBOLS = [...TRACKED_STOCKS];

function cachedQuote(symbol: string): StockQuote {
  return {
    symbol,
    currentPrice: 150.25,
    change: 2.5,
    changePercent: 1.69,
    highPrice: 152.0,
    lowPrice: 148.5,
    openPrice: 149.0,
    previousClose: 147.75,
    volume: 1000000,
    timestamp: 1760000000,
    isCached: false,
  };
}

describe('finnhubService.getQuotes token cost (B10)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    mockRedisGetLatestQuote.mockResolvedValue(null);
    mockDbGetLatestQuote.mockResolvedValue(null);
    process.env.FINNHUB_API_KEY = 'test-key';
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        c: 150.25, d: 2.5, dp: 1.69, h: 152.0, l: 148.5, o: 149.0, pc: 147.75, v: 1000000, t: 1760000000,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('cold cache: one sweep costs exactly one token per stale symbol (15), batched', async () => {
    const before = finnhubRateLimiter.getStats().callsInCurrentWindow;

    const quotes = await finnhubService.getQuotes([...SYMBOLS]);

    const spent = finnhubRateLimiter.getStats().callsInCurrentWindow - before;
    expect(quotes).toHaveLength(15);
    expect(fetchMock).toHaveBeenCalledTimes(15);
    expect(spent).toBe(15);
  });

  it('warm cache: one sweep costs 0 tokens and still returns all 15 quotes', async () => {
    for (const symbol of SYMBOLS) {
      cacheService.set(`quote:${symbol}`, cachedQuote(symbol), 60);
    }

    const before = finnhubRateLimiter.getStats().callsInCurrentWindow;
    const quotes = await finnhubService.getQuotes([...SYMBOLS]);
    const spent = finnhubRateLimiter.getStats().callsInCurrentWindow - before;

    expect(quotes).toHaveLength(15);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(spent).toBe(0);
  });

  it('partially stale cache: one sweep costs exactly the number of stale symbols', async () => {
    for (const symbol of SYMBOLS.slice(0, 10)) {
      cacheService.set(`quote:${symbol}`, cachedQuote(symbol), 60);
    }

    const before = finnhubRateLimiter.getStats().callsInCurrentWindow;
    const quotes = await finnhubService.getQuotes([...SYMBOLS]);
    const spent = finnhubRateLimiter.getStats().callsInCurrentWindow - before;

    expect(quotes).toHaveLength(15);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(spent).toBe(5);
  });

  it('a repeat sweep right after the first costs 0 tokens (the first warmed the cache)', async () => {
    const first = await finnhubService.getQuotes([...SYMBOLS]);
    expect(first).toHaveLength(15);

    const before = finnhubRateLimiter.getStats().callsInCurrentWindow;
    const fetchCallsBefore = fetchMock.mock.calls.length;
    const second = await finnhubService.getQuotes([...SYMBOLS]);
    const spent = finnhubRateLimiter.getStats().callsInCurrentWindow - before;

    expect(second).toHaveLength(15);
    expect(fetchMock.mock.calls.length).toBe(fetchCallsBefore);
    expect(spent).toBe(0);
  });
});

describe('finnhubService.getStockSplits', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    mockRedisGetLatestQuote.mockResolvedValue(null);
    mockDbGetLatestQuote.mockResolvedValue(null);
    process.env.FINNHUB_API_KEY = 'test-key';
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses the /stock/split response into StockSplit entries', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ([
        { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 },
      ]),
    });

    const splits = await finnhubService.getStockSplits('SNDK', '2024-01-01', '2026-12-12');

    expect(splits).toEqual([{ symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/stock/split?symbol=SNDK&from=2024-01-01&to=2026-12-12');
  });

  it('filters out malformed entries', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ([
        { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 },
        { symbol: 'SNDK', date: '2020-01-01', fromFactor: 0, toFactor: 2 },
        { symbol: '', date: '2020-01-01', fromFactor: 1, toFactor: 2 },
      ]),
    });

    const splits = await finnhubService.getStockSplits('SNDK', '2024-01-01', '2026-12-12');

    expect(splits).toEqual([{ symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });

  it('throws on the premium-only 403 (free plan) so the caller can back off', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      json: async () => ({ error: 'You don\'t have access to this resource.' }),
    });

    await expect(finnhubService.getStockSplits('SNDK', '2024-01-01', '2026-12-12'))
      .rejects.toThrow('Finnhub API error: 403');
  });

  it('returns null on a transient failure (rate limit) instead of throwing', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      statusText: 'Too Many Requests',
      json: async () => ({ error: 'Rate limit exceeded.' }),
    });

    const splits = await finnhubService.getStockSplits('SNDK', '2024-01-01', '2026-12-12');

    expect(splits).toBeNull();
  });
});
