import { describe, it, expect } from 'vitest';

import {
  TIME_RANGE_SHORT_LABELS,
  REQUIRED_TRADING_DAYS,
  getDataAvailabilityWarning,
  getLastPeriodLabel,
  getPastPeriodLabel,
  getPeriodLabel,
} from './timeRange';

describe('time range labels', () => {
  it('labels the long ranges as months in the toggle', () => {
    expect(TIME_RANGE_SHORT_LABELS).toEqual({
      '1d': '1D',
      '7d': '7D',
      '30d': '30D',
      '90d': '3M',
      '180d': '6M',
      '365d': '1Y',
    });
  });

  it('names every period consistently', () => {
    expect(getPeriodLabel('7d')).toBe('7 Days');
    expect(getPeriodLabel('30d')).toBe('30 Days');
    expect(getPeriodLabel('90d')).toBe('3 Months');
    expect(getPeriodLabel('180d')).toBe('6 Months');
    expect(getPeriodLabel('365d')).toBe('1 Year');
    expect(getLastPeriodLabel('90d')).toBe('Last 3 Months');
    expect(getLastPeriodLabel('180d')).toBe('Last 6 Months');
    expect(getLastPeriodLabel('365d')).toBe('Last 1 Year');
    expect(getPastPeriodLabel('7d')).toBe('past 7 days');
    expect(getPastPeriodLabel('30d')).toBe('past 30 days');
    expect(getPastPeriodLabel('90d')).toBe('past 3 months');
    expect(getPastPeriodLabel('180d')).toBe('past 6 months');
    expect(getPastPeriodLabel('365d')).toBe('past 1 year');
  });
});

describe('getDataAvailabilityWarning', () => {
  it('never warns on 1D', () => {
    expect(getDataAvailabilityWarning('1d', 0)).toBeNull();
  });

  it('keeps the historical 7d/30d thresholds', () => {
    expect(getDataAvailabilityWarning('7d', 6))
      .toBe('Need 7 trading days of history. Currently have 6.');
    expect(getDataAvailabilityWarning('7d', 7)).toBeNull();
    expect(getDataAvailabilityWarning('30d', 29))
      .toBe('Need 30 trading days of history. Currently have 29.');
    expect(getDataAvailabilityWarning('30d', 30)).toBeNull();
  });

  it('warns on 3M until ~63 trading days are stored', () => {
    // 90 calendar days hold ~63 sessions; 62 is not a full window yet.
    expect(getDataAvailabilityWarning('90d', 62))
      .toBe('Need 63 trading days of history. Currently have 62.');
    expect(getDataAvailabilityWarning('90d', REQUIRED_TRADING_DAYS['90d'])).toBeNull();
  });

  it('warns on 6M until ~126 trading days are stored', () => {
    expect(getDataAvailabilityWarning('180d', 100))
      .toBe('Need 126 trading days of history. Currently have 100.');
    expect(getDataAvailabilityWarning('180d', REQUIRED_TRADING_DAYS['180d'])).toBeNull();
    // History back to mid-April 2026 is well past the threshold by
    // December, so the full 6M window is available without a warning.
    expect(getDataAvailabilityWarning('180d', 170)).toBeNull();
  });

  it('warns on 1Y until ~252 trading days are stored', () => {
    // Stored candles reach back to about April 2026, so in December 2026
    // (~170 trading days) the 1Y window is legitimately not full yet —
    // the warning shows and the chart serves what exists. It clears
    // once a full year of sessions (~252) is stored, around April 2027.
    expect(getDataAvailabilityWarning('365d', 170))
      .toBe('Need 252 trading days of history. Currently have 170.');
    expect(getDataAvailabilityWarning('365d', 251))
      .toBe('Need 252 trading days of history. Currently have 251.');
    expect(getDataAvailabilityWarning('365d', REQUIRED_TRADING_DAYS['365d'])).toBeNull();
  });

  it('reports collection in progress when nothing is stored yet', () => {
    expect(getDataAvailabilityWarning('90d', 0))
      .toBe('Need 63 trading days of history. Data collection in progress.');
    expect(getDataAvailabilityWarning('180d', 0))
      .toBe('Need 126 trading days of history. Data collection in progress.');
    expect(getDataAvailabilityWarning('365d', 0))
      .toBe('Need 252 trading days of history. Data collection in progress.');
  });
});
