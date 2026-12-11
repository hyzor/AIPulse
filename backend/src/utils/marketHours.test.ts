import {
  getHolidayName,
  getMarketStatus,
  getNextTradingDay,
  getPreviousTradingDayBounds,
  getTradingDayBounds,
  isMarketClosingSoon,
  isMarketOpen,
  isMarketOpeningSoon,
  isTradingDay,
} from '@aipulse/shared';
import { describe, it, expect } from 'vitest';


// Anchors (all in ET unless noted):
// - 2026-01-01 is a Thursday and a market holiday (New Year's Day)
// - 2026-01-03 is a Saturday, 2026-01-04 a Sunday
// - 2026-01-05 is a Monday; EST (UTC-5) applies, so 10:00 ET == 15:00 UTC
// - 2026-07-06 is a Monday; EDT (UTC-4) applies, so 10:00 ET == 14:00 UTC
const MON_10AM_ET = new Date('2026-01-05T15:00:00Z');
const MON_9AM_ET = new Date('2026-01-05T14:00:00Z');
const MON_929AM_ET = new Date('2026-01-05T14:29:00Z');
const MON_930AM_ET = new Date('2026-01-05T14:30:00Z');
const MON_4PM_ET = new Date('2026-01-05T21:00:00Z');
const MON_401PM_ET = new Date('2026-01-05T21:01:00Z');
const SAT_NOON_ET = new Date('2026-01-03T17:00:00Z');
const SUN_NOON_ET = new Date('2026-01-04T17:00:00Z');
const NEW_YEARS_DAY = new Date('2026-01-01T15:00:00Z');
const CHRISTMAS_DAY = new Date('2026-12-25T15:00:00Z');

describe('isMarketOpen', () => {
  it('is open on a weekday inside 9:30 AM - 4:00 PM ET', () => {
    expect(isMarketOpen(MON_10AM_ET)).toBe(true);
  });

  it('is closed before the 9:30 AM ET open', () => {
    expect(isMarketOpen(MON_9AM_ET)).toBe(false);
    expect(isMarketOpen(MON_929AM_ET)).toBe(false);
  });

  it('opens exactly at 9:30 AM ET', () => {
    expect(isMarketOpen(MON_930AM_ET)).toBe(true);
  });

  it('includes the 4:00 PM ET closing minute (final candle)', () => {
    expect(isMarketOpen(MON_4PM_ET)).toBe(true);
    expect(isMarketOpen(MON_401PM_ET)).toBe(false);
  });

  it('is closed on weekends', () => {
    expect(isMarketOpen(SAT_NOON_ET)).toBe(false);
    expect(isMarketOpen(SUN_NOON_ET)).toBe(false);
  });

  it('is closed on market holidays', () => {
    expect(isMarketOpen(NEW_YEARS_DAY)).toBe(false);
    expect(isMarketOpen(CHRISTMAS_DAY)).toBe(false);
  });
});

describe('isTradingDay', () => {
  it('is true on a weekday that is not a holiday', () => {
    expect(isTradingDay(MON_10AM_ET)).toBe(true);
  });

  it('is false on weekends and holidays', () => {
    expect(isTradingDay(SAT_NOON_ET)).toBe(false);
    expect(isTradingDay(NEW_YEARS_DAY)).toBe(false);
  });
});

describe('getHolidayName', () => {
  it('names known holidays', () => {
    expect(getHolidayName(NEW_YEARS_DAY)).toBe('New Year\'s Day');
    expect(getHolidayName(CHRISTMAS_DAY)).toBe('Christmas');
  });

  it('returns null on a regular trading day', () => {
    expect(getHolidayName(MON_10AM_ET)).toBeNull();
  });
});

describe('getMarketStatus', () => {
  it('reports open during trading hours', () => {
    const status = getMarketStatus(MON_10AM_ET);
    expect(status.isOpen).toBe(true);
    expect(status.isTradingDay).toBe(true);
    expect(status.isWeekend).toBe(false);
    expect(status.isHoliday).toBe(false);
    expect(status.message).toBe('Market open');
    expect(status.currentTimeET).toBe('10:00 ET');
  });

  it('reports the weekend', () => {
    const status = getMarketStatus(SAT_NOON_ET);
    expect(status.isOpen).toBe(false);
    expect(status.isWeekend).toBe(true);
    expect(status.message).toBe('Market closed - Weekend');
  });

  it('reports a holiday', () => {
    const status = getMarketStatus(NEW_YEARS_DAY);
    expect(status.isOpen).toBe(false);
    expect(status.isHoliday).toBe(true);
    expect(status.message).toBe('Market closed - Holiday');
  });

  it('distinguishes pre-market from post-market', () => {
    expect(getMarketStatus(MON_9AM_ET).message).toBe('Market closed - Opens at 9:30 AM ET');
    expect(getMarketStatus(MON_401PM_ET).message).toBe('Market closed - Closed at 4:00 PM ET');
  });
});

describe('getTradingDayBounds', () => {
  it('returns 9:30 AM - 4:00 PM ET as UTC timestamps in winter (EST)', () => {
    const { from, to } = getTradingDayBounds(MON_10AM_ET);
    expect(from.toISOString()).toBe('2026-01-05T14:30:00.000Z');
    expect(to.toISOString()).toBe('2026-01-05T21:00:00.000Z');
  });

  it('returns 9:30 AM - 4:00 PM ET as UTC timestamps in summer (EDT)', () => {
    const julyMonday = new Date('2026-07-06T14:00:00Z'); // 10:00 EDT
    const { from, to } = getTradingDayBounds(julyMonday);
    expect(from.toISOString()).toBe('2026-07-06T13:30:00.000Z');
    expect(to.toISOString()).toBe('2026-07-06T20:00:00.000Z');
  });
});

describe('getPreviousTradingDayBounds', () => {
  it('goes back over the weekend and the New Year holiday', () => {
    // Monday 2026-01-05: previous trading day is Friday 2026-01-02
    // (Sat/Sun are weekend, Thu 2026-01-01 is a holiday).
    const { from, to } = getPreviousTradingDayBounds(MON_10AM_ET);
    expect(from.toISOString()).toBe('2026-01-02T14:30:00.000Z');
    expect(to.toISOString()).toBe('2026-01-02T21:00:00.000Z');
  });
});

describe('getNextTradingDay', () => {
  it('is today while the market is open', () => {
    const next = getNextTradingDay(MON_10AM_ET);
    expect(next).toMatchObject({ date: '2026-01-05', dayOfWeek: 'Monday', daysUntil: 0, isToday: true });
  });

  it('is today before the open on a trading day', () => {
    const next = getNextTradingDay(MON_9AM_ET);
    expect(next).toMatchObject({ date: '2026-01-05', daysUntil: 0, isToday: true, reason: 'closed' });
  });

  it('skips the weekend after Friday close', () => {
    const fridayAfterClose = new Date('2026-01-02T22:00:00Z'); // 17:00 EST
    const next = getNextTradingDay(fridayAfterClose);
    expect(next).toMatchObject({ date: '2026-01-05', dayOfWeek: 'Monday', daysUntil: 3, reason: 'closed' });
  });

  it('skips the weekend from Saturday', () => {
    const next = getNextTradingDay(SAT_NOON_ET);
    expect(next).toMatchObject({ date: '2026-01-05', daysUntil: 2, reason: 'weekend' });
  });

  it('skips a holiday', () => {
    const next = getNextTradingDay(NEW_YEARS_DAY);
    expect(next).toMatchObject({ date: '2026-01-02', daysUntil: 1, reason: 'holiday', holidayName: 'New Year\'s Day' });
  });
});

describe('isMarketClosingSoon / isMarketOpeningSoon', () => {
  it('is closing soon within the last minute before 4:00 PM ET', () => {
    const oneMinuteBeforeClose = new Date('2026-01-05T20:59:00Z'); // 15:59 EST
    expect(isMarketClosingSoon(1, oneMinuteBeforeClose)).toBe(true);
    expect(isMarketClosingSoon(1, new Date('2026-01-05T20:58:00Z'))).toBe(false);
    expect(isMarketClosingSoon(5, new Date('2026-01-05T20:57:00Z'))).toBe(true);
  });

  it('is not closing soon when the market is closed', () => {
    expect(isMarketClosingSoon(1, SAT_NOON_ET)).toBe(false);
  });

  it('is opening soon within the last minute before 9:30 AM ET', () => {
    expect(isMarketOpeningSoon(1, MON_929AM_ET)).toBe(true);
    expect(isMarketOpeningSoon(1, new Date('2026-01-05T14:28:00Z'))).toBe(false);
  });

  it('is not opening soon when the market is already open or it is the weekend', () => {
    expect(isMarketOpeningSoon(1, MON_10AM_ET)).toBe(false);
    expect(isMarketOpeningSoon(1, SAT_NOON_ET)).toBe(false);
  });
});
