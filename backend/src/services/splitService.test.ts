import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { cacheService } from './cacheService';
import { SplitService } from './splitService';

import type { StockSplit } from '@aipulse/shared';

const { mockGetStockSplits, mockRedisGetJson, mockRedisSetJson } = vi.hoisted(() => ({
  mockGetStockSplits: vi.fn(),
  mockRedisGetJson: vi.fn(),
  mockRedisSetJson: vi.fn(),
}));

vi.mock('./finnhubService', () => ({
  finnhubService: { getStockSplits: mockGetStockSplits },
}));

vi.mock('./redisService', () => ({
  redisService: { getJson: mockRedisGetJson, setJson: mockRedisSetJson },
}));

const SNDK_SPLIT: StockSplit = { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 };
const NVDA_SPLIT: StockSplit = { symbol: 'NVDA', date: '2024-06-10', fromFactor: 1, toFactor: 10 };

describe('splitService.getSplits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheService.flush();
    mockRedisGetJson.mockResolvedValue(null);
    mockRedisSetJson.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('merges the API result with the registry and dedupes by (symbol, date)', async () => {
    // The API returns the same SNDK split the registry already has.
    mockGetStockSplits.mockResolvedValue([SNDK_SPLIT]);

    const splits = await new SplitService().getSplits('SNDK');

    expect(splits).toEqual([SNDK_SPLIT]);
    expect(mockGetStockSplits).toHaveBeenCalledTimes(1);
    expect(mockGetStockSplits).toHaveBeenCalledWith('SNDK', '2024-01-01', expect.any(String));
  });

  it('returns API splits for a symbol the registry does not cover', async () => {
    mockGetStockSplits.mockResolvedValue([NVDA_SPLIT]);

    const splits = await new SplitService().getSplits('NVDA');

    expect(splits).toEqual([NVDA_SPLIT]);
  });

  it('falls back to the registry when the API is unavailable (premium-only 403) and never throws', async () => {
    // finnhubService re-throws the premium-only 403 so the caller can
    // back off; every other failure returns null instead.
    mockGetStockSplits.mockRejectedValue(new Error('Finnhub API error: 403 - Forbidden'));

    const service = new SplitService();
    const splits = await service.getSplits('SNDK');

    expect(splits).toEqual([SNDK_SPLIT]);

    // Backoff: after the 403 the API is not retried, even with a cold cache.
    cacheService.flush();
    const again = await service.getSplits('SNDK');
    expect(again).toEqual([SNDK_SPLIT]);
    expect(mockGetStockSplits).toHaveBeenCalledTimes(1);
  });

  it('does NOT back off on a transient failure (null) — the API is retried on the next cache expiry', async () => {
    mockGetStockSplits.mockResolvedValue(null);

    const service = new SplitService();
    const splits = await service.getSplits('SNDK');

    expect(splits).toEqual([SNDK_SPLIT]);

    // No backoff was set: with a cold cache the API is called again.
    cacheService.flush();
    const again = await service.getSplits('SNDK');
    expect(again).toEqual([SNDK_SPLIT]);
    expect(mockGetStockSplits).toHaveBeenCalledTimes(2);
  });

  it('returns an empty list (not an error) for a symbol with no splits anywhere', async () => {
    mockGetStockSplits.mockResolvedValue([]);

    const splits = await new SplitService().getSplits('AAPL');

    expect(splits).toEqual([]);
  });

  it('serves the second call from the L1 cache without hitting the API again', async () => {
    mockGetStockSplits.mockResolvedValue([SNDK_SPLIT]);

    const service = new SplitService();
    await service.getSplits('SNDK');
    await service.getSplits('SNDK');

    expect(mockGetStockSplits).toHaveBeenCalledTimes(1);
  });

  it('serves from Redis when L1 is cold, without hitting the API', async () => {
    mockRedisGetJson.mockResolvedValue([SNDK_SPLIT]);

    const splits = await new SplitService().getSplits('SNDK');

    expect(splits).toEqual([SNDK_SPLIT]);
    expect(mockGetStockSplits).not.toHaveBeenCalled();
  });

  it('still answers from the registry when Redis is down', async () => {
    mockRedisGetJson.mockRejectedValue(new Error('Redis down'));
    mockRedisSetJson.mockRejectedValue(new Error('Redis down'));
    mockGetStockSplits.mockResolvedValue(null);

    const splits = await new SplitService().getSplits('SNDK');

    expect(splits).toEqual([SNDK_SPLIT]);
  });
});
