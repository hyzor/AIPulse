/**
 * Market hours utility — shared by the backend and the frontend.
 *
 * Determines when US stock markets (NASDAQ/NYSE) are open. The backend uses
 * this to skip unnecessary API calls when markets are closed (preserving
 * Finnhub API quota); the frontend composes the exported ET helpers with its
 * own holiday status, which it fetches from the backend rather than from
 * the holiday table here (see frontend/src/utils/marketHolidayCache.ts).
 *
 * Boundary semantics (audit bug B6, unified): the market is open on the
 * half-open interval [9:30, 16:00) ET — 9:30 AM is open, 4:00 PM is closed.
 * 16:00 ET is the close, so trading has stopped by then. Every helper that
 * answers "is the market open" uses this convention: `isMarketOpen`,
 * `getMarketStatus` (which delegates to `isMarketOpen`), and the frontend's
 * `checkMarketOpen` (built on the ET helpers exported here).
 * The final candle at the close is still collected: the backend's
 * background collector triggers an explicit final collection at 15:59 ET
 * via `isMarketClosingSoon(1)`, so nothing depends on the 16:00 minute
 * itself being "open".
 */

import type { NextTradingDayInfo } from './types';

export type { NextTradingDayInfo } from './types';

// US Market holidays 2024-2026 (NYSE/NASDAQ observed holidays)
// Source: https://www.nyse.com/markets/hours-calendars
const MARKET_HOLIDAYS = new Map<string, string>([
  // 2024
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
  // 2025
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
  // 2026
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
  // 2027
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
]);

// Market hours in Eastern Time (ET)
// Regular hours: 9:30 AM - 4:00 PM ET
export const MARKET_OPEN_HOUR = 9;
export const MARKET_OPEN_MINUTE = 30;
export const MARKET_CLOSE_HOUR = 16;
export const MARKET_CLOSE_MINUTE = 0;

/** Market open/close as decimal hours (9.5 = 9:30 AM, 16 = 4:00 PM ET). */
export const MARKET_OPEN_DECIMAL = MARKET_OPEN_HOUR + MARKET_OPEN_MINUTE / 60;
export const MARKET_CLOSE_DECIMAL = MARKET_CLOSE_HOUR + MARKET_CLOSE_MINUTE / 60;

/**
 * Format a date as YYYY-MM-DD string in Eastern Time
 */
export function formatDateInET(date: Date): string {
  const etFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const parts = etFormatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  return `${year}-${month}-${day}`;
}

/**
 * Get the day of week (0-6) in Eastern Time
 * 0 = Sunday, 1 = Monday, ..., 6 = Saturday
 */
export function getDayOfWeekInET(date: Date): number {
  const etFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
  });

  const dayName = etFormatter.format(date);
  const dayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return dayMap[dayName] ?? 0;
}

/**
 * Get current time components in Eastern Time.
 * Uses hourCycle 'h23' (hours 0-23) rather than hour12: false, which can
 * produce hour "24" at midnight in some browsers.
 */
export function getTimeInET(date: Date): { hour: number; minute: number; timeDecimal: number } {
  const etFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });

  const parts = etFormatter.formatToParts(date);
  const hour = parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10);
  const minute = parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);

  return {
    hour,
    minute,
    timeDecimal: hour + minute / 60,
  };
}

/**
 * Convert a target Eastern Time date/time to a UTC Date.
 * Handles DST by searching for the UTC instant whose ET representation
 * matches the requested date and time.
 */
export function getTimestampForET(year: number, month: number, day: number, hour: number, minute: number): Date {
  // Create a date object and format it to see what time it is in UTC
  const testDate = new Date(Date.UTC(year, month - 1, day, hour, minute));

  // Get the ET representation of this UTC time to calculate offset
  const etTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });

  // Try different UTC hours to find when ET matches our target
  // Binary search for the correct UTC time that corresponds to our ET target
  let utcGuess = testDate.getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  for (let attempts = 0; attempts < 10; attempts++) {
    const guessDate = new Date(utcGuess);
    const etParts = etTimeFormatter.formatToParts(guessDate);
    const etHour = parseInt(etParts.find((p) => p.type === 'hour')?.value ?? '0', 10);
    const etMinute = parseInt(etParts.find((p) => p.type === 'minute')?.value ?? '0', 10);

    const targetMinutes = hour * 60 + minute;
    const etMinutes = etHour * 60 + etMinute;

    if (etMinutes === targetMinutes) {
      // Check if the day matches too
      const etDayFormatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      const dayParts = etDayFormatter.formatToParts(guessDate);
      const etYear = dayParts.find((p) => p.type === 'year')?.value;
      const etMonth = dayParts.find((p) => p.type === 'month')?.value;
      const etDay = dayParts.find((p) => p.type === 'day')?.value;

      if (etYear === String(year) && etMonth === String(month).padStart(2, '0') && etDay === String(day).padStart(2, '0')) {
        return guessDate;
      }
    }

    // Adjust guess
    const diffMinutes = targetMinutes - etMinutes;
    utcGuess += diffMinutes * 60 * 1000;

    // Handle day boundaries
    if (diffMinutes > 720) {
      utcGuess -= dayMs;
    } else if (diffMinutes < -720) {
      utcGuess += dayMs;
    }
  }

  // Fallback: return the test date if we couldn't converge
  return testDate;
}

/**
 * Check if market is about to close (within next X minutes)
 * Used to trigger final data collection before market close
 */
export function isMarketClosingSoon(minutesBeforeClose: number = 1, now: Date = new Date()): boolean {
  // If market is already closed, return false
  if (!isMarketOpen(now)) {
    return false;
  }

  // Check if we're within X minutes of market close
  // Integer minute arithmetic: decimal hours introduce floating-point error
  // at the boundary (1 minute before close computed as 1.0000000000000497),
  // which made the check miss the final minute.
  const { hour, minute } = getTimeInET(now);
  const minutesUntilClose = MARKET_CLOSE_HOUR * 60 + MARKET_CLOSE_MINUTE - (hour * 60 + minute);

  return minutesUntilClose > 0 && minutesUntilClose <= minutesBeforeClose;
}

/**
 * Check if market is about to open (within next X minutes)
 * Used to trigger immediate collection at market open
 */
export function isMarketOpeningSoon(minutesBeforeOpen: number = 1, now: Date = new Date()): boolean {
  // If market is already open, return false
  if (isMarketOpen(now)) {
    return false;
  }

  // If not a trading day, return false
  if (!isTradingDay(now)) {
    return false;
  }

  // Check if we're within X minutes of market open
  // Integer minute arithmetic: see isMarketClosingSoon for why.
  const { hour, minute } = getTimeInET(now);
  const minutesUntilOpen = MARKET_OPEN_HOUR * 60 + MARKET_OPEN_MINUTE - (hour * 60 + minute);

  return minutesUntilOpen > 0 && minutesUntilOpen <= minutesBeforeOpen;
}

/**
 * Check if the US stock market is currently open
 *
 * Market is considered OPEN when:
 * - It's a weekday (Monday-Friday)
 * - It's not a market holiday
 * - Time is between 9:30 AM - 4:00 PM ET
 *
 * @param now Optional date to check (defaults to current time)
 * @returns true if market is open, false otherwise
 */
/**
 * Get the name of a market holiday for a given date
 */
export function getHolidayName(date: Date = new Date()): string | null {
  const dateStr = formatDateInET(date);
  return MARKET_HOLIDAYS.get(dateStr) ?? null;
}

export function isMarketOpen(now: Date = new Date()): boolean {
  // Check if it's a weekday
  const dayOfWeek = getDayOfWeekInET(now);
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    return false; // Weekend
  }

  // Check if it's a holiday
  const dateStr = formatDateInET(now);
  if (MARKET_HOLIDAYS.has(dateStr)) {
    return false; // Holiday
  }

  // Check market hours (9:30 AM - 4:00 PM ET, half-open: 16:00 is closed).
  // The close is exclusive: at exactly 4:00 PM ET trading has stopped.
  // See the module header (audit bug B6) for why this is unified.
  const { timeDecimal } = getTimeInET(now);

  return timeDecimal >= MARKET_OPEN_DECIMAL && timeDecimal < MARKET_CLOSE_DECIMAL;
}

/**
 * Check if today is a trading day (weekday that's not a holiday)
 *
 * @param now Optional date to check (defaults to current time)
 * @returns true if today is a trading day, false otherwise
 */
export function isTradingDay(now: Date = new Date()): boolean {
  // Check if it's a weekday
  const dayOfWeek = getDayOfWeekInET(now);
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    return false; // Weekend
  }

  // Check if it's a holiday
  const dateStr = formatDateInET(now);
  if (MARKET_HOLIDAYS.has(dateStr)) {
    return false; // Holiday
  }

  return true;
}

/**
 * Get detailed market status information
 */
export interface MarketStatus {
  isOpen: boolean;
  isTradingDay: boolean;
  isHoliday: boolean;
  isWeekend: boolean;
  currentTimeET: string;
  nextOpenTime?: Date;
  message: string;
}

/**
 * Get the start and end of a trading day in Eastern Time
 * Returns UTC timestamps for the trading day bounds (9:30 AM - 4:00 PM ET)
 *
 * This properly handles DST transitions by using Intl.DateTimeFormat to
 * convert between ET local time and UTC.
 *
 * @param date The date to get trading hours for (defaults to current date)
 * @returns Object with from (market open) and to (market close) in UTC
 */
export function getTradingDayBounds(date: Date = new Date()): { from: Date; to: Date } {
  // Get the date components in Eastern Time
  const etDateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

  const parts = etDateFormatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  return {
    from: getTimestampForET(Number(year), Number(month), Number(day), MARKET_OPEN_HOUR, MARKET_OPEN_MINUTE),
    to: getTimestampForET(Number(year), Number(month), Number(day), MARKET_CLOSE_HOUR, MARKET_CLOSE_MINUTE),
  };
}

/**
 * Round a quote timestamp up to that trading day's market close (16:00 ET),
 * or return it unchanged when it is already after the close.
 *
 * The close is computed from the quote's ET date via getTradingDayBounds,
 * so it is DST-aware: 21:00 UTC in EST, 20:00 UTC in EDT. Used by the
 * backend's smooth-1D query to display a pre-close quote at the close
 * (audit bug B6: this used to be hardcoded to 20:00 UTC, wrong in EST).
 */
export function roundQuoteToMarketClose(quoteTimestamp: Date): Date {
  const { to: marketClose } = getTradingDayBounds(quoteTimestamp);
  return quoteTimestamp.getTime() <= marketClose.getTime() ? marketClose : quoteTimestamp;
}

/**
 * Get the previous trading day bounds (for when market is closed)
 * Returns UTC timestamps for the previous trading day's market hours
 *
 * @param date The reference date (defaults to current date)
 * @returns Object with from (market open) and to (market close) in UTC
 */
export function getPreviousTradingDayBounds(date: Date = new Date()): { from: Date; to: Date } {
  // Start from yesterday and find the most recent trading day
  let checkDate = new Date(date);

  for (let i = 1; i < 10; i++) {
    checkDate = new Date(date.getTime() - i * 24 * 60 * 60 * 1000);
    if (isTradingDay(checkDate)) {
      return getTradingDayBounds(checkDate);
    }
  }

  // Fallback to 1 day ago
  return getTradingDayBounds(new Date(date.getTime() - 24 * 60 * 60 * 1000));
}

/**
 * Get detailed market status
 */
export function getMarketStatus(now: Date = new Date()): MarketStatus {
  const dayOfWeek = getDayOfWeekInET(now);
  const dateStr = formatDateInET(now);
  const { hour, minute } = getTimeInET(now);

  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const isHoliday = MARKET_HOLIDAYS.has(dateStr);
  const tradingDay = !isWeekend && !isHoliday;

  // Single source of truth for "open": delegate to isMarketOpen so the
  // status can never disagree with it at the 16:00 boundary (audit bug B6).
  // The half-open [9:30, 16:00) convention lives there.
  const open = isMarketOpen(now);
  const timeDecimal = hour + minute / 60;
  const openDecimal = MARKET_OPEN_DECIMAL;

  const currentTimeET = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ET`;

  let message: string;
  if (isWeekend) {
    message = 'Market closed - Weekend';
  } else if (isHoliday) {
    message = 'Market closed - Holiday';
  } else if (!open) {
    if (timeDecimal < openDecimal) {
      message = 'Market closed - Opens at 9:30 AM ET';
    } else {
      message = 'Market closed - Closed at 4:00 PM ET';
    }
  } else {
    message = 'Market open';
  }

  return {
    isOpen: open,
    isTradingDay: tradingDay,
    isHoliday,
    isWeekend,
    currentTimeET,
    message,
  };
}

/**
 * Get information about the next trading day
 * This is useful for showing users when the market will reopen
 *
 * @param now Optional date to check (defaults to current time)
 * @returns NextTradingDayInfo with details about when markets will next be open
 */
export function getNextTradingDay(now: Date = new Date()): NextTradingDayInfo {
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  // Check current market status
  const currentStatus = getMarketStatus(now);
  const { timeDecimal } = getTimeInET(now);
  const openDecimal = MARKET_OPEN_HOUR + MARKET_OPEN_MINUTE / 60;

  // If market is currently open, next trading day is today
  if (currentStatus.isOpen) {
    const dateStr = formatDateInET(now);
    const dayOfWeek = getDayOfWeekInET(now);
    return {
      date: dateStr,
      dayOfWeek: dayNames[dayOfWeek],
      daysUntil: 0,
      isToday: true,
      marketOpenTime: `${String(MARKET_OPEN_HOUR).padStart(2, '0')}:${String(MARKET_OPEN_MINUTE).padStart(2, '0')} ET`,
      reason: null,
    };
  }

  // If market hasn't opened yet today (and today is a trading day), next open is today
  if (currentStatus.isTradingDay && timeDecimal < openDecimal) {
    const dateStr = formatDateInET(now);
    const dayOfWeek = getDayOfWeekInET(now);
    return {
      date: dateStr,
      dayOfWeek: dayNames[dayOfWeek],
      daysUntil: 0,
      isToday: true,
      marketOpenTime: `${String(MARKET_OPEN_HOUR).padStart(2, '0')}:${String(MARKET_OPEN_MINUTE).padStart(2, '0')} ET`,
      reason: 'closed',
    };
  }

  // Find the next trading day by checking future dates
  let daysToCheck = 1;
  const maxDaysToCheck = 10; // Safety limit

  while (daysToCheck <= maxDaysToCheck) {
    const checkDate = new Date(now.getTime() + daysToCheck * 24 * 60 * 60 * 1000);
    const checkDayOfWeek = getDayOfWeekInET(checkDate);
    const checkDateStr = formatDateInET(checkDate);

    // Skip weekends (0 = Sunday, 6 = Saturday)
    if (checkDayOfWeek === 0 || checkDayOfWeek === 6) {
      daysToCheck++;
      continue;
    }

    // Skip holidays
    if (MARKET_HOLIDAYS.has(checkDateStr)) {
      daysToCheck++;
      continue;
    }

    // Found the next trading day
    const reason: 'weekend' | 'holiday' | 'closed' = currentStatus.isWeekend
      ? 'weekend'
      : currentStatus.isHoliday
        ? 'holiday'
        : 'closed';

    return {
      date: checkDateStr,
      dayOfWeek: dayNames[checkDayOfWeek],
      daysUntil: daysToCheck,
      isToday: false,
      marketOpenTime: `${String(MARKET_OPEN_HOUR).padStart(2, '0')}:${String(MARKET_OPEN_MINUTE).padStart(2, '0')} ET`,
      reason,
      holidayName: reason === 'holiday' ? MARKET_HOLIDAYS.get(formatDateInET(now)) ?? undefined : undefined,
    };
  }

  // Fallback - should never happen with valid holiday data
  const fallbackDate = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const fallbackDayOfWeek = getDayOfWeekInET(fallbackDate);
  return {
    date: formatDateInET(fallbackDate),
    dayOfWeek: dayNames[fallbackDayOfWeek],
    daysUntil: 1,
    isToday: false,
    marketOpenTime: `${String(MARKET_OPEN_HOUR).padStart(2, '0')}:${String(MARKET_OPEN_MINUTE).padStart(2, '0')} ET`,
    reason: 'closed',
  };
}
