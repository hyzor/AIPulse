import type { CandleData, SplitMeta } from '../types';

/**
 * Split markers for the full-size chart (ExpandedChartModal).
 *
 * The history endpoint reports the splits it adjusted for in
 * `meta.splitsApplied` (see stockService.getHistory). A marker stands on
 * the first post-split candle so the chart shows, at a glance, that a
 * split happened there and what it was — a solid logo-cyan line with a
 * label chip ("8:1 SPLIT" / "20 Nov 2026"), plus the full detail in the
 * chart tooltip when hovering that candle.
 */

/**
 * Where the chip sits relative to its line. The line's x is the chip's
 * anchor: centred on the line normally, pushed to one side when the line
 * is near a chart edge so the chip doesn't hang off the plot area.
 */
export type SplitMarkerAnchor = 'start' | 'center' | 'end';

export interface SplitMarker {
  /** Timestamp (ms) of the first post-split candle — matches a chart category. */
  x: number;
  /** The split this marker stands for. */
  split: SplitMeta;
  /** Short chip label, e.g. "8:1 SPLIT". */
  label: string;
  /** Full detail, e.g. "8-for-1 split — 20 Nov 2026". */
  detail: string;
  /** Date line for the chip, e.g. "20 Nov 2026". */
  dateLabel: string;
  /** Chip placement relative to the line. */
  anchor: SplitMarkerAnchor;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "2026-11-20" -> "20 Nov 2026". Parsed by parts, so no timezone can
 * shift the day (new Date('2026-11-20') is UTC midnight, which is still
 * 19 Nov in US timezones).
 */
export function formatSplitDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day || month < 1 || month > 12) { return date; }
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** "8:1" — shares after : shares before. */
export function formatSplitRatio(split: SplitMeta): string {
  return `${split.toFactor}:${split.fromFactor}`;
}

/** "8:1 SPLIT" — the chip's first line. */
export function formatSplitLabel(split: SplitMeta): string {
  return `${formatSplitRatio(split)} SPLIT`;
}

/** "8-for-1 split — 20 Nov 2026" (reverse splits: "10-for-1 reverse split — …"). */
export function formatSplitDetail(split: SplitMeta): string {
  const { fromFactor, toFactor } = split;
  const description = toFactor > fromFactor
    ? `${toFactor}-for-${fromFactor} split`
    : `${fromFactor}-for-${toFactor} reverse split`;
  return `${description} — ${formatSplitDate(split.date)}`;
}

function isValidSplit(split: SplitMeta): boolean {
  const [year, month, day] = split.date.split('-').map(Number);
  return (
    Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)
    && month >= 1 && month <= 12 && day >= 1 && day <= 31
    && split.fromFactor > 0 && split.toFactor > 0
  );
}

/**
 * Derive chart markers for the splits in view.
 *
 * A split takes effect at the open on its ex-date, so the marker sits on
 * the first candle at or after the start of the ex-date (UTC midnight).
 * The UTC-midnight threshold — rather than the ET date of the candle, as
 * the adjustment does — keeps the marker on the right bar for every
 * resolution, including the generated 1d bars, whose timestamps are UTC
 * midnights (see PR #47: a daily bar's ET date is the day before).
 *
 * A split renders only when the window straddles it: at least one candle
 * before it and the first post-split candle in view. Splits outside the
 * visible range — window starts after the split, or ends before it —
 * produce no marker.
 */
export function getSplitMarkers(splits: SplitMeta[], candles: CandleData[]): SplitMarker[] {
  if (splits.length === 0 || candles.length === 0) { return []; }

  const markers: SplitMarker[] = [];
  for (const split of splits) {
    if (!isValidSplit(split)) { continue; }

    const [year, month, day] = split.date.split('-').map(Number);
    const threshold = Date.UTC(year, month - 1, day);
    const idx = candles.findIndex((candle) => candle.t >= threshold);
    // idx -1: no post-split candle in view; idx 0: window starts on/after
    // the ex-date, so there is no pre-split candle in view to explain.
    if (idx <= 0) { continue; }

    const fraction = idx / (candles.length - 1);
    const anchor: SplitMarkerAnchor = fraction < 0.15 ? 'start' : fraction > 0.85 ? 'end' : 'center';

    markers.push({
      x: candles[idx].t,
      split,
      label: formatSplitLabel(split),
      detail: formatSplitDetail(split),
      dateLabel: formatSplitDate(split.date),
      anchor,
    });
  }

  return markers.sort((a, b) => a.x - b.x);
}
