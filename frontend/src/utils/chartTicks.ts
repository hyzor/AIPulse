import type { TimeRange } from '../types';

/**
 * X-axis tick thinning for the full-size chart (ExpandedChartModal).
 *
 * The modal's date labels get unreadably dense otherwise — a 30-day view
 * at 1h resolution has ~195 points, so an unticked axis tries to draw
 * ~195 dates under the line. This picks a Recharts `interval` (show every
 * (interval + 1)th tick) aiming for a handful of evenly spaced labels:
 * about weekly on a 30-day view, daily on a 7-day view, and roughly
 * hourly on a 1-day view.
 */

const TARGET_TICKS: Record<TimeRange, number> = {
  '1d': 6,
  '7d': 7,
  '30d': 5,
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
