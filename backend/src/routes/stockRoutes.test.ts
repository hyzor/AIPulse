import express from 'express';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import stockRoutes from './stockRoutes';

import type { StockCandle } from '../services/databaseService';
import type { StockSplit } from '@aipulse/shared';
import type { NextFunction, Request, Response } from 'express';
import type { AddressInfo } from 'node:net';

const {
  mockDbGetDataRange,
  mockDbGetCandles,
  mockDbGetSmooth1DCandles,
  mockRedisGetCandles,
  mockRedisGetConnectionStatus,
  mockFinnhubGetRateLimitStatus,
  mockFinnhubIsConfigured,
  mockGetSplits,
} = vi.hoisted(() => ({
  mockDbGetDataRange: vi.fn(),
  mockDbGetCandles: vi.fn(),
  mockDbGetSmooth1DCandles: vi.fn(),
  mockRedisGetCandles: vi.fn(),
  mockRedisGetConnectionStatus: vi.fn(),
  mockFinnhubGetRateLimitStatus: vi.fn(),
  mockFinnhubIsConfigured: vi.fn(),
  mockGetSplits: vi.fn(),
}));

vi.mock('../services/databaseService', () => ({
  databaseService: {
    getDataRange: mockDbGetDataRange,
    getCandles: mockDbGetCandles,
    getSmooth1DCandles: mockDbGetSmooth1DCandles,
    insertCandles1m: vi.fn(),
  },
}));

vi.mock('../services/redisService', () => ({
  redisService: {
    getCandles: mockRedisGetCandles,
    getConnectionStatus: mockRedisGetConnectionStatus,
  },
}));

vi.mock('../services/finnhubService', () => ({
  finnhubService: {
    getRateLimitStatus: mockFinnhubGetRateLimitStatus,
    isConfigured: mockFinnhubIsConfigured,
  },
}));

vi.mock('../services/splitService', () => ({
  splitService: { getSplits: mockGetSplits },
}));

vi.mock('../services/cacheLookupService', () => ({
  getCachedQuote: vi.fn(),
  getAllCachedQuotes: vi.fn(),
}));

vi.mock('../services/candleBufferService', () => ({
  candleBufferService: { manualFlush: vi.fn(), getStats: vi.fn() },
}));

vi.mock('../services/gapDetectionService', () => ({
  gapDetectionService: { detectGaps: vi.fn(), detectGapsForAll: vi.fn(), getSummary: vi.fn() },
}));

vi.mock('../middleware/requireAdmin', () => ({
  requireAdmin: (_req: Request, _res: Response, next: NextFunction): void => next(),
}));

const SNDK_SPLIT: StockSplit = { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 };

// Daily SNDK candles as stored — raw live-collected prices. Real anchors:
// 19 Nov 2026 close $755.16 (pre-split), 20 Nov 2026 close $79.24.
function sndks1d(): StockCandle[] {
  return [
    { time: new Date('2026-11-17T14:30:00Z'), symbol: 'SNDK', open: 720, high: 730, low: 715, close: 728, volume: 1_200_000, source: 'api' },
    { time: new Date('2026-11-18T14:30:00Z'), symbol: 'SNDK', open: 728, high: 745, low: 726, close: 742, volume: 1_100_000, source: 'api' },
    { time: new Date('2026-11-19T14:30:00Z'), symbol: 'SNDK', open: 742, high: 760, low: 740, close: 755.16, volume: 1_000_000, source: 'api' },
    { time: new Date('2026-11-20T14:30:00Z'), symbol: 'SNDK', open: 94.0, high: 95.0, low: 78.5, close: 79.24, volume: 9_000_000, source: 'api' },
  ];
}

async function getHistory(query: string): Promise<{ status: number; body: Record<string, any> }> {
  const app = express();
  app.use('/api', stockRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const {port} = (server.address() as AddressInfo);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/stocks/SNDK/history?${query}`);
    return { status: res.status, body: await res.json() as Record<string, any> };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('GET /api/stocks/:symbol/history split adjustment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbGetDataRange.mockResolvedValue({ oldest: new Date('2026-11-17'), newest: new Date('2026-11-20') });
    mockRedisGetCandles.mockResolvedValue([]);
    mockRedisGetConnectionStatus.mockReturnValue(true);
    mockFinnhubGetRateLimitStatus.mockReturnValue({ callsRemaining: 50 });
    mockFinnhubIsConfigured.mockReturnValue(false);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adjusts pre-split candles so the 20 Nov cliff is gone (30d, 1d)', async () => {
    mockDbGetCandles.mockResolvedValue(sndks1d());
    mockGetSplits.mockResolvedValue([SNDK_SPLIT]);

    const { status, body } = await getHistory('range=30d&resolution=1d&now=1797028800000');

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    const candles = body.data.candles as Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>;
    expect(candles).toHaveLength(4);
    // 19 Nov close: 755.16 / 8 = 94.395 — not 755.16.
    expect(candles[2].c).toBeCloseTo(94.395, 3);
    expect(candles[2].v).toBe(8_000_000);
    // 20 Nov untouched: the real drop, not the cliff.
    expect(candles[3].c).toBe(79.24);
    expect(candles[3].v).toBe(9_000_000);
    expect(body.meta.splitsApplied).toEqual([{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });

  it('serves candles unadjusted when the symbol has no splits', async () => {
    mockDbGetCandles.mockResolvedValue(sndks1d());
    mockGetSplits.mockResolvedValue([]);

    const { status, body } = await getHistory('range=30d&resolution=1d&now=1797028800000');

    expect(status).toBe(200);
    const candles = body.data.candles as Array<{ c: number }>;
    expect(candles[2].c).toBe(755.16);
    expect(body.meta.splitsApplied).toEqual([]);
  });

  it('adjusts before aggregating, so generated resolutions are adjusted too (30d, 30m)', async () => {
    // 1m bars: two in the same 30m bucket on 19 Nov, one on 20 Nov.
    mockDbGetCandles.mockResolvedValue([
      { time: new Date('2026-11-19T20:30:00Z'), symbol: 'SNDK', open: 742, high: 744, low: 741, close: 744, volume: 1000, source: 'api' },
      { time: new Date('2026-11-19T20:31:00Z'), symbol: 'SNDK', open: 744, high: 745, low: 743, close: 745, volume: 1100, source: 'api' },
      { time: new Date('2026-11-20T14:30:00Z'), symbol: 'SNDK', open: 94, high: 94.5, low: 93.5, close: 93.8, volume: 9000, source: 'api' },
    ]);
    mockGetSplits.mockResolvedValue([SNDK_SPLIT]);

    const { status, body } = await getHistory('range=30d&resolution=30m&now=1797028800000');

    expect(status).toBe(200);
    const candles = body.data.candles as Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>;
    expect(candles).toHaveLength(2);
    // 19 Nov bucket aggregated from adjusted 1m bars: open 742/8, close 745/8.
    expect(candles[0].o).toBeCloseTo(92.75, 3);
    expect(candles[0].c).toBeCloseTo(93.125, 3);
    expect(candles[0].v).toBe(16_800);
    // 20 Nov bucket untouched.
    expect(candles[1].o).toBe(94);
    expect(candles[1].c).toBe(93.8);
  });

  it('still serves history when the split lookup fails', async () => {
    mockDbGetCandles.mockResolvedValue(sndks1d());
    mockGetSplits.mockRejectedValue(new Error('splits down'));

    const { status, body } = await getHistory('range=30d&resolution=1d&now=1797028800000');

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.candles).toHaveLength(4);
  });
});
