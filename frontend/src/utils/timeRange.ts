import type { TimeRange } from '../types';

/**
 * Labels and data-availability thresholds for the global time ranges.
 *
 * Range values stay in the backend's day-based convention ('90d' already
 * existed there; '180d' and '365d' follow it), while the UI labels the
 * long ranges as months/year — 3M / 6M / 1Y, the standard finance
 * shorthand alongside 1D / 7D / 30D, and how the ranges were asked for.
 * Every component that names a range goes through here so the labels
 * cannot drift apart.
 */

/** Short toggle labels: 1D / 7D / 30D / 3M / 6M / 1Y. */
export const TIME_RANGE_SHORT_LABELS: Record<TimeRange, string> = {
  '1d': '1D',
  '7d': '7D',
  '30d': '30D',
  '90d': '3M',
  '180d': '6M',
  '365d': '1Y',
};

/** Period names: "7 Days", "30 Days", "3 Months", "6 Months", "1 Year". */
export function getPeriodLabel(timeRange: TimeRange): string {
  switch (timeRange) {
    case '7d': return '7 Days';
    case '30d': return '30 Days';
    case '90d': return '3 Months';
    case '180d': return '6 Months';
    case '365d': return '1 Year';
    case '1d': return 'Today';
  }
}

/** Dropdown labels: "Last 7 Days", …, "Last 6 Months", "Last 1 Year". */
export function getLastPeriodLabel(timeRange: TimeRange): string {
  return timeRange === '1d' ? 'Today' : `Last ${getPeriodLabel(timeRange)}`;
}

/** Change captions: "past 7 days", …, "past 6 months", "past 1 year". */
export function getPastPeriodLabel(timeRange: TimeRange): string {
  return timeRange === '1d' ? 'today' : `past ${getPeriodLabel(timeRange).toLowerCase()}`;
}

/**
 * Trading days of stored history a range needs before its window is full.
 *
 * The 7d/30d thresholds keep their historical values. The long ranges are
 * calendar windows (90/180/365 days back), which contain roughly
 * 63/126/252 trading sessions, so those are the thresholds — requiring
 * 90/180/365 *trading* days would keep warning for months after the full
 * window is actually available.
 */
export const REQUIRED_TRADING_DAYS: Record<Exclude<TimeRange, '1d'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 63,
  '180d': 126,
  '365d': 252,
};

/**
 * Warning shown when stored history is shorter than the selected range.
 * The chart still shows whatever data exists; this only explains why the
 * window is not full yet. Null when there is enough history (or on 1D).
 */
export function getDataAvailabilityWarning(
  timeRange: TimeRange,
  availableTradingDays: number,
): string | null {
  if (timeRange === '1d') { return null; }
  const required = REQUIRED_TRADING_DAYS[timeRange];
  if (availableTradingDays >= required) { return null; }
  if (availableTradingDays === 0) {
    return `Need ${required} trading days of history. Data collection in progress.`;
  }
  return `Need ${required} trading days of history. Currently have ${availableTradingDays}.`;
}
