import {
  KNOWN_SPLITS,
  getSplitAdjustmentFactor,
  adjustCandleForSplits,
  adjustCandlesForSplits,
} from '@aipulse/shared';
import { describe, it, expect } from 'vitest';

import type { CandleData, StockSplit } from '@aipulse/shared';

// SNDK 8-for-1 forward split, ex-date 20 Nov 2026 (the reported bug).
const SNDK_SPLIT: StockSplit = { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 };

// Daily candles as the app stores them — raw live-collected prices.
// Real anchors: 19 Nov 2026 close $755.16 (pre-split), 20 Nov 2026 close
// $79.24 (post-split, a genuinely bad day for SNDK).
function sndks(): CandleData[] {
  return [
    { t: Date.parse('2026-11-17T14:30:00Z'), o: 720, h: 730, l: 715, c: 728, v: 1_200_000 },
    { t: Date.parse('2026-11-18T14:30:00Z'), o: 728, h: 745, l: 726, c: 742, v: 1_100_000 },
    { t: Date.parse('2026-11-19T14:30:00Z'), o: 742, h: 760, l: 740, c: 755.16, v: 1_000_000 },
    { t: Date.parse('2026-11-20T14:30:00Z'), o: 94.0, h: 95.0, l: 78.5, c: 79.24, v: 9_000_000 },
  ];
}

describe('split adjustment (SNDK 8:1, 20 Nov 2026)', () => {
  it('the known-splits registry contains the SNDK split', () => {
    expect(KNOWN_SPLITS).toContainEqual(SNDK_SPLIT);
  });

  it('divides pre-split prices by 8 and multiplies volumes by 8', () => {
    const adjusted = adjustCandlesForSplits(sndks(), [SNDK_SPLIT]);

    // 19 Nov close: 755.16 / 8 = 94.395
    expect(adjusted[2].c).toBeCloseTo(94.395, 3);
    expect(adjusted[2].o).toBeCloseTo(92.75, 3);
    expect(adjusted[2].h).toBeCloseTo(95, 3);
    expect(adjusted[2].l).toBeCloseTo(92.5, 3);
    expect(adjusted[2].v).toBe(8_000_000);
    // 17 Nov: 720 / 8 = 90, volume 1.2M * 8
    expect(adjusted[0].o).toBe(90);
    expect(adjusted[0].v).toBe(9_600_000);
  });

  it('leaves post-split candles untouched', () => {
    const adjusted = adjustCandlesForSplits(sndks(), [SNDK_SPLIT]);

    expect(adjusted[3]).toEqual(sndks()[3]);
  });

  it('removes the cliff but keeps the real 20 Nov drop', () => {
    const adjusted = adjustCandlesForSplits(sndks(), [SNDK_SPLIT]);

    // Unadjusted, the chart shows (79.24 - 755.16) / 755.16 = -89.51%.
    const unadjusted = ((79.24 - 755.16) / 755.16) * 100;
    expect(unadjusted).toBeCloseTo(-89.51, 1);

    // Adjusted, the real move is (79.24 - 94.395) / 94.395 = -16.05%.
    const move = ((adjusted[3].c - adjusted[2].c) / adjusted[2].c) * 100;
    expect(move).toBeCloseTo(-16.05, 1);

    // And the range change the heatmap/category views compute from these
    // candles no longer reads as a crash either.
    const rangeChange = ((adjusted[3].c - adjusted[0].o) / adjusted[0].o) * 100;
    expect(rangeChange).toBeCloseTo(-11.96, 1);
    expect(rangeChange).toBeGreaterThan(-50);
  });

  it('does not mutate the input candles', () => {
    const input = sndks();
    const before = JSON.stringify(input);
    adjustCandlesForSplits(input, [SNDK_SPLIT]);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('getSplitAdjustmentFactor boundaries (ET calendar dates)', () => {
  // The split takes effect at the open on the ex-date: a bar dated
  // 19 Nov ET is pre-split even late in the evening; a bar dated 20 Nov
  // ET is post-split even at midnight.
  it('adjusts a bar from the last minute of 19 Nov ET', () => {
    // 2026-11-19 15:59 ET == 20:59 UTC (EST, UTC-5)
    expect(getSplitAdjustmentFactor([SNDK_SPLIT], Date.parse('2026-11-19T20:59:00Z'))).toBe(8);
  });

  it('adjusts a late-evening 19 Nov ET bar (after the US close)', () => {
    // 2026-11-19 22:00 ET == 2026-11-20 03:00 UTC
    expect(getSplitAdjustmentFactor([SNDK_SPLIT], Date.parse('2026-11-20T03:00:00Z'))).toBe(8);
  });

  it('does not adjust a bar from midnight 20 Nov ET', () => {
    // 2026-11-20 00:00 ET == 05:00 UTC
    expect(getSplitAdjustmentFactor([SNDK_SPLIT], Date.parse('2026-11-20T05:00:00Z'))).toBe(1);
  });

  it('does not adjust the 09:30 ET open on the ex-date', () => {
    expect(getSplitAdjustmentFactor([SNDK_SPLIT], Date.parse('2026-11-20T14:30:00Z'))).toBe(1);
  });

  it('returns 1 when there are no splits', () => {
    expect(getSplitAdjustmentFactor([], Date.parse('2026-11-19T14:30:00Z'))).toBe(1);
  });

  it('returns the candle unchanged (same object) when the factor is 1', () => {
    const candle = sndks()[3];
    expect(adjustCandleForSplits(candle, [SNDK_SPLIT])).toBe(candle);
  });
});

describe('multiple and reverse splits', () => {
  it('compounds several splits: candles before both are divided by the product', () => {
    const splits: StockSplit[] = [
      { symbol: 'X', date: '2024-06-10', fromFactor: 1, toFactor: 2 },
      { symbol: 'X', date: '2025-03-03', fromFactor: 1, toFactor: 3 },
    ];
    const beforeBoth = { t: Date.parse('2024-06-07T14:30:00Z'), o: 600, h: 600, l: 600, c: 600, v: 100 };
    const between = { t: Date.parse('2024-06-11T14:30:00Z'), o: 300, h: 300, l: 300, c: 300, v: 200 };
    const afterBoth = { t: Date.parse('2025-03-04T14:30:00Z'), o: 100, h: 100, l: 100, c: 100, v: 600 };

    expect(getSplitAdjustmentFactor(splits, beforeBoth.t)).toBe(6);
    expect(getSplitAdjustmentFactor(splits, between.t)).toBe(3);
    expect(getSplitAdjustmentFactor(splits, afterBoth.t)).toBe(1);

    expect(adjustCandleForSplits(beforeBoth, splits).c).toBe(100);
    expect(adjustCandleForSplits(beforeBoth, splits).v).toBe(600);
    expect(adjustCandleForSplits(between, splits).c).toBe(100);
    expect(adjustCandleForSplits(afterBoth, splits)).toBe(afterBoth);
  });

  it('handles a reverse split: prices multiply, volumes divide', () => {
    const splits: StockSplit[] = [{ symbol: 'X', date: '2026-01-15', fromFactor: 10, toFactor: 1 }];
    const candle = { t: Date.parse('2026-01-14T14:30:00Z'), o: 5, h: 6, l: 4, c: 5.5, v: 1_000_000 };

    const adjusted = adjustCandleForSplits(candle, splits);
    expect(adjusted.o).toBe(50);
    expect(adjusted.c).toBe(55);
    expect(adjusted.v).toBe(100_000);
  });

  it('returns the input unchanged for empty inputs', () => {
    expect(adjustCandlesForSplits([], [SNDK_SPLIT])).toEqual([]);
    expect(adjustCandlesForSplits(sndks(), [])).toEqual(sndks());
  });
});
