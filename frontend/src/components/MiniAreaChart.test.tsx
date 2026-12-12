// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { MiniAreaChart } from './MiniAreaChart';

import type { CandleData } from '../types';
import type { ReactNode } from 'react';

const { mockAreaChart } = vi.hoisted(() => ({ mockAreaChart: vi.fn() }));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AreaChart: (props: { children: ReactNode }) => {
    mockAreaChart(props);
    return <div data-testid="area-chart">{props.children}</div>;
  },
  Area: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const candles: CandleData[] = [
  { t: 1_700_000_000_000, o: 100, h: 101, l: 99, c: 100.5, v: 1000 },
  { t: 1_700_003_600_000, o: 100.5, h: 102, l: 100, c: 101.5, v: 1100 },
];

describe('MiniAreaChart', () => {
  it('does not re-render when the parent re-renders with the same candles', () => {
    // Every historicalData update re-renders all 30 cards; only the two
    // cards for the symbol whose fetch just completed get a new candles
    // array. Memo must keep the other charts' Recharts trees untouched.
    const { rerender } = render(<MiniAreaChart data={candles} symbol="NVDA" height={80} />);
    expect(mockAreaChart).toHaveBeenCalledTimes(1);

    rerender(<MiniAreaChart data={candles} symbol="NVDA" height={80} />);
    expect(mockAreaChart).toHaveBeenCalledTimes(1);

    rerender(<MiniAreaChart data={[...candles]} symbol="NVDA" height={80} />);
    expect(mockAreaChart).toHaveBeenCalledTimes(2);
  });

  it('shows the collecting-data placeholder with no candles', () => {
    const { getByText } = render(<MiniAreaChart data={[]} symbol="NVDA" height={80} />);
    expect(getByText('Collecting data...')).toBeTruthy();
    expect(mockAreaChart).not.toHaveBeenCalled();
  });
});
