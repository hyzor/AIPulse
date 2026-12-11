import { formatDateInET } from './marketHours';

import type { CandleData } from './types';

/**
 * Split adjustment (stock splits).
 *
 * Live-collected candles are raw prices: Finnhub's intraday data is
 * unadjusted for splits (only its daily candles are adjusted), and the
 * collector builds 1m bars from live ticks. So when a stock splits, every
 * pre-split bar is overstated by the split ratio and the chart shows a
 * cliff — e.g. SanDisk's 8-for-1 split on 20 Nov 2026 makes 19 Nov look
 * like $755 and 20 Nov like $79, an ~89% "crash" that never happened.
 *
 * The fix is read-time adjustment: candles are divided by the cumulative
 * split ratio of every split that happened *after* the candle (prices down,
 * volumes up — a split multiplies the share count, so dollar volume is
 * preserved). Stored data stays raw, so nothing has to be migrated and the
 * cliff disappears the moment this ships.
 *
 * A candle is adjusted for a split when its ET calendar date is *before*
 * the split's ex-date: the split takes effect at the open on the ex-date,
 * so bars from the ex-date itself are already post-split prices.
 */

export interface StockSplit {
  /** Ticker symbol, e.g. 'SNDK'. */
  symbol: string;
  /** Ex-date of the split, YYYY-MM-DD (ET calendar date). */
  date: string;
  /** Shares before the split (1 for an 8-for-1 split). */
  fromFactor: number;
  /** Shares after the split (8 for an 8-for-1 split). */
  toFactor: number;
}

/**
 * Splits Finnhub's /stock/split endpoint cannot provide.
 *
 * That endpoint is premium-only ("Premium required" in Finnhub's own API
 * spec; free keys get 403), and this app runs on the free plan — so the
 * split service tries the API first and falls back to this registry. Add
 * an entry here whenever a tracked stock splits; the service merges the
 * registry with whatever the API returns, so a key upgrade picks up new
 * splits automatically and this list only covers what the API cannot.
 */
export const KNOWN_SPLITS: StockSplit[] = [
  // SanDisk 8-for-1 forward split, ex-date 20 Nov 2026 (announced 29 Oct
  // 2026; shares payable after the close on 19 Nov 2026). Pre-split close
  // 19 Nov was $755.16; post-split trading opened around $94.
  { symbol: 'SNDK', date: '2026-11-20', fromFactor: 1, toFactor: 8 },
];

/**
 * Cumulative split ratio that applies to a candle at `timestampMs`:
 * the product of toFactor/fromFactor over every split whose ex-date is
 * after the candle's ET calendar date. Returns 1 when no split applies.
 */
export function getSplitAdjustmentFactor(splits: StockSplit[], timestampMs: number): number {
  if (splits.length === 0) { return 1; }

  const candleDate = formatDateInET(new Date(timestampMs));

  let factor = 1;
  for (const split of splits) {
    // A candle dated before the ex-date predates the split.
    if (candleDate < split.date) {
      factor *= split.toFactor / split.fromFactor;
    }
  }
  return factor;
}

/**
 * Adjust one candle for splits: pre-split prices are divided by the
 * cumulative ratio and volumes multiplied by it (a split multiplies the
 * share count, so a bar's dollar volume is unchanged). Returns a new
 * candle; the input is never mutated. A factor of 1 returns the candle
 * unchanged.
 */
export function adjustCandleForSplits<T extends CandleData>(candle: T, splits: StockSplit[]): T {
  const factor = getSplitAdjustmentFactor(splits, candle.t);
  if (factor === 1) { return candle; }

  return {
    ...candle,
    o: candle.o / factor,
    h: candle.h / factor,
    l: candle.l / factor,
    c: candle.c / factor,
    v: (candle.v || 0) * factor,
  };
}

/**
 * Adjust a whole series; candles with no applicable split pass through.
 *
 * NOTE: splits are NOT filtered by symbol here — the caller must pass
 * only the splits for these candles' symbol (the history handler does
 * this via splitService.getSplits(symbol)). Passing another symbol's
 * splits would wrongly adjust these candles, so this is caller discipline
 * by design, not an oversight.
 */
export function adjustCandlesForSplits<T extends CandleData>(candles: T[], splits: StockSplit[]): T[] {
  if (splits.length === 0 || candles.length === 0) { return candles; }
  return candles.map((candle) => adjustCandleForSplits(candle, splits));
}
