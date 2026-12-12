// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { StockCard } from './StockCard';

import type { CandleData, StockQuote, TimeRange } from '../types';

const mockState = vi.hoisted(() => ({
  timeRange: '1d' as TimeRange,
  candles: [] as CandleData[],
}));

vi.mock('../contexts/TimeRangeContext', () => ({
  useTimeRange: () => ({
    timeRange: mockState.timeRange,
    getSymbolData: () => ({
      candles: mockState.candles,
      loading: false,
      error: null,
      lastUpdated: 0,
    }),
  }),
}));

vi.mock('../contexts/MarketStatusContext', () => ({
  useMarketStatus: () => ({ isMarketOpen: false }),
}));

vi.mock('./MiniAreaChart', () => ({
  MiniAreaChart: () => <div data-testid="mini-chart" />,
}));

afterEach(() => {
  cleanup();
});

// 1D change vs previous close (100 -> 110) is +10.00%. The longer-range window
// below opens at 50, so the period change to the same $110 price is +120.00%.
const quote: StockQuote = {
  symbol: 'NVDA',
  currentPrice: 110,
  change: 10,
  changePercent: 10,
  highPrice: 112,
  lowPrice: 104,
  openPrice: 105,
  previousClose: 100,
  volume: 1000,
  timestamp: Date.parse('2026-01-05T15:00:00Z') / 1000,
};

const periodCandles: CandleData[] = [
  { t: Date.parse('2025-12-29T14:30:00Z'), o: 50, h: 55, l: 50, c: 55, v: 100 },
  { t: Date.parse('2026-01-02T14:30:00Z'), o: 55, h: 110, l: 55, c: 110, v: 100 },
];

describe('StockCard period change', () => {
  it('shows the previous-close change on 1D', () => {
    mockState.timeRange = '1d';
    mockState.candles = periodCandles;

    render(<StockCard quote={quote} />);

    expect(screen.getByText('+10.00%')).toBeTruthy();
    expect(screen.queryByText('+120.00%')).toBeNull();
  });

  it.each([
    ['7d', 'past 7 days'],
    ['30d', 'past 30 days'],
    ['90d', 'past 3 months'],
    ['180d', 'past 6 months'],
    ['365d', 'past 1 year'],
  ] as [TimeRange, string][])('shows the period change on %s', (timeRange, label) => {
    mockState.timeRange = timeRange;
    mockState.candles = periodCandles;

    const { container } = render(<StockCard quote={quote} />);

    expect(screen.getByText('+120.00%')).toBeTruthy();
    expect(container.textContent).toContain('+$60.00');
    expect(container.textContent).toContain(label);
    expect(screen.queryByText('+10.00%')).toBeNull();
  });

  it('falls back to the previous-close change on 7D before candles load', () => {
    mockState.timeRange = '7d';
    mockState.candles = [];

    const { container } = render(<StockCard quote={quote} />);

    expect(screen.getByText('+10.00%')).toBeTruthy();
    expect(container.textContent).not.toContain('past 7 days');
  });
});
