// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { HISTORY_CACHE_TTL_MS, TimeRangeProvider, useTimeRange } from './TimeRangeContext';
import { STOCK_CATEGORIES, TRACKED_STOCKS } from '../types';

import type { ReactNode } from 'react';

const { mockGetHistory, mockCheckHealth, mockMarket } = vi.hoisted(() => ({
  mockGetHistory: vi.fn(),
  mockCheckHealth: vi.fn(),
  mockMarket: { isMarketOpen: false },
}));

vi.mock('../services/stockService', () => ({
  stockService: {
    getHistory: mockGetHistory,
    checkHealth: mockCheckHealth,
  },
}));

vi.mock('./MarketStatusContext', () => ({
  useMarketStatus: () => ({ isMarketOpen: mockMarket.isMarketOpen }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return <TimeRangeProvider>{children}</TimeRangeProvider>;
}

const candles = [{ t: 1_700_000_000_000, o: 100, h: 101, l: 99, c: 100.5, v: 1000 }];

describe('TimeRangeProvider history fetching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMarket.isMarketOpen = false;
    mockCheckHealth.mockResolvedValue({ finnhubConfigured: true, cacheStats: { keys: 0 } });
    mockGetHistory.mockImplementation((symbol: string) => Promise.resolve({
      symbol,
      resolution: '5m',
      from: '',
      to: '',
      candles,
      cached: true,
      partial: false,
      splitsApplied: [],
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dedupes concurrent callers: the dashboard grids + category panel cost 15 requests, not 45', async () => {
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    const all = [...TRACKED_STOCKS];

    // Exactly what App mounts on a range change: the All Stocks grid,
    // one grid per category, and CategoryPerformance — all firing
    // fetchAllHistory in the same commit.
    await act(async () => {
      await Promise.all([
        result.current.fetchAllHistory(all),
        ...Object.values(STOCK_CATEGORIES).map((symbols) => result.current.fetchAllHistory(symbols)),
        result.current.fetchAllHistory(all),
      ]);
    });

    expect(mockGetHistory).toHaveBeenCalledTimes(TRACKED_STOCKS.length);
    expect(result.current.historicalData.NVDA?.['1d']?.candles).toEqual(candles);
    expect(result.current.isLoading).toBe(false);
  });

  it('shares one in-flight request even when a forced caller joins it', async () => {
    let resolveHistory: ((_value: unknown) => void) | undefined;
    mockGetHistory.mockImplementation(() => new Promise((resolve) => { resolveHistory = resolve; }));
    const { result } = renderHook(() => useTimeRange(), { wrapper });

    let first: Promise<void> | undefined;
    let second: Promise<void> | undefined;
    act(() => {
      first = result.current.fetchHistory('NVDA');
      second = result.current.fetchHistory('NVDA', { force: true });
    });
    expect(mockGetHistory).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveHistory?.({
        symbol: 'NVDA', resolution: '5m', from: '', to: '',
        candles, cached: true, partial: false, splitsApplied: [],
      });
      await Promise.all([first, second]);
    });
    expect(result.current.historicalData.NVDA?.['1d']?.loading).toBe(false);
  });

  it('serves a switch-back from cache within the TTL, with no loading state', async () => {
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    const all = [...TRACKED_STOCKS];

    await act(async () => { await result.current.fetchAllHistory(all); });
    expect(mockGetHistory).toHaveBeenCalledTimes(15);

    act(() => { result.current.setTimeRange('30d'); });
    await act(async () => { await result.current.fetchAllHistory(all); });
    expect(mockGetHistory).toHaveBeenCalledTimes(30);

    // Back to 1d within the TTL: zero network, charts stay rendered.
    act(() => { result.current.setTimeRange('1d'); });
    await act(async () => { await result.current.fetchAllHistory(all); });
    expect(mockGetHistory).toHaveBeenCalledTimes(30);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.historicalData.NVDA?.['1d']?.loading).toBe(false);
    expect(result.current.historicalData.NVDA?.['1d']?.candles).toEqual(candles);
  });

  it('refetches once the cache entry is older than the TTL', async () => {
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    await act(async () => { await result.current.fetchHistory('NVDA'); });
    expect(mockGetHistory).toHaveBeenCalledTimes(1);

    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + HISTORY_CACHE_TTL_MS + 1);
    await act(async () => { await result.current.fetchHistory('NVDA'); });
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
  });

  it('force bypasses a fresh cache entry (refresh paths)', async () => {
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    await act(async () => { await result.current.fetchHistory('NVDA'); });
    await act(async () => { await result.current.fetchHistory('NVDA', { force: true }); });
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
  });

  it('does not cache failures: the next caller retries', async () => {
    mockGetHistory.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderHook(() => useTimeRange(), { wrapper });

    await act(async () => { await result.current.fetchHistory('NVDA'); });
    expect(result.current.historicalData.NVDA?.['1d']?.error).toBe('boom');

    await act(async () => { await result.current.fetchHistory('NVDA'); });
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
    expect(result.current.historicalData.NVDA?.['1d']?.error).toBeNull();
    expect(result.current.historicalData.NVDA?.['1d']?.candles).toEqual(candles);
  });
});

describe('TimeRangeProvider auto-refresh symbol set (issue #50)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockCheckHealth.mockResolvedValue({ finnhubConfigured: true, cacheStats: { keys: 0 } });
    mockGetHistory.mockImplementation((symbol: string) => Promise.resolve({
      symbol,
      resolution: '5m',
      from: '',
      to: '',
      candles,
      cached: true,
      partial: false,
      splitsApplied: [],
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The symbols the interval actually fetched, from the mock's call log.
  function refreshedSymbols(): string[] {
    return mockGetHistory.mock.calls.map((call) => call[0] as string).sort();
  }

  it('refreshes every tracked symbol on the 60s tick, not just the last grid to fetch', async () => {
    mockMarket.isMarketOpen = true;
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    const all = [...TRACKED_STOCKS];

    // The dashboard's caller pattern on 1d, in mount order: the All
    // Stocks grid, then one grid per category (Tech Giants last).
    // CategoryPerformance does not fetch on 1d. The auto-refresh set
    // used to be whatever the last of these calls passed, so the 60s
    // interval only ever refreshed AMZN/AAPL/TSLA.
    await act(async () => {
      await Promise.all([
        result.current.fetchAllHistory(all),
        ...Object.values(STOCK_CATEGORIES).map((symbols) => result.current.fetchAllHistory(symbols)),
      ]);
    });
    mockGetHistory.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(refreshedSymbols()).toEqual([...TRACKED_STOCKS].sort());
  });

  it('covers all tracked symbols regardless of grid call order', async () => {
    mockMarket.isMarketOpen = true;
    const { result } = renderHook(() => useTimeRange(), { wrapper });

    // Reverse mount order, ending on the smallest category, and never
    // an all-symbols call at all: the refresh set must not depend on
    // who fetched last (or on anyone having fetched everything).
    await act(async () => {
      await Promise.all(
        Object.values(STOCK_CATEGORIES).reverse()
          .map((symbols) => result.current.fetchAllHistory(symbols)),
      );
    });
    mockGetHistory.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(refreshedSymbols()).toEqual([...TRACKED_STOCKS].sort());
  });

  it('keeps the 5-minute cadence with the full set while the market is closed', async () => {
    mockMarket.isMarketOpen = false;
    const { result } = renderHook(() => useTimeRange(), { wrapper });

    await act(async () => {
      await Promise.all([
        result.current.fetchAllHistory([...TRACKED_STOCKS]),
        ...Object.values(STOCK_CATEGORIES).map((symbols) => result.current.fetchAllHistory(symbols)),
      ]);
    });
    mockGetHistory.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mockGetHistory).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    expect(refreshedSymbols()).toEqual([...TRACKED_STOCKS].sort());
  });

  it('does not run the interval on non-1d ranges', async () => {
    mockMarket.isMarketOpen = true;
    const { result } = renderHook(() => useTimeRange(), { wrapper });
    const all = [...TRACKED_STOCKS];

    // On 7d/30d/90d/180d CategoryPerformance also fetches (all symbols,
    // last), but the interval is 1d-only, so nothing ticks.
    act(() => { result.current.setTimeRange('7d'); });
    await act(async () => {
      await Promise.all([
        result.current.fetchAllHistory(all),
        ...Object.values(STOCK_CATEGORIES).map((symbols) => result.current.fetchAllHistory(symbols)),
        result.current.fetchAllHistory(all),
      ]);
    });
    mockGetHistory.mockClear();

    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });

    expect(mockGetHistory).not.toHaveBeenCalled();
  });

  it('lets the freshness cache arbitrate the tick: fresh symbols are skipped, stale ones fetch', async () => {
    mockMarket.isMarketOpen = true;
    const { result } = renderHook(() => useTimeRange(), { wrapper });

    // t=0: NVDA fetched (e.g. by a WS historicalUpdate force-fetch,
    // which stamps the same lastFetched the interval consults).
    await act(async () => { await result.current.fetchHistory('NVDA', { force: true }); });

    // t=30s: AAPL fetched the same way.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await act(async () => { await result.current.fetchHistory('AAPL', { force: true }); });

    mockGetHistory.mockClear();

    // t=60s tick: AAPL is 30s old (fresh) and must be skipped — no
    // duplicate request for work the WS path just did. NVDA is exactly
    // at the TTL boundary (stale) and fetches, as do the never-fetched
    // symbols.
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(refreshedSymbols()).toEqual(TRACKED_STOCKS.filter((s) => s !== 'AAPL').sort());

    // t=120s tick: AAPL is now 90s old and fetches too (heal bound).
    mockGetHistory.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(refreshedSymbols()).toContain('AAPL');
  });
});
