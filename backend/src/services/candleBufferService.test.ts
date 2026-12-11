import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { CandleBufferService } from './candleBufferService';

import type { RedisCandle } from './redisService';

const {
  mockAddCandle,
  mockGetTrackedSymbols,
  mockGetAllCandles,
  mockSetPendingFlush,
  mockClearCandlesBefore,
  mockClearPendingFlush,
  mockTrimOldCandles,
  mockInsertCandles1m,
} = vi.hoisted(() => ({
  mockAddCandle: vi.fn(),
  mockGetTrackedSymbols: vi.fn(),
  mockGetAllCandles: vi.fn(),
  mockSetPendingFlush: vi.fn(),
  mockClearCandlesBefore: vi.fn(),
  mockClearPendingFlush: vi.fn(),
  mockTrimOldCandles: vi.fn(),
  mockInsertCandles1m: vi.fn(),
}));

vi.mock('./redisService', () => ({
  redisService: {
    addCandle: mockAddCandle,
    getTrackedSymbols: mockGetTrackedSymbols,
    getAllCandles: mockGetAllCandles,
    setPendingFlush: mockSetPendingFlush,
    clearCandlesBefore: mockClearCandlesBefore,
    clearPendingFlush: mockClearPendingFlush,
    trimOldCandles: mockTrimOldCandles,
  },
}));

vi.mock('./databaseService', () => ({
  databaseService: {
    insertCandles1m: mockInsertCandles1m,
  },
}));

function candle(overrides: Partial<RedisCandle> = {}): RedisCandle {
  return {
    time: 1760000000000,
    symbol: 'NVDA',
    open: 150,
    high: 152,
    low: 149,
    close: 151,
    volume: 1000,
    source: 'api',
    ...overrides,
  };
}

describe('CandleBufferService.updatePrice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddCandle.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens a 1-minute buffer rounded down to the minute', async () => {
    const service = new CandleBufferService();
    const tickTime = new Date('2026-01-05T15:00:30Z').getTime();

    service.updatePrice('NVDA', 150.25, 100, tickTime, 'api');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(1);
    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      time: new Date('2026-01-05T15:00:00Z').getTime(),
      open: 150.25,
      high: 150.25,
      low: 150.25,
      close: 150.25,
      volume: 100,
      source: 'api',
    }));
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 1, pendingFlushes: 0 });
  });

  it('aggregates ticks within the same minute into one OHLCV bar', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, base + 1000, 'api');
    service.updatePrice('NVDA', 152, 50, base + 20000, 'api');
    service.updatePrice('NVDA', 149, 200, base + 40000, 'api');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(1);
    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      open: 150,
      high: 152,
      low: 149,
      close: 149,
      volume: 350,
    }));
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 3, pendingFlushes: 0 });
  });

  it('flushes the previous minute and starts a new buffer on rollover', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    service.updatePrice('NVDA', 155, 10, minuteTwo + 5000, 'api');
    // The rollover flush is fire-and-forget; let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockAddCandle).toHaveBeenCalledTimes(1);
    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      time: minuteOne,
      open: 150,
      close: 150,
      volume: 100,
    }));
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 1, pendingFlushes: 0 });
  });

  it('upgrades the buffer source to websocket, and never downgrades it', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, base + 1000, 'api');
    service.updatePrice('NVDA', 151, 100, base + 2000, 'websocket');
    service.updatePrice('NVDA', 152, 100, base + 3000, 'api');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      source: 'websocket',
    }));
  });

  it('flushL1ToRedis writes every buffer but does not clear them mid-minute', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, base + 1000, 'api');
    service.updatePrice('AMD', 120, 50, base + 1000, 'api');

    await service.flushL1ToRedis();
    expect(mockAddCandle).toHaveBeenCalledTimes(2);

    // Buffers stay until the minute rolls over (see the note in flushL1ToRedis).
    expect(service.getStats()).toEqual({ l1Buffers: 2, l1TotalUpdates: 2, pendingFlushes: 0 });
  });
});

describe('CandleBufferService.updatePrice with cumulative volume (B3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddCandle.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds only the increase between cumulative daily samples, not the raw totals', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    // Realistic REST /quote sequence: cumulative daily volume within one minute.
    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    service.updatePrice('NVDA', 151, 1000500, base + 20000, 'api', 'cumulative');
    service.updatePrice('NVDA', 152, 1001200, base + 40000, 'api', 'cumulative');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(1);
    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      // 1,200 shares traded in this minute — not 3,001,700 (the raw sum).
      volume: 1200,
    }));
  });

  it('attributes the delta to the minute the later sample lands in', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    // First sample of the day only sets the baseline; its bar has no
    // attributable volume yet.
    service.updatePrice('NVDA', 150, 1000000, minuteOne + 5000, 'api', 'cumulative');
    service.updatePrice('NVDA', 151, 1001200, minuteTwo + 5000, 'api', 'cumulative');
    // The rollover flush is fire-and-forget; let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(2);
    expect(mockAddCandle).toHaveBeenNthCalledWith(1, 'NVDA', expect.objectContaining({
      time: minuteOne,
      volume: 0,
    }));
    expect(mockAddCandle).toHaveBeenNthCalledWith(2, 'NVDA', expect.objectContaining({
      time: minuteTwo,
      volume: 1200,
    }));
  });

  it('adds nothing when the cumulative volume is unchanged between samples', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    service.updatePrice('NVDA', 150, 1000000, base + 20000, 'api', 'cumulative');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      volume: 0,
    }));
  });

  it('re-bases on a cumulative decrease instead of going negative', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    // Day rollover (or a Finnhub correction): the daily total drops.
    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    service.updatePrice('NVDA', 150, 500, base + 20000, 'api', 'cumulative');
    service.updatePrice('NVDA', 151, 1200, base + 40000, 'api', 'cumulative');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      // 0 for the reset sample + 700 traded since the new baseline.
      volume: 700,
    }));
  });

  it('ignores a zero cumulative sample instead of re-basing the baseline to zero', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    // A missing/glitch `v` arrives as 0 (getQuote maps absent `v` to 0).
    service.updatePrice('NVDA', 151, 0, base + 20000, 'api', 'cumulative');
    service.updatePrice('NVDA', 152, 1001200, base + 40000, 'api', 'cumulative');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      // Still just the true increase — not 1,001,200 (whole day re-added).
      volume: 1200,
    }));
  });

  it('does not double-count WebSocket trades when a REST sample follows them', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    // REST seed sets the cumulative baseline for the day.
    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    // Two per-trade WebSocket ticks: 300 shares, counted once.
    service.updatePrice('NVDA', 151, 100, base + 2000, 'websocket');
    service.updatePrice('NVDA', 152, 200, base + 3000, 'websocket');
    // A later REST sample whose daily total includes those 300 shares must
    // only add the 200 shares traded outside the WebSocket feed.
    service.updatePrice('NVDA', 152, 1000500, base + 40000, 'api', 'cumulative');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      volume: 500,
    }));
  });

  it('per-trade WebSocket volume still accumulates directly', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, base + 1000, 'websocket');
    service.updatePrice('NVDA', 152, 50, base + 20000, 'websocket');
    service.updatePrice('NVDA', 149, 200, base + 40000, 'websocket');
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({
      volume: 350,
    }));
  });

  it('re-flushing the same buffer writes the same volume, never a doubled one', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    service.updatePrice('NVDA', 150, 1000000, base + 1000, 'api', 'cumulative');
    service.updatePrice('NVDA', 151, 1001200, base + 20000, 'api', 'cumulative');

    await service.flushL1ToRedis();
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(2);
    expect(mockAddCandle).toHaveBeenNthCalledWith(1, 'NVDA', expect.objectContaining({ volume: 1200 }));
    expect(mockAddCandle).toHaveBeenNthCalledWith(2, 'NVDA', expect.objectContaining({ volume: 1200 }));
  });
});

describe('CandleBufferService failed flush retention (B8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function writtenTimes(): number[] {
    return mockAddCandle.mock.calls.map((call) => (call[1] as RedisCandle).time);
  }

  it('retains a rolled-over buffer when its Redis write fails and writes it once Redis recovers', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    mockAddCandle.mockRejectedValue(new Error('Redis down'));

    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    // Rollover: the minute-one flush fires and fails.
    service.updatePrice('NVDA', 155, 10, minuteTwo + 5000, 'api');
    // Let the fire-and-forget rollover flush settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The failed write was attempted once...
    expect(mockAddCandle).toHaveBeenCalledTimes(1);
    expect(mockAddCandle).toHaveBeenCalledWith('NVDA', expect.objectContaining({ time: minuteOne }));

    // Redis recovers; the next flush must write the retained candle.
    mockAddCandle.mockResolvedValue(undefined);
    await service.flushL1ToRedis();

    // Failed attempt + successful retry (and the live minute-two buffer).
    expect(writtenTimes().filter((t) => t === minuteOne)).toHaveLength(2);
    expect(service.getStats().pendingFlushes).toBe(0);
  });

  it('retries a failed mid-minute flush on the next flush instead of dropping it', async () => {
    const service = new CandleBufferService();
    const base = new Date('2026-01-05T15:00:00Z').getTime();

    mockAddCandle.mockRejectedValue(new Error('Redis down'));
    service.updatePrice('NVDA', 150, 100, base + 1000, 'api');
    await service.flushL1ToRedis();
    expect(mockAddCandle).toHaveBeenCalledTimes(1);

    mockAddCandle.mockResolvedValue(undefined);
    await service.flushL1ToRedis();

    expect(mockAddCandle).toHaveBeenCalledTimes(2);
    expect(mockAddCandle).toHaveBeenNthCalledWith(2, 'NVDA', expect.objectContaining({
      time: base,
      volume: 100,
    }));
  });

  it('does not duplicate a rolled-over candle when the rollover flush succeeds', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    service.updatePrice('NVDA', 155, 10, minuteTwo + 5000, 'api');
    // Let the fire-and-forget rollover flush settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await service.flushL1ToRedis();

    expect(writtenTimes().filter((t) => t === minuteOne)).toHaveLength(1);
    expect(service.getStats().pendingFlushes).toBe(0);
  });

  it('retains every failed rollover for a symbol, not just the latest', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();
    const minuteThree = new Date('2026-01-05T15:02:00Z').getTime();

    mockAddCandle.mockRejectedValue(new Error('Redis down'));

    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    service.updatePrice('NVDA', 151, 100, minuteTwo + 5000, 'api');
    service.updatePrice('NVDA', 152, 100, minuteThree + 5000, 'api');
    // Let both fire-and-forget rollover flushes settle.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockAddCandle).toHaveBeenCalledTimes(2);
    expect(service.getStats().pendingFlushes).toBe(2);

    mockAddCandle.mockResolvedValue(undefined);
    await service.flushL1ToRedis();

    // Failed attempt + successful retry for each rolled-over minute.
    expect(writtenTimes().filter((t) => t === minuteOne)).toHaveLength(2);
    expect(writtenTimes().filter((t) => t === minuteTwo)).toHaveLength(2);
    expect(service.getStats().pendingFlushes).toBe(0);
  });

  it('keeps a failed buffer pending across repeated failed flushes', async () => {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    mockAddCandle.mockRejectedValue(new Error('Redis down'));

    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    service.updatePrice('NVDA', 155, 10, minuteTwo + 5000, 'api');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.getStats().pendingFlushes).toBe(1);

    // Still down: the retry is attempted and the buffer stays pending.
    await service.flushL1ToRedis();
    expect(mockAddCandle).toHaveBeenCalledTimes(3); // rollover + live + pending retry
    expect(service.getStats().pendingFlushes).toBe(1);

    mockAddCandle.mockResolvedValue(undefined);
    await service.flushL1ToRedis();
    expect(writtenTimes().filter((t) => t === minuteOne)).toHaveLength(3);
    expect(service.getStats().pendingFlushes).toBe(0);
  });
});

describe('CandleBufferService.flushRedisToDatabase', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertCandles1m.mockResolvedValue(1);
    mockSetPendingFlush.mockResolvedValue(undefined);
    mockClearCandlesBefore.mockResolvedValue(undefined);
    mockClearPendingFlush.mockResolvedValue(undefined);
    mockTrimOldCandles.mockResolvedValue(undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('flushes only closed candles and keeps the in-progress minute in Redis', async () => {
    const service = new CandleBufferService();
    const now = Date.now();
    const currentMinute = Math.floor(now / 60000) * 60000;
    const closed = candle({ time: currentMinute - 60000, volume: 500 });
    const openMinute = candle({ time: currentMinute, volume: 50 });

    mockGetTrackedSymbols.mockResolvedValue(['NVDA']);
    mockGetAllCandles.mockResolvedValue([closed, openMinute]);

    const flushed = await service.flushRedisToDatabase();

    expect(flushed).toBe(1);
    expect(mockInsertCandles1m).toHaveBeenCalledTimes(1);
    const inserted = mockInsertCandles1m.mock.calls[0]?.[0] as unknown[];
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ symbol: 'NVDA', volume: 500 });
    expect(mockClearCandlesBefore).toHaveBeenCalledWith('NVDA', currentMinute);
  });

  it('returns 0 and inserts nothing when there is nothing to flush', async () => {
    const service = new CandleBufferService();
    mockGetTrackedSymbols.mockResolvedValue(['NVDA']);
    mockGetAllCandles.mockResolvedValue([]);

    expect(await service.flushRedisToDatabase()).toBe(0);
    expect(mockInsertCandles1m).not.toHaveBeenCalled();
  });

  it('returns 0 when Redis itself fails', async () => {
    const service = new CandleBufferService();
    mockGetTrackedSymbols.mockRejectedValue(new Error('Redis down'));

    expect(await service.flushRedisToDatabase()).toBe(0);
  });
});

describe('CandleBufferService.flushPendingBuffersToDatabase (B12 shutdown fallback)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInsertCandles1m.mockResolvedValue(1);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Build one closed-minute bar stuck in `pendingFlushes` (B8): Redis down
  // at the rollover, so the minute-one flush fails and is retained.
  async function withPendingBar(): Promise<{ service: CandleBufferService; minuteOne: number }> {
    const service = new CandleBufferService();
    const minuteOne = new Date('2026-01-05T15:00:00Z').getTime();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    mockAddCandle.mockRejectedValue(new Error('Redis down'));
    service.updatePrice('NVDA', 150, 100, minuteOne + 5000, 'api');
    service.updatePrice('NVDA', 155, 10, minuteTwo + 5000, 'api');
    // Let the fire-and-forget rollover flush settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.getStats().pendingFlushes).toBe(1);
    return { service, minuteOne };
  }

  it('writes closed pending bars directly to the DB and clears them', async () => {
    const { service, minuteOne } = await withPendingBar();

    const result = await service.flushPendingBuffersToDatabase();

    expect(result).toEqual({ saved: 1, lost: 0 });
    expect(mockInsertCandles1m).toHaveBeenCalledTimes(1);
    const inserted = mockInsertCandles1m.mock.calls[0]?.[0] as unknown[];
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      symbol: 'NVDA',
      open: 150,
      high: 150,
      low: 150,
      close: 150,
      volume: 100,
    });
    expect((inserted[0] as { time: Date }).time.getTime()).toBe(minuteOne);
    expect(service.getStats().pendingFlushes).toBe(0);
  });

  it('does nothing when nothing is pending', async () => {
    const service = new CandleBufferService();

    await expect(service.flushPendingBuffersToDatabase()).resolves.toEqual({ saved: 0, lost: 0 });
    expect(mockInsertCandles1m).not.toHaveBeenCalled();
  });

  it('leaves pending bars in place and reports them lost when the DB insert fails', async () => {
    const { service } = await withPendingBar();
    mockInsertCandles1m.mockRejectedValue(new Error('DB down'));

    const result = await service.flushPendingBuffersToDatabase();

    expect(result).toEqual({ saved: 0, lost: 1 });
    expect(service.getStats().pendingFlushes).toBe(1);
  });

  it('never writes the live open-minute buffer to the DB', async () => {
    const { service } = await withPendingBar();
    const minuteTwo = new Date('2026-01-05T15:01:00Z').getTime();

    await service.flushPendingBuffersToDatabase();

    const inserted = mockInsertCandles1m.mock.calls[0]?.[0] as { time: Date }[];
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.time.getTime()).not.toBe(minuteTwo);
    // The live buffer is untouched by the fallback.
    expect(service.getStats().l1Buffers).toBe(1);
  });
});
