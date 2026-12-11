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
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 1 });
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
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 3 });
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
    expect(service.getStats()).toEqual({ l1Buffers: 1, l1TotalUpdates: 1 });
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
    expect(service.getStats()).toEqual({ l1Buffers: 2, l1TotalUpdates: 2 });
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
