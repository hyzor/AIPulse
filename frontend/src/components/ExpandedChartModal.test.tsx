// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { ExpandedChartModal } from './ExpandedChartModal';
import { stockService } from '../services/stockService';

import type { CandleData, SplitMeta, StockQuote, TimeRange } from '../types';
import type * as RechartsModule from 'recharts';

const mockState = vi.hoisted(() => ({
  timeRange: '30d' as TimeRange,
  candles: [] as CandleData[],
  splitsApplied: [] as SplitMeta[],
}));

vi.mock('../contexts/TimeRangeContext', () => ({
  useTimeRange: () => ({
    timeRange: mockState.timeRange,
    getSymbolData: () => ({
      candles: mockState.candles,
      splitsApplied: mockState.splitsApplied,
      loading: false,
      error: null,
      lastUpdated: 0,
    }),
    fetchHistory: vi.fn(),
  }),
}));

vi.mock('../contexts/MarketStatusContext', () => ({
  useMarketStatus: () => ({ isMarketOpen: false }),
}));

vi.mock('./StatsPanel', () => ({
  StatsPanel: () => <div data-testid="stats-panel" />,
}));

vi.mock('./SymbolStatus', () => ({
  SymbolStatusIndicator: () => <div data-testid="symbol-status" />,
}));

vi.mock('../services/stockService', () => ({
  stockService: {
    getSymbolGaps: vi.fn().mockResolvedValue({ hasSignificantGaps: false, gaps: [] }),
  },
}));

// ResponsiveContainer measures its parent with ResizeObserver, which
// jsdom lacks — without it the real container keeps its initialDimension
// (-1 x -1) and the chart renders nothing. Give it a fixed initial size
// instead so the real chart renders at 800x400.
vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof RechartsModule>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <actual.ResponsiveContainer initialDimension={{ width: 800, height: 400 }}>
        {children}
      </actual.ResponsiveContainer>
    ),
  };
});

afterEach(() => {
  cleanup();
});

const quote: StockQuote = {
  symbol: 'SNDK',
  currentPrice: 81.48,
  change: -13.2,
  changePercent: -13.2,
  highPrice: 95,
  lowPrice: 79,
  openPrice: 94.4,
  previousClose: 94.4,
  volume: 3500000,
  timestamp: Date.parse('2026-11-23T15:00:00Z') / 1000,
};

// SNDK candles at the 09:30 ET open (14:30Z in EST): 19 Nov (pre-split),
// 20 Nov (ex-date), 23 Nov 2026.
const sndKCandles: CandleData[] = [
  { t: Date.UTC(2026, 10, 19, 14, 30), o: 94.4, h: 95, l: 93, c: 94.4, v: 521000 },
  { t: Date.UTC(2026, 10, 20, 14, 30), o: 80, h: 82, l: 79, c: 79.24, v: 3510000 },
  { t: Date.UTC(2026, 10, 23, 14, 30), o: 80, h: 83, l: 80, c: 81.48, v: 2100000 },
];

const sndKSplit: SplitMeta = { date: '2026-11-20', fromFactor: 1, toFactor: 8 };

describe('ExpandedChartModal split markers', () => {
  it('renders a labelled split marker on the ex-date candle', () => {
    mockState.timeRange = '30d';
    mockState.candles = sndKCandles;
    mockState.splitsApplied = [sndKSplit];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    // The chip on the marker line: ratio on the first line, date below.
    expect(screen.getByText('8:1 SPLIT')).toBeTruthy();
    expect(screen.getByText('20 Nov 2026')).toBeTruthy();
    expect(container.querySelector('.recharts-reference-line')).not.toBeNull();
  });

  it('renders no marker when the split is outside the visible range', () => {
    mockState.timeRange = '30d';
    // Window starts after the split: only post-split candles in view.
    mockState.candles = sndKCandles.slice(1);
    mockState.splitsApplied = [sndKSplit];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    expect(screen.queryByText('8:1 SPLIT')).toBeNull();
    expect(container.querySelector('.recharts-reference-line')).toBeNull();
  });

  it('renders no marker when there are no splits', () => {
    mockState.timeRange = '30d';
    mockState.candles = sndKCandles;
    mockState.splitsApplied = [];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    expect(screen.queryByText('8:1 SPLIT')).toBeNull();
    expect(container.querySelector('.recharts-reference-line')).toBeNull();
  });

  it('thins the x-axis labels to about weekly spacing on a 30-day view', () => {
    mockState.timeRange = '30d';
    // ~195 hourly points, as a 30-day view at 1h resolution has.
    mockState.candles = Array.from({ length: 195 }, (_, i) => ({
      t: Date.UTC(2026, 10, 1, 14, 30) + i * 60 * 60 * 1000,
      o: 100, h: 101, l: 99, c: 100, v: 1000,
    }));
    mockState.splitsApplied = [];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    const ticks = container.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick');
    // interval 38 -> ticks at indices 0, 39, 78, 117, 156: five labels,
    // not ~195.
    expect(ticks.length).toBe(5);
  });

  it('renders the split marker and 6-month caption on the 6M daily-bar view, without a gap scan', () => {
    vi.mocked(stockService.getSymbolGaps).mockClear();
    mockState.timeRange = '180d';
    // Daily bars at UTC midnight around the ex-date, as the 6M view
    // serves them (19/20/23 Nov 2026).
    mockState.candles = [
      { t: Date.UTC(2026, 10, 19), o: 94.4, h: 95, l: 93, c: 94.4, v: 521000 },
      { t: Date.UTC(2026, 10, 20), o: 80, h: 82, l: 79, c: 79.24, v: 3510000 },
      { t: Date.UTC(2026, 10, 23), o: 80, h: 83, l: 80, c: 81.48, v: 2100000 },
    ];
    mockState.splitsApplied = [sndKSplit];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    expect(screen.getByText('8:1 SPLIT')).toBeTruthy();
    expect(screen.getByText('20 Nov 2026')).toBeTruthy();
    expect(container.querySelector('.recharts-reference-line')).not.toBeNull();
    expect(container.textContent).toContain('past 6 months');
    // Gap detection scans 1-minute candles; the daily-bar ranges skip it.
    expect(stockService.getSymbolGaps).not.toHaveBeenCalled();
  });

  it('renders the split marker and 1-year caption on the 1Y daily-bar view, without a gap scan', () => {
    vi.mocked(stockService.getSymbolGaps).mockClear();
    mockState.timeRange = '365d';
    // Daily bars at UTC midnight around the ex-date, as the 1Y view
    // serves them (19/20/23 Nov 2026) — the split falls inside the
    // 1Y window, and stored history only reaching back to April 2026
    // means the window is short for now, which must render as-is.
    mockState.candles = [
      { t: Date.UTC(2026, 10, 19), o: 94.4, h: 95, l: 93, c: 94.4, v: 521000 },
      { t: Date.UTC(2026, 10, 20), o: 80, h: 82, l: 79, c: 79.24, v: 3510000 },
      { t: Date.UTC(2026, 10, 23), o: 80, h: 83, l: 80, c: 81.48, v: 2100000 },
    ];
    mockState.splitsApplied = [sndKSplit];

    const { container } = render(
      <ExpandedChartModal symbol="SNDK" quote={quote} onClose={() => {}} />,
    );

    expect(screen.getByText('8:1 SPLIT')).toBeTruthy();
    expect(screen.getByText('20 Nov 2026')).toBeTruthy();
    expect(container.querySelector('.recharts-reference-line')).not.toBeNull();
    expect(container.textContent).toContain('past 1 year');
    // Gap detection scans 1-minute candles (~98k rows over 365 days);
    // the daily-bar ranges skip it.
    expect(stockService.getSymbolGaps).not.toHaveBeenCalled();
  });
});
