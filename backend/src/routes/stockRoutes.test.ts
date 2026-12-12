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

// Hourly SNDK rows across the ex-date, as stock_candles_1h_aggregation
// returns them — raw live-collected prices. Two hours per session; the
// last hour's close is the session close. Raw daily closes: 19 Nov 746.48,
// 20 Nov 80.98, 23 Nov 81.48 (the reviewer's prod 1d rows; the 21 Nov label
// in the review is a Saturday, so the next session is Monday 23 Nov).
function sndks1h(): StockCandle[] {
  return [
    { time: new Date('2026-11-19T14:00:00Z'), symbol: 'SNDK', open: 740, high: 745, low: 739, close: 744, volume: 400_000, source: 'api' },
    { time: new Date('2026-11-19T20:00:00Z'), symbol: 'SNDK', open: 744, high: 748, low: 742, close: 746.48, volume: 600_000, source: 'api' },
    { time: new Date('2026-11-20T14:00:00Z'), symbol: 'SNDK', open: 94, high: 95, low: 93, close: 94.5, volume: 4_000_000, source: 'api' },
    { time: new Date('2026-11-20T20:00:00Z'), symbol: 'SNDK', open: 94.5, high: 95, low: 78.5, close: 80.98, volume: 5_000_000, source: 'api' },
    { time: new Date('2026-11-23T14:00:00Z'), symbol: 'SNDK', open: 80.5, high: 81, low: 80, close: 80.8, volume: 3_000_000, source: 'api' },
    { time: new Date('2026-11-23T20:00:00Z'), symbol: 'SNDK', open: 80.8, high: 82, low: 80.5, close: 81.48, volume: 4_000_000, source: 'api' },
  ];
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
    // 1d is generated from 1h rows, never fetched as native 1d aggregates.
    expect(mockDbGetCandles).toHaveBeenCalledWith('SNDK', expect.any(Date), expect.any(Date), '1h');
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

  it('does not double-adjust the ex-date daily bar: 1d is generated from adjusted 1h rows (90d, 1d)', async () => {
    // Regression test for the PR #47 review: the native 1d aggregates
    // bucket by UTC day, so the ex-date bucket (2026-11-20 00:00Z = 19:00
    // ET on 19 Nov) was divided by 8 a second time — the 20 Nov bar read
    // 10.12 instead of 80.98, a new -89%/+705% cliff. The handler now
    // fetches 1h rows and aggregates to days after adjusting, so the
    // ex-date bar is never divided.
    //
    // The mock is resolution-aware: asked for '1d' it returns the actual
    // prod UTC-bucketed daily rows (what the old code consumed); asked for
    // '1h' it returns the hourly rows the new code consumes. On the old
    // code this test fails with the 20 Nov close at 10.12.
    mockDbGetCandles.mockImplementation((_symbol: string, _from: Date, _to: Date, resolution: string) => {
      if (resolution === '1d') {
        // Prod stock_candles_1d_aggregation rows, raw: 19 Nov close 746.48
        // (= 93.31 x 8), 20 Nov 80.98, 23 Nov 81.48.
        return Promise.resolve([
          { time: new Date('2026-11-19T00:00:00Z'), symbol: 'SNDK', open: 740, high: 752, low: 738, close: 746.48, volume: 1_000_000, source: 'api' },
          { time: new Date('2026-11-20T00:00:00Z'), symbol: 'SNDK', open: 94, high: 95, low: 78.5, close: 80.98, volume: 9_000_000, source: 'api' },
          { time: new Date('2026-11-23T00:00:00Z'), symbol: 'SNDK', open: 80.5, high: 82, low: 80, close: 81.48, volume: 8_000_000, source: 'api' },
        ]);
      }
      return Promise.resolve(sndks1h());
    });
    mockGetSplits.mockResolvedValue([SNDK_SPLIT]);

    const { status, body } = await getHistory('range=90d&resolution=1d&now=1797028800000');

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.resolution).toBe('1d');
    // The handler must fetch 1h, never the native 1d aggregates.
    expect(mockDbGetCandles).toHaveBeenCalledWith('SNDK', expect.any(Date), expect.any(Date), '1h');
    const candles = body.data.candles as Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>;
    expect(candles).toHaveLength(3);
    // 19 Nov (Thu): adjusted — 746.48 / 8 = 93.31.
    expect(candles[0].c).toBeCloseTo(93.31, 2);
    expect(candles[0].v).toBe(8_000_000);
    // 20 Nov (Fri, ex-date): NOT divided again — 80.98, not 10.12.
    expect(candles[1].c).toBeCloseTo(80.98, 2);
    expect(candles[1].v).toBe(9_000_000);
    // 23 Nov (Mon): untouched.
    expect(candles[2].c).toBeCloseTo(81.48, 2);
    // No relocated cliff: the moves are the real ones, not -89%/+705%.
    expect(candles[1].c / candles[0].c - 1).toBeCloseTo(-0.132, 2);
    expect(candles[2].c / candles[1].c - 1).toBeCloseTo(0.006, 2);
    expect(body.meta.splitsApplied).toEqual([{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });

  it.each([
    ['90d', 90],
    ['180d', 180],
    ['365d', 365],
  ])('defaults %s to daily bars over a %i-day window, split-adjusted', async (range, days) => {
    // No explicit resolution: the 3M/6M/1Y ranges must pick '1d'
    // themselves (180d previously fell through to the '1h' default, and
    // 365d would too without its own case — the numeric-days fallback
    // only fixes the window, not the resolution). The stored
    // history here is only the November hourly rows — far shorter than
    // the window — which must degrade gracefully: serve what exists.
    mockDbGetCandles.mockResolvedValue(sndks1h());
    mockGetSplits.mockResolvedValue([SNDK_SPLIT]);

    const { status, body } = await getHistory(`range=${range}&now=1797028800000`);

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.resolution).toBe('1d');
    // Daily bars are generated from 1h rows, never the native 1d aggregates.
    expect(mockDbGetCandles).toHaveBeenCalledWith('SNDK', expect.any(Date), expect.any(Date), '1h');
    // The window is exactly the range length, ending at the client time.
    const from = new Date(body.data.from as string).getTime();
    const to = new Date(body.data.to as string).getTime();
    expect(to).toBe(1797028800000);
    expect(to - from).toBe(days * 24 * 60 * 60 * 1000);
    // The November rows aggregate to three daily bars; the ex-date bar
    // (20 Nov, UTC-midnight bucket) is not divided a second time.
    const candles = body.data.candles as Array<{ t: number; c: number; v: number }>;
    expect(candles).toHaveLength(3);
    expect(candles[1].t).toBe(Date.UTC(2026, 10, 20));
    expect(candles[0].c).toBeCloseTo(93.31, 2);
    expect(candles[1].c).toBeCloseTo(80.98, 2);
    expect(body.meta.splitsApplied).toEqual([{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });
  it('serves a full 1Y window as ~252 daily bars from bounded 1h rows, split-adjusted', async () => {
    // A full year of stored history: hourly rows (7 per session) on
    // weekdays from 12 Dec 2025 to 11 Dec 2026, raw prices — $800
    // closes before SNDK's 20 Nov 2026 ex-date, $100 after. The 1h
    // fetch must stay bounded by the 365-day window (~1,764 rows), and
    // the split adjustment must hold across the whole window: every
    // daily bar reads $100, with no cliff at the ex-date.
    const exDate = Date.UTC(2026, 10, 20);
    const hourly: StockCandle[] = [];
    for (let t = Date.UTC(2025, 11, 12); t <= Date.UTC(2026, 11, 11); t += 24 * 60 * 60 * 1000) {
      const day = new Date(t).getUTCDay();
      if (day === 0 || day === 6) { continue; }
      const close = t < exDate ? 800 : 100;
      for (let hour = 14; hour <= 20; hour++) {
        hourly.push({
          time: new Date(t + hour * 60 * 60 * 1000),
          symbol: 'SNDK',
          open: close, high: close, low: close, close,
          volume: 1000,
          source: 'api',
        });
      }
    }
    expect(hourly.length).toBeLessThan(1900);
    mockDbGetCandles.mockResolvedValue(hourly);
    mockGetSplits.mockResolvedValue([SNDK_SPLIT]);

    const { status, body } = await getHistory('range=365d&now=1797028800000');

    expect(status).toBe(200);
    expect(body.data.resolution).toBe('1d');
    // The DB query is bounded to exactly the 365-day window at 1h.
    expect(mockDbGetCandles).toHaveBeenCalledWith(
      'SNDK',
      new Date(1797028800000 - 365 * 24 * 60 * 60 * 1000),
      new Date(1797028800000),
      '1h',
    );
    const candles = body.data.candles as Array<{ t: number; c: number; v: number }>;
    // One daily bar per weekday in the window (~252 trading days).
    expect(candles.length).toBeGreaterThan(252);
    expect(candles.length).toBeLessThan(270);
    // Adjusted throughout: pre-split $800 / 8 = $100, ex-date and after
    // untouched at $100 — no -87.5% cliff anywhere in the year.
    expect(candles[0].c).toBe(100);
    const exDateBar = candles.find((c) => c.t === exDate);
    const preSplitBar = candles[candles.findIndex((c) => c.t === exDate) - 1];
    expect(preSplitBar.c).toBe(100);
    expect(exDateBar?.c).toBe(100);
    expect(candles[candles.length - 1].c).toBe(100);
    // Volumes follow the same adjustment: 7 hours x 1,000, x8 pre-split.
    expect(preSplitBar.v).toBe(56_000);
    expect(exDateBar?.v).toBe(7_000);
    expect(body.meta.splitsApplied).toEqual([{ date: '2026-11-20', fromFactor: 1, toFactor: 8 }]);
  });

});

describe('GET /api/stocks/:symbol/history Redis merge window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbGetDataRange.mockResolvedValue({ oldest: new Date('2026-11-17'), newest: new Date('2026-11-20') });
    mockRedisGetCandles.mockResolvedValue([]);
    mockRedisGetConnectionStatus.mockReturnValue(true);
    mockFinnhubGetRateLimitStatus.mockReturnValue({ callsRemaining: 50 });
    mockFinnhubIsConfigured.mockReturnValue(false);
    mockGetSplits.mockResolvedValue([]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('queries Redis only from the last DB candle, not the whole window (180d)', async () => {
    // DB tail at 23 Nov 20:00Z (last sndks1h row); Redis retains 7 days
    // of 1m candles, so the old whole-window query fetched ~1,950
    // members/symbol and the merge discarded everything at or before
    // this timestamp anyway.
    const dbLatest = Date.parse('2026-11-23T20:00:00Z');
    mockDbGetCandles.mockResolvedValue(sndks1h());
    mockRedisGetCandles.mockResolvedValue([
      // At dbLatest: excluded by the merge filter, as before.
      { time: dbLatest, symbol: 'SNDK', open: 1, high: 1, low: 1, close: 1, volume: 1, source: 'api' },
      // Newer than DB: merged in.
      { time: dbLatest + 60_000, symbol: 'SNDK', open: 82, high: 83, low: 81, close: 82.5, volume: 500, source: 'api' },
    ]);

    const { status, body } = await getHistory('range=180d&now=1797028800000');

    expect(status).toBe(200);
    expect(mockRedisGetCandles).toHaveBeenCalledWith('SNDK', dbLatest, 1797028800000);
    const candles = body.data.candles as Array<{ t: number; c: number }>;
    // The newer Redis minute lands in the 23 Nov daily bucket and sets
    // its close; the at-dbLatest member (close 1) never appears.
    const nov23 = candles.find((c) => c.t === Date.UTC(2026, 10, 23));
    expect(nov23?.c).toBe(82.5);
    expect(body.meta.redisAugmented).toBe(true);
  });

  it('queries the full window from Redis when the DB has no candles', async () => {
    mockDbGetCandles.mockResolvedValue([]);
    const redisTime = Date.parse('2026-12-11T15:00:00Z');
    mockRedisGetCandles.mockResolvedValue([
      { time: redisTime, symbol: 'SNDK', open: 82, high: 83, low: 81, close: 82.5, volume: 500, source: 'api' },
    ]);

    const { status, body } = await getHistory('range=180d&now=1797028800000');

    expect(status).toBe(200);
    const from = 1797028800000 - 180 * 24 * 60 * 60 * 1000;
    expect(mockRedisGetCandles).toHaveBeenCalledWith('SNDK', from, 1797028800000);
    expect(body.data.candles).toHaveLength(1);
    expect(body.data.candles[0].c).toBe(82.5);
  });

  it('runs the data-range lookup in parallel with the candle query', async () => {
    let resolveDataRange: ((_value: { oldest: Date; newest: Date }) => void) | undefined;
    mockDbGetDataRange.mockImplementation(() => new Promise((resolve) => { resolveDataRange = resolve; }));
    mockDbGetCandles.mockResolvedValue(sndks1h());

    const pending = getHistory('range=180d&now=1797028800000');
    // The candle query must start while getDataRange is still pending —
    // serial awaits were two DB roundtrips per request.
    await vi.waitFor(() => { expect(mockDbGetCandles).toHaveBeenCalled(); });
    resolveDataRange?.({ oldest: new Date('2026-11-17'), newest: new Date('2026-11-20') });

    const { status, body } = await pending;
    expect(status).toBe(200);
    expect(body.meta.dbRange.oldest).toBe('2026-11-17T00:00:00.000Z');
  });
});
