// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { TimeRangeToggle } from './TimeRangeToggle';

import type { TimeRange } from '../types';

const mockState = vi.hoisted(() => ({
  timeRange: '1d' as TimeRange,
  setTimeRange: vi.fn(),
}));

vi.mock('../contexts/TimeRangeContext', () => ({
  useTimeRange: () => ({
    timeRange: mockState.timeRange,
    setTimeRange: mockState.setTimeRange,
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('TimeRangeToggle', () => {
  it('offers 1D, 7D, 30D, 3M, 6M and 1Y', () => {
    render(<TimeRangeToggle />);

    for (const label of ['1D', '7D', '30D', '3M', '6M', '1Y']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByTitle('Last 3 months (daily)')).toBeTruthy();
    expect(screen.getByTitle('Last 6 months (daily)')).toBeTruthy();
    expect(screen.getByTitle('Last 1 year (daily)')).toBeTruthy();
  });

  it('selects the 90d/180d/365d ranges from the 3M/6M/1Y buttons', () => {
    render(<TimeRangeToggle />);

    fireEvent.click(screen.getByRole('button', { name: '3M' }));
    expect(mockState.setTimeRange).toHaveBeenCalledWith('90d');

    fireEvent.click(screen.getByRole('button', { name: '6M' }));
    expect(mockState.setTimeRange).toHaveBeenCalledWith('180d');

    fireEvent.click(screen.getByRole('button', { name: '1Y' }));
    expect(mockState.setTimeRange).toHaveBeenCalledWith('365d');
  });
});
