import type { TimeRange } from '../types';

/**
 * X-axis tick thinning for the full-size chart (ExpandedChartModal).
 *
 * The modal's date labels get unreadably dense otherwise — a 30-day view
 * at 1h resolution has ~195 points, so an unticked axis tries to draw
 * ~195 dates under the line. This picks a Recharts `interval` (show every
 * (interval + 1)th tick) aiming for a handful of evenly spaced labels:
 * about weekly on a 30-day view, daily on a 7-day view, and roughly
 * hourly on a 1-day view. The 3M/6M/1Y views are daily bars
 * (~63/~126/~252 points), thinned to about fortnightly / monthly /
 * bimonthly labels — the same handful of labels at every range.
 */

const TARGET_TICKS: Record<TimeRange, number> = {
  '1d': 6,
  '7d': 7,
  '30d': 5,
  '90d': 6,
  '180d': 6,
  '365d': 6,
};

/**
 * Recharts `interval` for the modal's XAxis. 0 means show every tick.
 * Returns 0 when there are few enough points that no thinning is needed.
 */
export function getXAxisTickInterval(pointCount: number, timeRange: TimeRange): number {
  const target = TARGET_TICKS[timeRange] ?? 6;
  if (pointCount <= target) { return 0; }
  return Math.ceil(pointCount / target) - 1;
}

/**
 * X-axis tick label for a candle timestamp.
 *
 * Intraday ranges show the local date and hour. The daily-bar ranges
 * (3M/6M/1Y) format in UTC: generated daily bars are timestamped at UTC
 * midnight, so a local-time label would read as the previous day for
 * viewers west of UTC. 3M ticks land about fortnightly, so they carry
 * the day ("Sep 14"); 6M/1Y ticks land about monthly/bimonthly, so
 * month and year ("Jun 2026") is the readable granularity.
 */
export function formatXAxisTick(timestamp: number, timeRange: TimeRange): string {
  const date = new Date(timestamp);
  switch (timeRange) {
    case '90d':
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    case '180d':
    case '365d':
      return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    case '30d':
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    default:
      return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit' });
  }
}
