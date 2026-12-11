import { isMarketOpen } from '@aipulse/shared';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  calculatePeriodChange,
  checkMarketOpen,
  formatChange,
  formatCurrency,
  formatNumber,
  formatRelativeTime,
  formatTimestamp,
  getChangeBgColor,
  getChangeColor,
  getChangeLabel,
  getDayInTimezone,
  getExchangeForSymbol,
  getFreshnessColor,
  getLastTradingDay,
  isAfterMarketClose,
  isBeforeMarketOpen,
  isFromLastTradingDay,
  isSameTradingDay,
  isWeekend,
} from './format';

// The formatting helpers use the runner's local timezone in places
// (toLocaleTimeString, local-day comparisons), so pin it for determinism.
// It only needs to be set before any test formats a date.
beforeEach(() => {
  vi.stubEnv('TZ', 'UTC');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// The holiday lookup would otherwise fetch from the backend on import;
// the tests below assume a non-holiday.
vi.mock('./marketHolidayCache', () => ({
  isMarketHoliday: () => false,
}));

// Monday 2026-01-05, 10:00 ET == 15:00 UTC; Saturday is 2026-01-03.
const MONDAY_10AM_ET = new Date('2026-01-05T15:00:00Z');
const MONDAY_9AM_ET = new Date('2026-01-05T14:00:00Z');
const MONDAY_359PM_ET = new Date('2026-01-05T20:59:00Z');
const MONDAY_4PM_ET = new Date('2026-01-05T21:00:00Z');
const SATURDAY_NOON_ET = new Date('2026-01-03T17:00:00Z');

describe('formatCurrency', () => {
  it('formats USD with two decimals', () => {
    expect(formatCurrency(1234.5)).toBe('$1,234.50');
    expect(formatCurrency(0)).toBe('$0.00');
    expect(formatCurrency(150.25)).toBe('$150.25');
  });

  it('keeps the minus sign for negative values', () => {
    expect(formatCurrency(-99.9)).toBe('-$99.90');
  });
});

describe('formatNumber', () => {
  it('adds K/M/B/T suffixes at the right thresholds', () => {
    expect(formatNumber(0)).toBe('0.00');
    expect(formatNumber(999)).toBe('999.00');
    expect(formatNumber(1000)).toBe('1.00K');
    expect(formatNumber(1500)).toBe('1.50K');
    expect(formatNumber(2.5e6)).toBe('2.50M');
    expect(formatNumber(3e9)).toBe('3.00B');
    expect(formatNumber(4e12)).toBe('4.00T');
  });
});

describe('formatChange / change colors', () => {
  it('signs the percentage', () => {
    expect(formatChange(2.5)).toBe('+2.50%');
    expect(formatChange(-1.25)).toBe('-1.25%');
    expect(formatChange(0)).toBe('+0.00%');
  });

  it('is green for zero or positive, red for negative', () => {
    expect(getChangeColor(1)).toBe('text-neon-green');
    expect(getChangeColor(0)).toBe('text-neon-green');
    expect(getChangeColor(-1)).toBe('text-neon-red');
    expect(getChangeBgColor(1)).toBe('bg-neon-green/10');
    expect(getChangeBgColor(-1)).toBe('bg-neon-red/10');
  });
});

describe('calculatePeriodChange', () => {
  const candle = (o: number, c: number) => ({ t: 0, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 });

  it('measures change from the first candle open to the current price', () => {
    expect(calculatePeriodChange([candle(100, 105), candle(105, 110)], 110))
      .toEqual({ change: 10, changePercent: 10, referencePrice: 100 });
    expect(calculatePeriodChange([candle(100, 95), candle(95, 90)], 90))
      .toEqual({ change: -10, changePercent: -10, referencePrice: 100 });
  });

  it('ignores later candles when fixing the reference price', () => {
    expect(calculatePeriodChange([candle(100, 80), candle(80, 90)], 90)?.referencePrice).toBe(100);
  });

  it('returns null without at least two candles or a positive open', () => {
    expect(calculatePeriodChange(undefined, 110)).toBeNull();
    expect(calculatePeriodChange([], 110)).toBeNull();
    expect(calculatePeriodChange([candle(100, 110)], 110)).toBeNull();
    expect(calculatePeriodChange([candle(0, 110), candle(110, 110)], 110)).toBeNull();
  });
});

describe('formatTimestamp', () => {
  it('formats a seconds timestamp as HH:MM:SS', () => {
    expect(formatTimestamp(0)).toBe('00:00:00');
    expect(formatTimestamp(3600)).toBe('01:00:00');
    expect(formatTimestamp(45296)).toBe('12:34:56');
  });
});

describe('formatRelativeTime / getFreshnessColor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MONDAY_10AM_ET);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('describes recent timestamps relatively', () => {
    const now = MONDAY_10AM_ET.getTime();
    expect(formatRelativeTime(now - 5 * 1000)).toBe('just now');
    expect(formatRelativeTime(now - 30 * 1000)).toBe('30s ago');
    expect(formatRelativeTime(now - 2 * 60 * 1000)).toBe('2m ago');
    expect(formatRelativeTime(now - 3 * 60 * 60 * 1000)).toBe('3h ago');
    expect(formatRelativeTime(now - 26 * 60 * 60 * 1000)).toBe('yesterday');
    expect(formatRelativeTime(now - 3 * 24 * 60 * 60 * 1000)).toBe('3d ago');
  });

  it('grades freshness from green to orange', () => {
    const now = MONDAY_10AM_ET.getTime();
    expect(getFreshnessColor(now - 30 * 1000)).toBe('text-neon-green');
    expect(getFreshnessColor(now - 3 * 60 * 1000)).toBe('text-green-400');
    expect(getFreshnessColor(now - 10 * 60 * 1000)).toBe('text-yellow-400');
    expect(getFreshnessColor(now - 20 * 60 * 1000)).toBe('text-orange-400');
  });
});

describe('getExchangeForSymbol', () => {
  it('maps NYSE symbols and defaults the rest to NASDAQ', () => {
    expect(getExchangeForSymbol('TSM')).toBe('NYSE');
    expect(getExchangeForSymbol('TSLA')).toBe('NYSE');
    expect(getExchangeForSymbol('PLTR')).toBe('NYSE');
    expect(getExchangeForSymbol('NVDA')).toBe('NASDAQ');
    expect(getExchangeForSymbol('AAPL')).toBe('NASDAQ');
  });
});

describe('market-hours helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(MONDAY_10AM_ET);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checkMarketOpen follows 9:30 AM - 4:00 PM ET on weekdays', () => {
    expect(checkMarketOpen('NASDAQ', MONDAY_10AM_ET)).toBe(true);
    expect(checkMarketOpen('NASDAQ', MONDAY_9AM_ET)).toBe(false);
    expect(checkMarketOpen('NASDAQ', MONDAY_4PM_ET)).toBe(false);
    expect(checkMarketOpen('NASDAQ', SATURDAY_NOON_ET)).toBe(false);
    expect(checkMarketOpen('UNKNOWN', MONDAY_10AM_ET)).toBe(false);
  });

  it('checkMarketOpen agrees with the shared isMarketOpen at the 4:00 PM ET boundary (B6)', () => {
    // Both use the half-open [9:30, 16:00) convention: 15:59 is open,
    // 16:00 is closed. (The holiday cache is mocked to non-holiday here.)
    expect(checkMarketOpen('NASDAQ', MONDAY_359PM_ET)).toBe(isMarketOpen(MONDAY_359PM_ET));
    expect(checkMarketOpen('NASDAQ', MONDAY_359PM_ET)).toBe(true);
    expect(checkMarketOpen('NASDAQ', MONDAY_4PM_ET)).toBe(isMarketOpen(MONDAY_4PM_ET));
    expect(checkMarketOpen('NASDAQ', MONDAY_4PM_ET)).toBe(false);
  });

  it('isBeforeMarketOpen / isAfterMarketClose split the trading day', () => {
    expect(isBeforeMarketOpen('NASDAQ', MONDAY_9AM_ET)).toBe(true);
    expect(isBeforeMarketOpen('NASDAQ', MONDAY_10AM_ET)).toBe(false);
    expect(isBeforeMarketOpen('NASDAQ', SATURDAY_NOON_ET)).toBe(false);
    expect(isAfterMarketClose('NASDAQ', new Date('2026-01-05T21:30:00Z'))).toBe(true);
    expect(isAfterMarketClose('NASDAQ', MONDAY_10AM_ET)).toBe(false);
    expect(isAfterMarketClose('UNKNOWN', MONDAY_10AM_ET)).toBe(false);
  });

  it('isWeekend follows the exchange timezone', () => {
    vi.setSystemTime(SATURDAY_NOON_ET);
    expect(isWeekend()).toBe(true);
    vi.setSystemTime(MONDAY_10AM_ET);
    expect(isWeekend()).toBe(false);
  });

  it('isSameTradingDay compares days in the exchange timezone', () => {
    const sameDaySeconds = Date.parse('2026-01-05T14:00:00Z') / 1000;
    const sameDayMs = Date.parse('2026-01-05T14:00:00Z');
    const previousDay = Date.parse('2026-01-04T14:00:00Z') / 1000;
    expect(isSameTradingDay('NASDAQ', sameDaySeconds)).toBe(true);
    expect(isSameTradingDay('NASDAQ', sameDayMs)).toBe(true);
    expect(isSameTradingDay('NASDAQ', previousDay)).toBe(false);
  });

  it('getChangeLabel labels quotes from the user perspective', () => {
    const nowSeconds = MONDAY_10AM_ET.getTime() / 1000;
    expect(getChangeLabel('NVDA', nowSeconds)).toBe('today');

    const yesterdaySeconds = Date.parse('2026-01-04T15:00:00Z') / 1000;
    expect(getChangeLabel('NVDA', yesterdaySeconds)).toBe('yesterday');

    const fridaySeconds = Date.parse('2026-01-02T15:00:00Z') / 1000;
    expect(getChangeLabel('NVDA', fridaySeconds)).toBe('Fri');

    const olderSeconds = Date.parse('2025-12-20T15:00:00Z') / 1000;
    expect(getChangeLabel('NVDA', olderSeconds)).toBe('Dec 20');
  });

  it('getLastTradingDay steps back over the weekend', () => {
    expect(getLastTradingDay()).toBe('2026-01-05');
    vi.setSystemTime(SATURDAY_NOON_ET);
    expect(getLastTradingDay()).toBe('2026-01-02');
    vi.setSystemTime(new Date('2026-01-04T12:00:00Z'));
    expect(getLastTradingDay()).toBe('2026-01-02');
  });

  it('isFromLastTradingDay matches quotes from that day', () => {
    vi.setSystemTime(SATURDAY_NOON_ET);
    expect(isFromLastTradingDay(Date.parse('2026-01-02T15:00:00Z'))).toBe(true);
    expect(isFromLastTradingDay(Date.parse('2026-01-03T15:00:00Z'))).toBe(false);
  });

  it('getDayInTimezone returns midnight of the date in that timezone', () => {
    // 03:00 UTC on Jan 5 is 22:00 EST on Jan 4.
    const day = getDayInTimezone(new Date('2026-01-05T03:00:00Z'), 'America/New_York');
    expect(day.toISOString()).toBe('2026-01-04T00:00:00.000Z');
  });
});

describe('early-close days (B7)', () => {
  // Thanksgiving 2026 is Thu Nov 26, so Fri Nov 27 is the early close (EST).
  const EARLY_CLOSE_1259PM_ET = new Date('2026-11-27T17:59:00Z'); // 12:59 ET
  const EARLY_CLOSE_1PM_ET = new Date('2026-11-27T18:00:00Z'); // 13:00 ET
  // Jul 3 2025 is a Thursday in daylight time (EDT): early close.
  const JUL3_2025_1259PM_EDT = new Date('2025-07-03T16:59:00Z'); // 12:59 EDT
  const JUL3_2025_1PM_EDT = new Date('2025-07-03T17:00:00Z'); // 13:00 EDT
  // A normal Friday: 2026-11-20, open until 16:00 ET.
  const NORMAL_FRI_359PM_ET = new Date('2026-11-20T20:59:00Z'); // 15:59 ET
  const NORMAL_FRI_4PM_ET = new Date('2026-11-20T21:00:00Z'); // 16:00 ET

  it('checkMarketOpen closes at 1:00 PM ET on an early-close day (EST)', () => {
    expect(checkMarketOpen('NASDAQ', EARLY_CLOSE_1259PM_ET)).toBe(true);
    expect(checkMarketOpen('NASDAQ', EARLY_CLOSE_1PM_ET)).toBe(false);
    expect(checkMarketOpen('NYSE', EARLY_CLOSE_1PM_ET)).toBe(false);
  });

  it('checkMarketOpen applies the 1:00 PM ET close in daylight time too (EDT)', () => {
    expect(checkMarketOpen('NASDAQ', JUL3_2025_1259PM_EDT)).toBe(true);
    expect(checkMarketOpen('NASDAQ', JUL3_2025_1PM_EDT)).toBe(false);
  });

  it('checkMarketOpen agrees with the shared isMarketOpen at the 1:00 PM ET boundary (B7)', () => {
    expect(checkMarketOpen('NASDAQ', EARLY_CLOSE_1259PM_ET)).toBe(isMarketOpen(EARLY_CLOSE_1259PM_ET));
    expect(checkMarketOpen('NASDAQ', EARLY_CLOSE_1PM_ET)).toBe(isMarketOpen(EARLY_CLOSE_1PM_ET));
    expect(checkMarketOpen('NASDAQ', JUL3_2025_1PM_EDT)).toBe(isMarketOpen(JUL3_2025_1PM_EDT));
  });

  it('keeps a normal Friday open until 4:00 PM ET', () => {
    expect(checkMarketOpen('NASDAQ', NORMAL_FRI_359PM_ET)).toBe(true);
    expect(checkMarketOpen('NASDAQ', NORMAL_FRI_4PM_ET)).toBe(false);
  });

  it('isAfterMarketClose splits the day at 1:00 PM ET on early-close days', () => {
    expect(isAfterMarketClose('NASDAQ', EARLY_CLOSE_1259PM_ET)).toBe(false);
    expect(isAfterMarketClose('NASDAQ', EARLY_CLOSE_1PM_ET)).toBe(true);
    expect(isAfterMarketClose('NASDAQ', JUL3_2025_1PM_EDT)).toBe(true);
    expect(isAfterMarketClose('NASDAQ', NORMAL_FRI_359PM_ET)).toBe(false);
    expect(isAfterMarketClose('NASDAQ', NORMAL_FRI_4PM_ET)).toBe(true);
  });
});
