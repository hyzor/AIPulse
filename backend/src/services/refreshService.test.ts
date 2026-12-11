import { TRACKED_STOCKS } from '@aipulse/shared';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';


import { cacheService } from './cacheService';
import { refreshAllStocks } from './refreshService';

import type { StockQuote } from '../types';

const { mockGetQuotes, mockUpdatePrice, mockUpdateLatestQuote } = vi.hoisted(() => ({
  mockGetQuotes: vi.fn(),
  mockUpdatePrice: vi.fn(),
  mockUpdateLatestQuote: vi.fn(),
}));

vi.mock('./finnhubService', () => ({
  finnhubService: { getQuotes: mockGetQuotes },
}));

vi.mock('./candleBufferService', () => ({
  candleBufferService: {
    updatePrice: mockUpdatePrice,
    updateLatestQuote: mockUpdateLatestQuote,
  },
}));

const SYMBOLS = [...TRACKED_STOCKS];

function quote(symbol: string, overrides: Partial<StockQuote> = {}): StockQuote {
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
    ...overrides,
  };
}

describe('refreshAllStocks (B10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    mockUpdateLatestQuote.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches all 15 symbols in a single batched call, not 15 per-symbol refreshes', async () => {
    mockGetQuotes.mockResolvedValue(SYMBOLS.map((s) => quote(s)));

    const result = await refreshAllStocks();

    expect(mockGetQuotes).toHaveBeenCalledTimes(1);
    expect(mockGetQuotes).toHaveBeenCalledWith(SYMBOLS);
    expect(result.results).toHaveLength(15);
    expect(result.freshCount).toBe(15);
    expect(result.cachedCount).toBe(0);
    expect(result.failedCount).toBe(0);
    expect(result.results.every((r) => r.success && r.data !== null)).toBe(true);
  });

  it('serves warm-cache symbols without spending tokens or re-feeding the buffer', async () => {
    // Warm L1 the way the 60s auto-refresh does.
    for (const symbol of SYMBOLS) {
      cacheService.set(`quote:${symbol}`, quote(symbol), 60);
    }
    mockGetQuotes.mockResolvedValue(SYMBOLS.map((s) => quote(s)));

    const result = await refreshAllStocks();

    expect(mockGetQuotes).toHaveBeenCalledTimes(1);
    expect(result.freshCount).toBe(0);
    expect(result.cachedCount).toBe(15);
    expect(result.failedCount).toBe(0);
    expect(result.results.every((r) => r.cached)).toBe(true);
    // Cached quotes were already ingested when first fetched.
    expect(mockUpdatePrice).not.toHaveBeenCalled();
    expect(mockUpdateLatestQuote).not.toHaveBeenCalled();
  });

  it('counts only stale symbols as fresh and persists only those', async () => {
    const warm = SYMBOLS.slice(0, 5);
    for (const symbol of warm) {
      cacheService.set(`quote:${symbol}`, quote(symbol), 60);
    }
    mockGetQuotes.mockResolvedValue(SYMBOLS.map((s) => quote(s)));

    const result = await refreshAllStocks();

    expect(result.freshCount).toBe(10);
    expect(result.cachedCount).toBe(5);
    expect(result.failedCount).toBe(0);
    expect(mockUpdatePrice).toHaveBeenCalledTimes(10);
    expect(mockUpdateLatestQuote).toHaveBeenCalledTimes(10);
    const persisted = mockUpdatePrice.mock.calls.map((c) => c[0] as string);
    expect(persisted.sort()).toEqual(SYMBOLS.slice(5).sort());
  });

  it('counts rate-limit-served quotes as cached and does not persist them', async () => {
    mockGetQuotes.mockResolvedValue(
      SYMBOLS.map((s, i) => (i < 3 ? quote(s, { isCached: true }) : quote(s))),
    );

    const result = await refreshAllStocks();

    expect(result.freshCount).toBe(12);
    expect(result.cachedCount).toBe(3);
    expect(mockUpdatePrice).toHaveBeenCalledTimes(12);
  });

  it('counts market-closed quotes as cached and does not persist them', async () => {
    mockGetQuotes.mockResolvedValue(SYMBOLS.map((s) => quote(s, { isMarketClosed: true })));

    const result = await refreshAllStocks();

    expect(result.freshCount).toBe(0);
    expect(result.cachedCount).toBe(15);
    expect(mockUpdatePrice).not.toHaveBeenCalled();
  });

  it('reports symbols with no quote as failed without failing the sweep', async () => {
    mockGetQuotes.mockResolvedValue(SYMBOLS.slice(0, 14).map((s) => quote(s)));

    const result = await refreshAllStocks();

    expect(result.results).toHaveLength(15);
    expect(result.freshCount).toBe(14);
    expect(result.cachedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    const failed = result.results.find((r) => r.symbol === 'TSLA');
    expect(failed).toEqual({ symbol: 'TSLA', success: false, cached: false, data: null });
  });

  it('persists fresh quotes like the per-symbol refresh (cumulative volume, Finnhub timestamp)', async () => {
    mockGetQuotes.mockResolvedValue([quote('NVDA'), ...SYMBOLS.slice(1).map((s) => quote(s, { isCached: true }))]);

    await refreshAllStocks();

    expect(mockUpdatePrice).toHaveBeenCalledTimes(1);
    expect(mockUpdatePrice).toHaveBeenCalledWith('NVDA', 150.25, 1000000, expect.any(Number), 'api', 'cumulative');
    expect(mockUpdateLatestQuote).toHaveBeenCalledTimes(1);
    expect(mockUpdateLatestQuote).toHaveBeenCalledWith(
      'NVDA',
      {
        currentPrice: 150.25,
        change: 2.5,
        changePercent: 1.69,
        high: 152.0,
        low: 148.5,
        open: 149.0,
        previousClose: 147.75,
        volume: 1000000,
      },
      'api',
      1760000000 * 1000,
    );
  });

  it('a persist failure for one symbol does not fail the others', async () => {
    mockGetQuotes.mockResolvedValue(SYMBOLS.map((s) => quote(s)));
    mockUpdateLatestQuote.mockRejectedValueOnce(new Error('Redis down'));

    const result = await refreshAllStocks();

    expect(result.freshCount).toBe(15);
    expect(result.failedCount).toBe(0);
    expect(result.results.every((r) => r.success)).toBe(true);
    expect(mockUpdatePrice).toHaveBeenCalledTimes(15);
  });
});
