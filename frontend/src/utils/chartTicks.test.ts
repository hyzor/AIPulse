import { describe, it, expect } from 'vitest';

import { formatXAxisTick, getXAxisTickInterval } from './chartTicks';

describe('getXAxisTickInterval', () => {
  it('thins a 30-day view (1h, ~195 points) to about weekly ticks', () => {
    // Every 39th hourly candle ≈ 6.5 days apart.
    expect(getXAxisTickInterval(195, '30d')).toBe(38);
  });

  it('thins a 7-day view (30m, ~91 points) to about daily ticks', () => {
    // Every 13th half-hour candle = one trading day apart.
    expect(getXAxisTickInterval(91, '7d')).toBe(12);
  });

  it('thins a 1-day view (5m, ~78 points) to roughly hourly ticks', () => {
    expect(getXAxisTickInterval(78, '1d')).toBe(12);
  });

  it('shows every tick when there are few enough points', () => {
    expect(getXAxisTickInterval(5, '30d')).toBe(0);
    expect(getXAxisTickInterval(6, '1d')).toBe(0);
    expect(getXAxisTickInterval(0, '30d')).toBe(0);
  });

  it('thins just above the target instead of showing all', () => {
    expect(getXAxisTickInterval(6, '30d')).toBe(1);
  });

  it('thins a 3-month view (daily bars, ~63 points) to about fortnightly ticks', () => {
    // Every 11th daily bar ≈ 15 calendar days apart, six labels.
    expect(getXAxisTickInterval(63, '90d')).toBe(10);
  });

  it('thins a 6-month view (daily bars, ~126 points) to about monthly ticks', () => {
    // Every 21st daily bar ≈ a calendar month apart, six labels.
    expect(getXAxisTickInterval(126, '180d')).toBe(20);
  });

  it('thins a 1-year view (daily bars, ~252 points) to about bimonthly ticks', () => {
    // Same six-label target as 6M: every 42nd daily bar ≈ two calendar
    // months apart.
    expect(getXAxisTickInterval(252, '365d')).toBe(41);
  });

  it('shows every tick on short 3M/6M/1Y windows (history still building)', () => {
    expect(getXAxisTickInterval(6, '90d')).toBe(0);
    expect(getXAxisTickInterval(6, '180d')).toBe(0);
    expect(getXAxisTickInterval(6, '365d')).toBe(0);
  });
});

describe('formatXAxisTick', () => {
  // Daily bars are timestamped at UTC midnight.
  const JUN_15 = Date.UTC(2026, 5, 15);
  const NOV_20 = Date.UTC(2026, 10, 20);

  it('labels 3M ticks with month and day, in UTC', () => {
    expect(formatXAxisTick(JUN_15, '90d')).toBe('Jun 15');
    expect(formatXAxisTick(NOV_20, '90d')).toBe('Nov 20');
  });

  it('labels 6M ticks with month and year, in UTC', () => {
    expect(formatXAxisTick(JUN_15, '180d')).toBe('Jun 2026');
    expect(formatXAxisTick(Date.UTC(2027, 0, 4), '180d')).toBe('Jan 2027');
  });

  it('labels 1Y ticks with month and year, in UTC, across the year boundary', () => {
    // A 1Y window ending in December 2026 starts in December 2025, so
    // the year is what tells the two Decembers apart.
    expect(formatXAxisTick(Date.UTC(2025, 11, 15), '365d')).toBe('Dec 2025');
    expect(formatXAxisTick(JUN_15, '365d')).toBe('Jun 2026');
    expect(formatXAxisTick(NOV_20, '365d')).toBe('Nov 2026');
  });
});
