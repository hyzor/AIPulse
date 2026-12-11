import {
  MARKET_HOLIDAY_COVERAGE_END_YEAR,
  getEarlyCloseName,
  getHolidayName,
  getMarketCloseTime,
  getMarketStatus,
  getNextTradingDay,
  getPreviousTradingDayBounds,
  getTradingDayBounds,
  isEarlyCloseDay,
  isMarketClosingSoon,
  isMarketOpen,
  isMarketOpeningSoon,
  isTradingDay,
  roundQuoteToMarketClose,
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
const MON_359PM_ET = new Date('2026-01-05T20:59:00Z');
// 2026-07-06 is a Monday; EDT (UTC-4) applies, so 16:00 ET == 20:00 UTC
const JULY_MON_359PM_EDT = new Date('2026-07-06T19:59:00Z');
const JULY_MON_4PM_EDT = new Date('2026-07-06T20:00:00Z');
const JULY_MON_401PM_EDT = new Date('2026-07-06T20:01:00Z');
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

  it('is open in the last minute before the 4:00 PM ET close', () => {
    expect(isMarketOpen(MON_359PM_ET)).toBe(true);
  });

  it('is closed at exactly 4:00 PM ET (close is exclusive, B6)', () => {
    // The market is open on [9:30, 16:00): 16:00 is the close, not an
    // open minute. The final candle is collected by the 15:59 closing-soon
    // trigger, not by treating 16:00 as open.
    expect(isMarketOpen(MON_4PM_ET)).toBe(false);
    expect(isMarketOpen(MON_401PM_ET)).toBe(false);
  });

  it('applies the same exclusive close in daylight time (EDT)', () => {
    expect(isMarketOpen(JULY_MON_359PM_EDT)).toBe(true);
    expect(isMarketOpen(JULY_MON_4PM_EDT)).toBe(false);
    expect(isMarketOpen(JULY_MON_401PM_EDT)).toBe(false);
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

  it('agrees with isMarketOpen at the 4:00 PM ET boundary (B6)', () => {
    // The two helpers must never contradict each other at the close.
    expect(getMarketStatus(MON_359PM_ET).isOpen).toBe(isMarketOpen(MON_359PM_ET));
    expect(getMarketStatus(MON_359PM_ET).isOpen).toBe(true);
    expect(getMarketStatus(MON_4PM_ET).isOpen).toBe(isMarketOpen(MON_4PM_ET));
    expect(getMarketStatus(MON_4PM_ET).isOpen).toBe(false);
    expect(getMarketStatus(MON_4PM_ET).message).toBe('Market closed - Closed at 4:00 PM ET');
  });

  it('agrees with isMarketOpen at the boundary in daylight time (EDT, B6)', () => {
    expect(getMarketStatus(JULY_MON_359PM_EDT).isOpen).toBe(true);
    expect(getMarketStatus(JULY_MON_4PM_EDT).isOpen).toBe(isMarketOpen(JULY_MON_4PM_EDT));
    expect(getMarketStatus(JULY_MON_4PM_EDT).isOpen).toBe(false);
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

describe('roundQuoteToMarketClose', () => {
  // The smooth-1D query rounds a quote from before/during the close up to
  // the close of its trading day. The close is 16:00 ET: 21:00 UTC in EST,
  // 20:00 UTC in EDT (audit bug B6: it used to be hardcoded to 20:00 UTC,
  // wrong in EST, and read the server's local hours instead of UTC).
  it('rounds a pre-close quote up to 21:00 UTC in winter (EST)', () => {
    // 15:30 ET on Mon 2026-01-05 (EST, UTC-5) is 20:30 UTC — before the
    // 21:00 UTC close, so it rounds up. The old `hour < 20` check left
    // this quote unrounded.
    expect(roundQuoteToMarketClose(new Date('2026-01-05T20:30:00Z')).toISOString())
      .toBe('2026-01-05T21:00:00.000Z');
  });

  it('rounds a quote at exactly the close to the close in winter (EST)', () => {
    // 16:00 ET == 21:00 UTC in EST
    expect(roundQuoteToMarketClose(new Date('2026-01-05T21:00:00Z')).toISOString())
      .toBe('2026-01-05T21:00:00.000Z');
  });

  it('leaves a post-close quote unchanged in winter (EST)', () => {
    // 17:00 ET == 22:00 UTC in EST — after the close, keep its own time
    expect(roundQuoteToMarketClose(new Date('2026-01-05T22:00:00Z')).toISOString())
      .toBe('2026-01-05T22:00:00.000Z');
  });

  it('rounds a pre-close quote up to 20:00 UTC in summer (EDT)', () => {
    // 15:30 ET on Mon 2026-07-06 (EDT, UTC-4)
    expect(roundQuoteToMarketClose(new Date('2026-07-06T19:30:00Z')).toISOString())
      .toBe('2026-07-06T20:00:00.000Z');
  });

  it('rounds a quote at exactly the close to the close in summer (EDT)', () => {
    // 16:00 ET == 20:00 UTC in EDT
    expect(roundQuoteToMarketClose(new Date('2026-07-06T20:00:00Z')).toISOString())
      .toBe('2026-07-06T20:00:00.000Z');
  });

  it('leaves a post-close quote unchanged in summer (EDT)', () => {
    // 16:30 ET == 20:30 UTC in EDT — after the close, keep its own time
    expect(roundQuoteToMarketClose(new Date('2026-07-06T20:30:00Z')).toISOString())
      .toBe('2026-07-06T20:30:00.000Z');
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

// ---------------------------------------------------------------------------
// Audit bug B7: rule-based NYSE holiday generator + early closes (1:00 PM ET)
// ---------------------------------------------------------------------------

// Thanksgiving 2026 is Thu Nov 26, so the early close is Fri Nov 27 (EST).
const EARLY_CLOSE_2026_1259PM_ET = new Date('2026-11-27T17:59:00Z'); // 12:59 ET
const EARLY_CLOSE_2026_1PM_ET = new Date('2026-11-27T18:00:00Z'); // 13:00 ET
const EARLY_CLOSE_2026_10AM_ET = new Date('2026-11-27T15:00:00Z'); // 10:00 ET
// Jul 3 2025 is a Thursday in daylight time (EDT, UTC-4): early close.
const JUL3_2025_1259PM_EDT = new Date('2025-07-03T16:59:00Z'); // 12:59 EDT
const JUL3_2025_1PM_EDT = new Date('2025-07-03T17:00:00Z'); // 13:00 EDT
// A normal Friday: 2026-11-20, still open until 16:00 ET (EST).
const NORMAL_FRI_359PM_ET = new Date('2026-11-20T20:59:00Z'); // 15:59 ET
const NORMAL_FRI_4PM_ET = new Date('2026-11-20T21:00:00Z'); // 16:00 ET

describe('holiday generator reproduces the 2024–2027 table (B7)', () => {
  it('matches every entry of the old hand-maintained table, date and name', () => {
    // The full old table (40 entries). The generator was verified against
    // this same list entry by entry in a scratch script before the change;
    // this pins it in the suite so a rule regression fails loudly.
    const expected: Array<[string, string]> = [
      ['2024-01-01', 'New Year\'s Day'],
      ['2024-01-15', 'Martin Luther King Jr. Day'],
      ['2024-02-19', 'Presidents\' Day'],
      ['2024-03-29', 'Good Friday'],
      ['2024-05-27', 'Memorial Day'],
      ['2024-06-19', 'Juneteenth'],
      ['2024-07-04', 'Independence Day'],
      ['2024-09-02', 'Labor Day'],
      ['2024-11-28', 'Thanksgiving'],
      ['2024-12-25', 'Christmas'],
      ['2025-01-01', 'New Year\'s Day'],
      ['2025-01-20', 'Martin Luther King Jr. Day'],
      ['2025-02-17', 'Presidents\' Day'],
      ['2025-04-18', 'Good Friday'],
      ['2025-05-26', 'Memorial Day'],
      ['2025-06-19', 'Juneteenth'],
      ['2025-07-04', 'Independence Day'],
      ['2025-09-01', 'Labor Day'],
      ['2025-11-27', 'Thanksgiving'],
      ['2025-12-25', 'Christmas'],
      ['2026-01-01', 'New Year\'s Day'],
      ['2026-01-19', 'Martin Luther King Jr. Day'],
      ['2026-02-16', 'Presidents\' Day'],
      ['2026-04-03', 'Good Friday'],
      ['2026-05-25', 'Memorial Day'],
      ['2026-06-19', 'Juneteenth'],
      ['2026-07-03', 'Independence Day (observed)'],
      ['2026-09-07', 'Labor Day'],
      ['2026-11-26', 'Thanksgiving'],
      ['2026-12-25', 'Christmas'],
      ['2027-01-01', 'New Year\'s Day'],
      ['2027-01-18', 'Martin Luther King Jr. Day'],
      ['2027-02-15', 'Presidents\' Day'],
      ['2027-03-26', 'Good Friday'],
      ['2027-05-31', 'Memorial Day'],
      ['2027-06-18', 'Juneteenth (observed)'],
      ['2027-07-05', 'Independence Day (observed)'],
      ['2027-09-06', 'Labor Day'],
      ['2027-11-25', 'Thanksgiving'],
      ['2027-12-24', 'Christmas (observed)'],
    ];
    // 15:00 UTC is 10:00 ET in EST and 11:00 ET in EDT — the ET date is
    // the same either way, so this reads the holiday for the given date.
    for (const [dateStr, name] of expected) {
      const [year, month, day] = dateStr.split('-').map(Number);
      expect(getHolidayName(new Date(Date.UTC(year, month - 1, day, 15)))).toBe(name);
    }
  });

  it('pins the trickiest entries: observed holidays and Good Friday each year', () => {
    const at = (dateStr: string): string | null => {
      const [year, month, day] = dateStr.split('-').map(Number);
      return getHolidayName(new Date(Date.UTC(year, month - 1, day, 15)));
    };
    // Observed holidays (fixed date fell on a weekend).
    expect(at('2026-07-03')).toBe('Independence Day (observed)');
    expect(at('2027-06-18')).toBe('Juneteenth (observed)');
    expect(at('2027-07-05')).toBe('Independence Day (observed)');
    expect(at('2027-12-24')).toBe('Christmas (observed)');
    // Good Friday each year (Easter − 2 days).
    expect(at('2024-03-29')).toBe('Good Friday');
    expect(at('2025-04-18')).toBe('Good Friday');
    expect(at('2026-04-03')).toBe('Good Friday');
    expect(at('2027-03-26')).toBe('Good Friday');
  });

  it('does not observe New Year\'s Day 2028 on Fri 31 Dec 2027 (NYSE Rule 7.2)', () => {
    // 1 Jan 2028 is a Saturday. NYSE Rule 7.2 withholds the Friday observance
    // when that Friday ends a yearly accounting period — 31 Dec always
    // does — so the holiday is not observed at all and Fri 31 Dec 2027 is a
    // full trading day. (NYSE 2026–2028 calendar: "no New Year's Day holiday
    // is observed" for 2028; same precedent in 2022.)
    expect(getHolidayName(new Date(Date.UTC(2027, 11, 31, 15)))).toBeNull();
    expect(getHolidayName(new Date(Date.UTC(2028, 0, 1, 15)))).toBeNull();
    expect(isTradingDay(new Date(Date.UTC(2027, 11, 31, 15)))).toBe(true);
  });
});

describe('holiday coverage horizon (B7 expiry guard)', () => {
  it('extends at least 2 years beyond today', () => {
    const currentYear = new Date().getFullYear();
    expect(MARKET_HOLIDAY_COVERAGE_END_YEAR).toBeGreaterThanOrEqual(currentYear + 2);
  });

  it('resolves holidays far in the future through the generator', () => {
    const futureYear = new Date().getFullYear() + 5;
    expect(getHolidayName(new Date(Date.UTC(futureYear, 0, 1, 15)))).toBe('New Year\'s Day');
    expect(getHolidayName(new Date(Date.UTC(futureYear, 11, 25, 15)))).toBe('Christmas');
    // Thanksgiving 5 years out is a real generated holiday, not a gap:
    // find the 4th Thursday of November that year and check it resolves.
    const probe = new Date(Date.UTC(futureYear, 10, 1, 15));
    let thursdays = 0;
    while (thursdays < 4) {
      if (probe.getUTCDay() === 4) { thursdays++; }
      if (thursdays < 4) { probe.setUTCDate(probe.getUTCDate() + 1); }
    }
    expect(getHolidayName(probe)).toBe('Thanksgiving');
  });
});

describe('early closes (B7)', () => {
  it('names the three standard NYSE early closes', () => {
    expect(getEarlyCloseName(EARLY_CLOSE_2026_10AM_ET)).toBe('Day after Thanksgiving');
    expect(getEarlyCloseName(JUL3_2025_1259PM_EDT)).toBe('Day before Independence Day');
    expect(getEarlyCloseName(new Date('2026-12-24T15:00:00Z'))).toBe('Christmas Eve');
    expect(getEarlyCloseName(MON_10AM_ET)).toBeNull();
  });

  it('is an early-close day but still a trading day', () => {
    expect(isEarlyCloseDay(EARLY_CLOSE_2026_10AM_ET)).toBe(true);
    expect(isTradingDay(EARLY_CLOSE_2026_10AM_ET)).toBe(true);
    expect(isEarlyCloseDay(MON_10AM_ET)).toBe(false);
  });

  it('closes at 1:00 PM ET on early-close days, 4:00 PM ET otherwise', () => {
    expect(getMarketCloseTime(EARLY_CLOSE_2026_10AM_ET)).toEqual({ hour: 13, minute: 0 });
    expect(getMarketCloseTime(JUL3_2025_1259PM_EDT)).toEqual({ hour: 13, minute: 0 });
    expect(getMarketCloseTime(MON_10AM_ET)).toEqual({ hour: 16, minute: 0 });
  });

  it('is open at 12:59 and closed at 13:00 on an early-close day (EST)', () => {
    expect(isMarketOpen(EARLY_CLOSE_2026_1259PM_ET)).toBe(true);
    expect(isMarketOpen(EARLY_CLOSE_2026_1PM_ET)).toBe(false);
  });

  it('applies the 1:00 PM ET close in daylight time too (EDT)', () => {
    expect(isMarketOpen(JUL3_2025_1259PM_EDT)).toBe(true);
    expect(isMarketOpen(JUL3_2025_1PM_EDT)).toBe(false);
  });

  it('keeps a normal Friday open until 4:00 PM ET', () => {
    expect(isMarketOpen(NORMAL_FRI_359PM_ET)).toBe(true);
    expect(isMarketOpen(NORMAL_FRI_4PM_ET)).toBe(false);
  });

  it('ends trading-day bounds at 1:00 PM ET on an early-close day', () => {
    const { from, to } = getTradingDayBounds(EARLY_CLOSE_2026_10AM_ET);
    expect(from.toISOString()).toBe('2026-11-27T14:30:00.000Z');
    expect(to.toISOString()).toBe('2026-11-27T18:00:00.000Z');
    const july = getTradingDayBounds(JUL3_2025_1259PM_EDT);
    expect(july.from.toISOString()).toBe('2025-07-03T13:30:00.000Z');
    expect(july.to.toISOString()).toBe('2025-07-03T17:00:00.000Z');
  });

  it('fires isMarketClosingSoon at 12:59 on an early-close day', () => {
    expect(isMarketClosingSoon(1, EARLY_CLOSE_2026_1259PM_ET)).toBe(true);
    expect(isMarketClosingSoon(1, new Date('2026-11-27T17:58:00Z'))).toBe(false);
    expect(isMarketClosingSoon(5, new Date('2026-11-27T17:57:00Z'))).toBe(true);
    // And it does NOT fire at 15:59 on the early-close day — the market
    // already closed at 13:00.
    expect(isMarketClosingSoon(1, new Date('2026-11-27T20:59:00Z'))).toBe(false);
  });

  it('rounds a quote to the 1:00 PM ET close on an early-close day', () => {
    // 12:30 ET on Fri 2026-11-27 (EST) is 17:30 UTC — before the 18:00 UTC close.
    expect(roundQuoteToMarketClose(new Date('2026-11-27T17:30:00Z')).toISOString())
      .toBe('2026-11-27T18:00:00.000Z');
    // 13:30 ET is after the close — leave it unchanged.
    expect(roundQuoteToMarketClose(new Date('2026-11-27T18:30:00Z')).toISOString())
      .toBe('2026-11-27T18:30:00.000Z');
  });

  it('reports the 1:00 PM ET close in the market status on early-close days', () => {
    const open = getMarketStatus(EARLY_CLOSE_2026_10AM_ET);
    expect(open.isOpen).toBe(true);
    expect(open.isEarlyClose).toBe(true);
    expect(open.earlyCloseName).toBe('Day after Thanksgiving');
    expect(open.message).toBe('Market open - Early close at 1:00 PM ET');
    const closed = getMarketStatus(new Date('2026-11-27T18:01:00Z')); // 13:01 ET
    expect(closed.isOpen).toBe(false);
    expect(closed.isEarlyClose).toBe(true);
    expect(closed.message).toBe('Market closed - Closed at 1:00 PM ET');
  });

  it('does not treat a holiday as an early close', () => {
    // Jul 3 2026 is the observed Independence Day holiday, not an early close.
    const jul3 = new Date('2026-07-03T15:00:00Z');
    expect(isEarlyCloseDay(jul3)).toBe(false);
    expect(getEarlyCloseName(jul3)).toBeNull();
    expect(isMarketOpen(jul3)).toBe(false);
    // Dec 24 2027 is the observed Christmas holiday, not an early close.
    const dec24 = new Date('2027-12-24T15:00:00Z');
    expect(isEarlyCloseDay(dec24)).toBe(false);
    expect(isMarketOpen(dec24)).toBe(false);
  });
});
