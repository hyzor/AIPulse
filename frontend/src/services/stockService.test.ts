import { TRACKED_STOCKS } from '@aipulse/shared';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';


import { stockService } from './stockService';

function quote(symbol: string): object {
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

describe('stockService refresh (B10)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('refreshAllStocks makes exactly one request for all 15 symbols', async () => {
    const symbols = [...TRACKED_STOCKS];
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: symbols.map((s) => ({ symbol: s, success: true, cached: false, data: quote(s) })),
        freshCount: 15,
        cachedCount: 0,
        failedCount: 0,
        rateLimit: { callsRemaining: 35 },
      }),
    });

    const result = await stockService.refreshAllStocks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/stocks/refresh-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(result.results).toHaveLength(15);
    expect(result.freshCount).toBe(15);
    expect(result.cachedCount).toBe(0);
    expect(result.failedCount).toBe(0);
  });

  it('refreshAllStocks surfaces cached counts from the backend', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: [],
        freshCount: 0,
        cachedCount: 15,
        failedCount: 0,
      }),
    });

    const result = await stockService.refreshAllStocks();

    expect(result.freshCount).toBe(0);
    expect(result.cachedCount).toBe(15);
  });

  it('refreshAllStocks throws when the backend rejects', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ success: false, error: 'Failed to refresh stocks' }),
    });

    await expect(stockService.refreshAllStocks()).rejects.toThrow('Failed to refresh stocks');
  });

  it('refreshStock still refreshes a single symbol via its own endpoint', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        cached: false,
        symbol: 'NVDA',
        data: quote('NVDA'),
        message: 'Live data fetched successfully',
      }),
    });

    const result = await stockService.refreshStock('NVDA');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/stocks/NVDA/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(result.success).toBe(true);
    expect(result.data.symbol).toBe('NVDA');
  });
});

describe('stockService getHistory (split markers)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('returns splitsApplied from the history response meta', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          symbol: 'SNDK',
          resolution: '1h',
          from: '2026-11-01T00:00:00.000Z',
          to: '2026-12-01T00:00:00.000Z',
          candles: [],
          cached: true,
          partial: false,
        },
        meta: {
          splitsApplied: [{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }],
        },
      }),
    });

    const result = await stockService.getHistory('SNDK', '30d');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.splitsApplied).toEqual([{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });

  it('returns an empty splits list when the response has no meta', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          symbol: 'NVDA',
          resolution: '1h',
          from: '2026-11-01T00:00:00.000Z',
          to: '2026-12-01T00:00:00.000Z',
          candles: [],
          cached: true,
          partial: false,
        },
      }),
    });

    const result = await stockService.getHistory('NVDA', '30d');

    expect(result.splitsApplied).toEqual([]);
  });

  it('throws when the backend rejects the history request', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: false, error: 'Failed to fetch history for SNDK' }),
    });

    await expect(stockService.getHistory('SNDK', '30d')).rejects.toThrow('Failed to fetch history for SNDK');
  });
});
