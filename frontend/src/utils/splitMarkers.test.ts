import { describe, it, expect } from 'vitest';

import {
  formatSplitDate,
  formatSplitDetail,
  formatSplitLabel,
  formatSplitRatio,
  getSplitMarkers,
} from './splitMarkers';

import type { CandleData, SplitMeta } from '../types';

// SNDK 8-for-1 split, ex-date 20 Nov 2026 (from the KNOWN_SPLITS registry).
const SNDK_SPLIT: SplitMeta = { date: '2026-11-20', fromFactor: 1, toFactor: 8 };

// Candles at the 09:30 ET open (14:30Z in EST). 19 Nov Thu, 20 Nov Fri,
// 23 Nov Mon 2026.
function candle(dateUtcMs: number, close: number): CandleData {
  return { t: dateUtcMs, o: close, h: close, l: close, c: close, v: 1000 };
}

const NOV_19 = Date.UTC(2026, 10, 19, 14, 30);
const NOV_20 = Date.UTC(2026, 10, 20, 14, 30);
const NOV_23 = Date.UTC(2026, 10, 23, 14, 30);

const SNDK_CANDLES: CandleData[] = [
  candle(NOV_19, 94.4),
  candle(NOV_20, 79.24),
  candle(NOV_23, 81.48),
];

describe('formatSplitDate', () => {
  it('formats YYYY-MM-DD as "20 Nov 2026"', () => {
    expect(formatSplitDate('2026-11-20')).toBe('20 Nov 2026');
  });

  it('is timezone-independent (no Date parsing)', () => {
    expect(formatSplitDate('2026-01-01')).toBe('1 Jan 2026');
    expect(formatSplitDate('2026-12-31')).toBe('31 Dec 2026');
  });

  it('returns malformed input unchanged', () => {
    expect(formatSplitDate('not-a-date')).toBe('not-a-date');
    expect(formatSplitDate('2026-13-01')).toBe('2026-13-01');
  });
});

describe('formatSplitRatio / formatSplitLabel / formatSplitDetail', () => {
  it('formats an 8-for-1 split', () => {
    expect(formatSplitRatio(SNDK_SPLIT)).toBe('8:1');
    expect(formatSplitLabel(SNDK_SPLIT)).toBe('8:1 SPLIT');
    expect(formatSplitDetail(SNDK_SPLIT)).toBe('8-for-1 split — 20 Nov 2026');
  });

  it('formats a reverse split', () => {
    const reverse: SplitMeta = { date: '2026-12-01', fromFactor: 10, toFactor: 1 };
    expect(formatSplitRatio(reverse)).toBe('1:10');
    expect(formatSplitLabel(reverse)).toBe('1:10 SPLIT');
    expect(formatSplitDetail(reverse)).toBe('10-for-1 reverse split — 1 Dec 2026');
  });
});

describe('getSplitMarkers', () => {
  it('places one marker on the first post-split candle for SNDK', () => {
    const markers = getSplitMarkers([SNDK_SPLIT], SNDK_CANDLES);

    expect(markers).toHaveLength(1);
    expect(markers[0].x).toBe(NOV_20);
    expect(markers[0].split).toEqual(SNDK_SPLIT);
    expect(markers[0].label).toBe('8:1 SPLIT');
    expect(markers[0].detail).toBe('8-for-1 split — 20 Nov 2026');
    expect(markers[0].dateLabel).toBe('20 Nov 2026');
  });

  it('places the marker on the ex-date daily bar (UTC-midnight timestamp)', () => {
    // Generated 1d bars are timestamped at UTC midnight — the ex-date bar
    // is 2026-11-20T00:00:00Z, whose ET date is 19 Nov, so an ET-date
    // rule would put the marker a day late. The UTC-midnight threshold
    // keeps it on the ex-date bar.
    const daily: CandleData[] = [
      candle(Date.UTC(2026, 10, 19, 0, 0), 93.31),
      candle(Date.UTC(2026, 10, 20, 0, 0), 80.98),
      candle(Date.UTC(2026, 10, 23, 0, 0), 81.48),
    ];

    const markers = getSplitMarkers([SNDK_SPLIT], daily);

    expect(markers).toHaveLength(1);
    expect(markers[0].x).toBe(Date.UTC(2026, 10, 20, 0, 0));
  });

  it('places the marker on the ex-date bar in a 6-month daily-bar window', () => {
    // A 180-day window ending 11 Dec 2026 starts 14 Jun 2026. Daily bars
    // on weekdays, timestamped at UTC midnight, as the 6M view serves
    // them; SNDK's 20 Nov ex-date sits near the right edge.
    const daily: CandleData[] = [];
    for (
      let t = Date.UTC(2026, 5, 15);
      t <= Date.UTC(2026, 11, 11);
      t += 24 * 60 * 60 * 1000
    ) {
      const day = new Date(t).getUTCDay();
      if (day !== 0 && day !== 6) { daily.push(candle(t, 90)); }
    }
    expect(daily.length).toBeGreaterThan(120);

    const markers = getSplitMarkers([SNDK_SPLIT], daily);

    expect(markers).toHaveLength(1);
    expect(markers[0].x).toBe(Date.UTC(2026, 10, 20, 0, 0));
    expect(markers[0].label).toBe('8:1 SPLIT');
    // ~88% across the window, so the chip hangs left of the line.
    expect(markers[0].anchor).toBe('end');
  });

  it('places the marker on the ex-date bar in a 1-year daily-bar window', () => {
    // A 365-day window ending 11 Dec 2026 starts 11 Dec 2025. Daily
    // bars on weekdays, timestamped at UTC midnight, as the 1Y view
    // serves them; SNDK's 20 Nov 2026 ex-date sits near the right edge
    // (the stored history only reaches back to April 2026 for now, but
    // the marker must land correctly once the window is full, too).
    const daily: CandleData[] = [];
    for (
      let t = Date.UTC(2025, 11, 12);
      t <= Date.UTC(2026, 11, 11);
      t += 24 * 60 * 60 * 1000
    ) {
      const day = new Date(t).getUTCDay();
      if (day !== 0 && day !== 6) { daily.push(candle(t, 90)); }
    }
    expect(daily.length).toBeGreaterThan(252);

    const markers = getSplitMarkers([SNDK_SPLIT], daily);

    expect(markers).toHaveLength(1);
    expect(markers[0].x).toBe(Date.UTC(2026, 10, 20, 0, 0));
    expect(markers[0].label).toBe('8:1 SPLIT');
    expect(markers[0].dateLabel).toBe('20 Nov 2026');
    // ~94% across the window, so the chip hangs left of the line.
    expect(markers[0].anchor).toBe('end');
  });

  it('returns no marker when the window starts after the split', () => {
    const after: CandleData[] = [candle(NOV_20, 79.24), candle(NOV_23, 81.48)];
    expect(getSplitMarkers([SNDK_SPLIT], after)).toEqual([]);
  });

  it('returns no marker when the window ends before the split', () => {
    const before: CandleData[] = [candle(NOV_19, 94.4)];
    expect(getSplitMarkers([SNDK_SPLIT], before)).toEqual([]);
  });

  it('returns no marker when the window starts on the ex-date (no pre-split candle in view)', () => {
    // The first candle is already post-split, so there is no visible
    // discontinuity for the marker to explain.
    const fromExDate: CandleData[] = [candle(NOV_20, 79.24), candle(NOV_23, 81.48)];
    expect(getSplitMarkers([SNDK_SPLIT], fromExDate)).toEqual([]);
  });

  it('renders one marker per split, sorted by date', () => {
    const secondSplit: SplitMeta = { date: '2026-12-01', fromFactor: 1, toFactor: 2 };
    const candles: CandleData[] = [
      ...SNDK_CANDLES,
      candle(Date.UTC(2026, 10, 30, 14, 30), 85),
      candle(Date.UTC(2026, 11, 1, 14, 30), 42.5),
      candle(Date.UTC(2026, 11, 2, 14, 30), 43),
    ];

    const markers = getSplitMarkers([secondSplit, SNDK_SPLIT], candles);

    expect(markers).toHaveLength(2);
    expect(markers[0].x).toBe(NOV_20);
    expect(markers[0].label).toBe('8:1 SPLIT');
    expect(markers[1].x).toBe(Date.UTC(2026, 11, 1, 14, 30));
    expect(markers[1].label).toBe('2:1 SPLIT');
  });

  it('anchors the chip to the right when the split is near the left edge', () => {
    const many: CandleData[] = Array.from({ length: 100 }, (_, i) => (
      candle(Date.UTC(2026, 10, 1, 14, 30) + i * 24 * 60 * 60 * 1000, 100)
    ));
    // Split ex-date on the 2nd candle.
    const split: SplitMeta = { date: '2026-11-02', fromFactor: 1, toFactor: 2 };

    const markers = getSplitMarkers([split], many);

    expect(markers).toHaveLength(1);
    expect(markers[0].anchor).toBe('start');
  });

  it('anchors the chip to the left when the split is near the right edge', () => {
    const many: CandleData[] = Array.from({ length: 100 }, (_, i) => (
      candle(Date.UTC(2026, 10, 1, 14, 30) + i * 24 * 60 * 60 * 1000, 100)
    ));
    // Split ex-date on the 96th candle.
    const split: SplitMeta = { date: '2027-02-04', fromFactor: 1, toFactor: 2 };

    const markers = getSplitMarkers([split], many);

    expect(markers).toHaveLength(1);
    expect(markers[0].anchor).toBe('end');
  });

  it('centres the chip for a mid-window split', () => {
    const markers = getSplitMarkers([SNDK_SPLIT], SNDK_CANDLES);
    expect(markers[0].anchor).toBe('center');
  });

  it('returns no markers for empty splits or empty candles', () => {
    expect(getSplitMarkers([], SNDK_CANDLES)).toEqual([]);
    expect(getSplitMarkers([SNDK_SPLIT], [])).toEqual([]);
  });

  it('skips malformed splits', () => {
    const bad: SplitMeta[] = [
      { date: 'not-a-date', fromFactor: 1, toFactor: 8 },
      { date: '2026-11-20', fromFactor: 0, toFactor: 8 },
    ];
    expect(getSplitMarkers(bad, SNDK_CANDLES)).toEqual([]);
  });
});
