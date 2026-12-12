// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

import { DataCollectionStatus } from './DataCollectionStatus';
import { stockService } from '../services/stockService';
import { TRACKED_STOCKS } from '../types';

vi.mock('../services/stockService', () => ({
  stockService: {
    checkHealth: vi.fn(),
    getGapSummary: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// estimatedTradingDays = floor((total1hCandles / symbolsWith1h) / 6.5),
// so N trading days across all tracked symbols is N * 6.5 * 15 hourly
// candles.
function mockStats(tradingDays: number): void {
  const symbols = [...TRACKED_STOCKS];
  vi.mocked(stockService.checkHealth).mockResolvedValue({
    finnhubConfigured: true,
    cacheStats: { keys: 0 },
    dataStats: {
      total1mCandles: tradingDays * 390 * symbols.length,
      total1hCandles: tradingDays * 6.5 * symbols.length,
      total1dCandles: tradingDays * symbols.length,
      symbols,
      symbols1h: symbols,
      symbols1d: symbols,
    },
  });
  vi.mocked(stockService.getGapSummary).mockResolvedValue({
    totalSymbols: symbols.length,
    symbolsWithGaps: 0,
    totalGaps: 0,
    largestGapMinutes: 0,
    averageCoveragePercent: 100,
    worstSymbols: [],
  });
}

describe('DataCollectionStatus milestones', () => {
  it('shows the 1 Yr milestone as in progress at ~170 trading days, not all views ready', async () => {
    // Stored history reaches back to about April 2026: by December 2026
    // the 6M view is full (~170 trading days) but the 1Y view needs 252,
    // so the bar must sit in its final stage instead of claiming every
    // view is available at 6 months.
    mockStats(170);

    const { container } = render(<DataCollectionStatus />);

    expect(await screen.findByText('Building 1Y charts...')).toBeTruthy();
    expect(container.textContent).toContain(
      '170 of 252 trading days collected. The full 1Y view needs 252 trading days',
    );
    expect(screen.getByText('1 Yr')).toBeTruthy();
    expect(screen.getByText('6 Mo')).toBeTruthy();
    expect(container.textContent).toContain(
      '6M view is now available! The 1Y view shows available data and fills in as history grows to 252 trading days.',
    );
    expect(container.textContent).not.toContain('All charts ready');
    expect(container.textContent).not.toContain('All time range views are available');

    // Progress is in the final (sixth) stage but short of 100%.
    const bar = container.querySelector<HTMLElement>('div[style*="width"]');
    const width = Number.parseFloat(bar?.style.width ?? '0');
    expect(width).toBeGreaterThan(500 / 6);
    expect(width).toBeLessThan(100);
  });

  it('reports all views available once 252 trading days are stored', async () => {
    mockStats(252);

    const { container } = render(<DataCollectionStatus />);

    expect(await screen.findByText('All charts ready')).toBeTruthy();
    expect(container.textContent).toContain(
      'All views (1D, 7D, 30D, 3M, 6M, 1Y) available.',
    );
    expect(container.textContent).toContain(
      'All time range views are available: 1D (today), 7D (week), 30D (month), 3M, 6M and 1Y (daily bars).',
    );

    const bar = container.querySelector<HTMLElement>('div[style*="width"]');
    expect(bar?.style.width).toBe('100%');
  });
});
