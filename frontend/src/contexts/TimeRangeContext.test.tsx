// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { HISTORY_CACHE_TTL_MS, TimeRangeProvider, useTimeRange } from './TimeRangeContext';
import { STOCK_CATEGORIES, TRACKED_STOCKS } from '../types';

import type { ReactNode } from 'react';

const { mockGetHistory, mockCheckHealth } = vi.hoisted(() => ({
  mockGetHistory: vi.fn(),
  mockCheckHealth: vi.fn(),
}));

vi.mock('../services/stockService', () => ({
  stockService: {
    getHistory: mockGetHistory,
    checkHealth: mockCheckHealth,
  },
}));

vi.mock('./MarketStatusContext', () => ({
  useMarketStatus: () => ({ isMarketOpen: false }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return <TimeRangeProvider>{children}</TimeRangeProvider>;
}

const candles = [{ t: 1_700_000_000_000, o: 100, h: 101, l: 99, c: 100.5, v: 1000 }];

describe('TimeRangeProvider history fetching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
