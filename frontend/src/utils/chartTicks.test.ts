import { describe, it, expect } from 'vitest';

import { getXAxisTickInterval } from './chartTicks';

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
});
