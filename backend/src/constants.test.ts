import { TRACKED_STOCKS, STOCK_DISPLAY_NAMES, isTrackedStock } from '@aipulse/shared';
import { describe, it, expect } from 'vitest';


describe('TRACKED_STOCKS', () => {
  it('tracks exactly the 15 AI/tech stocks', () => {
    expect(TRACKED_STOCKS).toHaveLength(15);
    expect([...TRACKED_STOCKS]).toEqual([
      'NVDA', 'AMD', 'AVGO', 'TSM', 'ASML', 'ARM', 'MU', 'SNDK',
      'MSFT', 'GOOGL', 'META', 'AMZN', 'AAPL', 'ORCL', 'TSLA',
    ]);
  });

  it('has no duplicates and all symbols are uppercase', () => {
    expect(new Set(TRACKED_STOCKS).size).toBe(TRACKED_STOCKS.length);
    for (const symbol of TRACKED_STOCKS) {
      expect(symbol).toMatch(/^[A-Z]+$/);
    }
  });

  it('has a display name for every tracked stock', () => {
    for (const symbol of TRACKED_STOCKS) {
      expect(STOCK_DISPLAY_NAMES[symbol]).toBeTruthy();
    }
  });
});

describe('isTrackedStock', () => {
  it('accepts tracked symbols', () => {
    expect(isTrackedStock('NVDA')).toBe(true);
    expect(isTrackedStock('TSLA')).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(isTrackedStock('nvda')).toBe(true);
    expect(isTrackedStock('Nvda')).toBe(true);
  });

  it('rejects unknown symbols, including ones present in the database', () => {
    expect(isTrackedStock('XXXX')).toBe(false);
    expect(isTrackedStock('MRVL')).toBe(false);
    expect(isTrackedStock('PLTR')).toBe(false);
  });

  it('rejects empty and malformed input', () => {
    expect(isTrackedStock('')).toBe(false);
    expect(isTrackedStock(' NVDA')).toBe(false);
    expect(isTrackedStock('NVDA ')).toBe(false);
  });
});
