import { MARKET_OPEN_DECIMAL, formatDateInET, getDayOfWeekInET, getMarketCloseTime, getTimeInET } from '@aipulse/shared';

import { isMarketHoliday } from './marketHolidayCache';

import type { CandleData } from '../types';

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatNumber(value: number): string {
  if (value >= 1e12) {
    return `${(value / 1e12).toFixed(2)}T`;
  }
  if (value >= 1e9) {
    return `${(value / 1e9).toFixed(2)}B`;
  }
  if (value >= 1e6) {
    return `${(value / 1e6).toFixed(2)}M`;
  }
  if (value >= 1e3) {
    return `${(value / 1e3).toFixed(2)}K`;
  }
  return value.toFixed(2);
}

export function formatChange(value: number): string {
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function getChangeColor(value: number): string {
  return value >= 0 ? 'text-neon-green' : 'text-neon-red';
}

export function getChangeBgColor(value: number): string {
  return value >= 0 ? 'bg-neon-green/10' : 'bg-neon-red/10';
}

export interface PeriodChange {
  change: number;
  changePercent: number;
  referencePrice: number;
}

/**
 * Change over the displayed candle window (7D/30D views), measured from the
 * first candle's open to `currentPrice` — the convention the heatmap, top
 * performers, and category panels already use. Returns null with fewer than
 * two candles or a non-positive opening price so callers fall back to the
 * quote's previous-close change.
 */
export function calculatePeriodChange(
  candles: CandleData[] | undefined,
  currentPrice: number,
): PeriodChange | null {
  if (!candles || candles.length < 2) { return null; }
  const first = candles[0];
  if (!first || !(first.o > 0)) { return null; }
  const change = currentPrice - first.o;
  return {
    change,
    changePercent: (change / first.o) * 100,
    referencePrice: first.o,
  };
}

export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Format a timestamp as relative time (e.g., "2 min ago", "just now", "1 hour ago")
 * @param timestamp - Unix timestamp in milliseconds
 * @returns Human-readable relative time string
 */
export function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diffMs = now - timestamp;
  const diffSeconds = Math.floor(diffMs / 1000);
  const diffMinutes = Math.floor(diffSeconds / 60);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSeconds < 10) {
    return 'just now';
  }
  if (diffSeconds < 60) {
    return `${diffSeconds}s ago`;
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  if (diffDays === 1) {
    return 'yesterday';
  }
  return `${diffDays}d ago`;
}

/**
 * Get a color class based on data freshness
 * @param timestamp - Unix timestamp in milliseconds
 * @returns Tailwind CSS color class
 */
export function getFreshnessColor(timestamp: number): string {
  const now = Date.now();
  const diffMs = now - timestamp;
  const diffMinutes = Math.floor(diffMs / (1000 * 60));

  if (diffMinutes < 1) {
    return 'text-neon-green'; // Fresh: < 1 minute
  }
  if (diffMinutes < 5) {
    return 'text-green-400'; // Recent: 1-5 minutes
  }
  if (diffMinutes < 15) {
    return 'text-yellow-400'; // Stale: 5-15 minutes
  }
  return 'text-orange-400'; // Very stale: > 15 minutes
}


// Exchange market hours in Eastern Time (ET) - 9:30 AM to the day's close
// (4:00 PM ET, or 1:00 PM ET on early-close days — see getMarketCloseTime
// in @aipulse/shared). The open comes from @aipulse/shared (the single
// source of truth for market hours); both US exchanges share the same hours
// and timezone. ET is UTC-5 (EST) or UTC-4 (EDT), but we check in ET
// timezone directly
const EXCHANGE_HOURS: Record<string, { open: number; timezone: string }> = {
  NASDAQ: { open: MARKET_OPEN_DECIMAL, timezone: 'America/New_York' }, // 9:30 AM ET
  NYSE: { open: MARKET_OPEN_DECIMAL, timezone: 'America/New_York' }, // 9:30 AM ET
};

/**
 * Get an appropriate label for the daily change based on user's local timezone
 *
 * Labels are shown from the user's perspective (their local timezone),
 * not the exchange's timezone.
 *
 * @param symbol - The stock symbol
 * @param timestamp - Unix timestamp of the quote (in milliseconds or seconds)
 * @returns A human-readable label like "today", "yesterday", "Fri", etc.
 */
export function getChangeLabel(symbol: string, timestamp: number): string {
  const now = new Date();

  // Normalize timestamp to milliseconds
  const quoteTime = new Date(timestamp > 1e10 ? timestamp : timestamp * 1000);

  // Determine exchange (default to US)
  const exchange = getExchangeForSymbol(symbol);

  // Compare dates in USER's LOCAL timezone (not exchange timezone)
  // This ensures labels make sense from the user's perspective
  const quoteDayLocal = new Date(quoteTime.getFullYear(), quoteTime.getMonth(), quoteTime.getDate());
  const todayDayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // Check if market is currently open (uses exchange timezone for accuracy)
  const isMarketOpen = checkMarketOpen(exchange, now);

  // Calculate day difference in user's local timezone
  const dayDiffMs = todayDayLocal.getTime() - quoteDayLocal.getTime();
  const dayDiff = Math.floor(dayDiffMs / (24 * 60 * 60 * 1000));

  // Same day → "today" (from user's perspective)
  if (dayDiff === 0) {
    return isMarketOpen ? 'today' : 'today (closed)';
  }

  // Yesterday → "yesterday"
  if (dayDiff === 1) {
    return 'yesterday';
  }

  // Recent days → day name (from user's perspective)
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (dayDiff <= 7) {
    return dayNames[quoteDayLocal.getDay()];
  }

  // Older data → show date in user's locale
  return quoteDayLocal.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Get the exchange for a given symbol (NASDAQ or NYSE)
 */
export function getExchangeForSymbol(symbol: string): string {
  const exchangeMap: Record<string, string> = {
    // NYSE
    TSM: 'NYSE',
    PLTR: 'NYSE',
    TSLA: 'NYSE',
  };

  // Default to NASDAQ for all other symbols
  return exchangeMap[symbol] || 'NASDAQ';
}

/**
 * Check if a market is currently open
 * Uses the shared ET helpers to check market hours in local exchange time.
 *
 * Note the close boundary: the market is open on the half-open interval
 * [9:30, close) ET — the close is 4:00 PM ET, or 1:00 PM ET on an
 * early-close day, so 1:00 PM ET is closed then. This is the same
 * convention as the shared `isMarketOpen` (audit bugs B6/B7, unified);
 * `isAfterMarketClose` below agrees, treating the day's close as after
 * the close. Holiday status comes from the backend via the holiday cache,
 * not from the shared holiday table.
 */
export function checkMarketOpen(exchange: string, now: Date = new Date()): boolean {
  const hours = EXCHANGE_HOURS[exchange];
  if (!hours) { return false; }

  const { timeDecimal } = getTimeInET(now);
  const dayOfWeek = getDayOfWeekInET(now);
  const close = getMarketCloseTime(now);

  // Check if it's a weekday (Mon-Fri) and not a holiday, and within market hours
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const isHoliday = isMarketHoliday();
  const isWithinHours = timeDecimal >= hours.open && timeDecimal < close.hour + close.minute / 60;

  return isWeekday && !isHoliday && isWithinHours;
}

/**
 * Check if a timestamp represents "today" relative to the exchange timezone.
 * A stock's "today" is defined by the exchange's calendar day (ET for US markets),
 * not the user's local timezone. This ensures a user in UTC+3 at 00:25 Tuesday
 * still sees Monday's data as "today" while the US is still on Monday evening.
 *
 * @param _exchange - The exchange symbol (both US exchanges are ET, so
 *   the value does not affect the result; kept for API compatibility)
 * @param timestamp - Unix timestamp (in milliseconds or seconds)
 * @returns true if the timestamp is from today in the exchange's timezone
 */
export function isSameTradingDay(_exchange: string, timestamp: number): boolean {
  const now = new Date();
  const time = new Date(timestamp > 1e10 ? timestamp : timestamp * 1000);

  // Compare dates in the exchange's timezone (both exchanges are ET, so
  // the shared ET date formatter is used)
  return formatDateInET(now) === formatDateInET(time);
}

/**
 * Check if current time is before market opens today (pre-market hours)
 * Used to distinguish between pre-market (before 9:30 AM ET) and post-market (after the day's close)
 *
 * @param exchange - The exchange symbol
 * @param now - Current date (defaults to now)
 * @returns true if we're before market open today
 */
export function isBeforeMarketOpen(exchange: string, now: Date = new Date()): boolean {
  const hours = EXCHANGE_HOURS[exchange];
  if (!hours) { return false; }

  const { timeDecimal } = getTimeInET(now);
  const dayOfWeek = getDayOfWeekInET(now);
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;

  // Before market open: before 9:30 AM ET on a weekday
  return isWeekday && timeDecimal < hours.open;
}

/**
 * Check if current time is after market close today (post-market hours)
 * Used to determine if today's trading session has ended
 *
 * @param exchange - The exchange symbol
 * @param now - Current date (defaults to now)
 * @returns true if we're after market close today
 */
export function isAfterMarketClose(exchange: string, now: Date = new Date()): boolean {
  const hours = EXCHANGE_HOURS[exchange];
  if (!hours) { return false; }

  const { timeDecimal } = getTimeInET(now);
  const dayOfWeek = getDayOfWeekInET(now);
  const close = getMarketCloseTime(now);
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;

  // After market close: at or after the day's close (4:00 PM ET, or
  // 1:00 PM ET on an early-close day) on a weekday
  return isWeekday && timeDecimal >= close.hour + close.minute / 60;
}

/**
 * Check if today is a weekend (Saturday or Sunday) in a given timezone
 */
export function isWeekend(timezone: string = 'America/New_York'): boolean {
  const now = new Date();
  const dayFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  });
  const dayName = dayFormatter.format(now);
  return dayName === 'Sat' || dayName === 'Sun';
}

/**
 * Get the most recent trading day (Friday if weekend, otherwise today)
 * Returns the date in the format YYYY-MM-DD for comparison
 */
export function getLastTradingDay(timezone: string = 'America/New_York'): string {
  const now = new Date();

  // Get current day of week in the target timezone
  const dayFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  });
  const dayName = dayFormatter.format(now);

  // Calculate how many days to go back
  const dayMap: Record<string, number> = {
    Mon: 0, Tue: 0, Wed: 0, Thu: 0, Fri: 0, Sat: 1, Sun: 2,
  };
  const daysToSubtract = dayMap[dayName] || 0;

  // Calculate the last trading day
  const lastTradingDay = new Date(now);
  lastTradingDay.setDate(lastTradingDay.getDate() - daysToSubtract);

  // Format as YYYY-MM-DD
  const year = lastTradingDay.getFullYear();
  const month = String(lastTradingDay.getMonth() + 1).padStart(2, '0');
  const day = String(lastTradingDay.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
}

/**
 * Check if a timestamp is from the most recent trading day
 */
export function isFromLastTradingDay(timestamp: number, timezone: string = 'America/New_York'): boolean {
  const time = new Date(timestamp > 1e10 ? timestamp : timestamp * 1000);
  const lastTradingDay = getLastTradingDay(timezone);

  const timeYear = time.getFullYear();
  const timeMonth = String(time.getMonth() + 1).padStart(2, '0');
  const timeDay = String(time.getDate()).padStart(2, '0');
  const timeDateStr = `${timeYear}-${timeMonth}-${timeDay}`;

  return timeDateStr === lastTradingDay;
}

/**
 * Get the start of the day in a specific timezone
 */
export function getDayInTimezone(date: Date, timezone: string): Date {
  // Create a date string in the target timezone
  const options: Intl.DateTimeFormatOptions = {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  };

  const formatter = new Intl.DateTimeFormat('en-US', options);
  const parts = formatter.formatToParts(date);

  const year = parseInt(parts.find((p) => p.type === 'year')?.value || '0');
  const month = parseInt(parts.find((p) => p.type === 'month')?.value || '0');
  const day = parseInt(parts.find((p) => p.type === 'day')?.value || '0');

  // Return a date object representing midnight in that timezone
  // We use UTC to avoid double-conversion issues
  return new Date(Date.UTC(year, month - 1, day));
}
