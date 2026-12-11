import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import type { TodayStatus } from '../types';

const { mockGetTodayStatus } = vi.hoisted(() => ({
  mockGetTodayStatus: vi.fn(),
}));

vi.mock('../services/stockService', () => ({
  stockService: { getTodayStatus: mockGetTodayStatus },
}));

const HOLIDAY: TodayStatus = { isHoliday: true, holidayName: 'Christmas', isTradingDay: false };
const TRADING_DAY: TodayStatus = { isHoliday: false, holidayName: null, isTradingDay: true };

describe('marketHolidayCache', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockGetTodayStatus.mockResolvedValue(TRADING_DAY);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reports a holiday once the status is fetched', async () => {
    mockGetTodayStatus.mockResolvedValue(HOLIDAY);
    const mod = await import('./marketHolidayCache');
    await vi.advanceTimersByTimeAsync(0);

    expect(mod.isMarketHoliday()).toBe(true);
  });

  it('reports no holiday on a trading day', async () => {
    const mod = await import('./marketHolidayCache');
    await vi.advanceTimersByTimeAsync(0);

    expect(mod.isMarketHoliday()).toBe(false);
    expect(mockGetTodayStatus).toHaveBeenCalledTimes(1);
  });

  it('notifies subscribers when the status arrives', async () => {
    mockGetTodayStatus.mockResolvedValue(HOLIDAY);
    const mod = await import('./marketHolidayCache');
    const seen: TodayStatus[] = [];
    mod.subscribe((status) => seen.push(status));

    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toEqual([HOLIDAY]);
  });

  it('calls a late subscriber immediately with the cached status', async () => {
    const mod = await import('./marketHolidayCache');
    await vi.advanceTimersByTimeAsync(0);

    const seen: TodayStatus[] = [];
    mod.subscribe((status) => seen.push(status));

    expect(seen).toEqual([TRADING_DAY]);
  });

  it('stops notifying after unsubscribe', async () => {
    const mod = await import('./marketHolidayCache');
    await vi.advanceTimersByTimeAsync(0);

    const seen: TodayStatus[] = [];
    const unsubscribe = mod.subscribe((status) => seen.push(status));
    expect(seen).toHaveLength(1);
    unsubscribe();

    mockGetTodayStatus.mockResolvedValue(HOLIDAY);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);

    expect(seen).toHaveLength(1);
  });

  it('falls back to a trading day when the fetch fails', async () => {
    mockGetTodayStatus.mockRejectedValue(new Error('backend down'));
    const mod = await import('./marketHolidayCache');
    const seen: TodayStatus[] = [];
    mod.subscribe((status) => seen.push(status));

    await vi.advanceTimersByTimeAsync(0);

    expect(mod.isMarketHoliday()).toBe(false);
    expect(seen).toEqual([TRADING_DAY]);
  });

  it('refreshes the status hourly', async () => {
    await import('./marketHolidayCache');
    await vi.advanceTimersByTimeAsync(0);
    expect(mockGetTodayStatus).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(mockGetTodayStatus).toHaveBeenCalledTimes(2);
  });
});
