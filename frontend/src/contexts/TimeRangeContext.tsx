import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from 'react';

import { stockService } from '../services/stockService';
import { TRACKED_STOCKS } from '../types';
import { useMarketStatus } from './MarketStatusContext';
import { logger } from '../utils/logger';
import { getDataAvailabilityWarning, REQUIRED_TRADING_DAYS } from '../utils/timeRange';

import type { TimeRange, HistoricalDataCache, SymbolHistoryState } from '../types';
import type { ReactNode } from 'react';

interface DataAvailabilityInfo {
  availableTradingDays: number;
  hasEnoughDataFor7D: boolean;
  hasEnoughDataFor30D: boolean;
  hasEnoughDataFor3M: boolean;
  hasEnoughDataFor6M: boolean;
  hasEnoughDataFor1Y: boolean;
  warning: string | null;
}

export interface FetchHistoryOptions {
  /**
   * Bypass the freshness cache and always hit the network. Refresh paths
   * (auto-refresh interval, visibility regain, WebSocket updates, manual
   * refresh buttons) pass this; range-change callers don't, so switching
   * back to a recently viewed range renders from cache instantly.
   */
  force?: boolean;
}

interface TimeRangeContextType {
  timeRange: TimeRange;
  setTimeRange: (_range: TimeRange) => void;
  historicalData: HistoricalDataCache;
  fetchHistory: (_symbol: string, _options?: FetchHistoryOptions) => Promise<void>;
  fetchAllHistory: (_symbols: string[], _options?: FetchHistoryOptions) => Promise<void>;
  getSymbolData: (_symbol: string) => SymbolHistoryState | undefined;
  isLoading: boolean;
  error: string | null;
  refreshData: () => Promise<void>;
  isLive: boolean;
  dataAvailability: DataAvailabilityInfo;
}

const TimeRangeContext = createContext<TimeRangeContextType | undefined>(undefined);

/**
 * How long a fetched symbol+range counts as fresh. Within this window a
 * non-forced fetchHistory serves the cached candles with no network and
 * no loading state, so toggling 30d -> 7d -> 30d is instant. The trade:
 * the newest bar can be up to this old on a switch-back (the 1d
 * auto-refresh cadence is already 60s, so this is no staler than the
 * live view ever is). Refresh paths pass { force: true } and never see
 * the cache.
 */
export const HISTORY_CACHE_TTL_MS = 60_000;

/**
 * Symbols the auto-refresh interval (and the visibility-regain refresh)
 * covers: every tracked stock, owned here. This used to be state set as
 * a side effect of fetchAllHistory, so whichever of the dashboard's
 * five StockGrids fetched last decided the set — on 1d that is the Tech
 * Giants grid, and the interval only ever refreshed AMZN/AAPL/TSLA
 * (issue #50). Deriving it from TRACKED_STOCKS makes the refresh set
 * independent of grid mount/call order.
 */
const AUTO_REFRESH_SYMBOLS: string[] = [...TRACKED_STOCKS];

interface TimeRangeProviderProps {
  children: ReactNode;
  historicalUpdates?: Map<string, number>; // Map of symbol -> timestamp of last update
}

export function TimeRangeProvider({ children, historicalUpdates }: TimeRangeProviderProps) {
  const { isMarketOpen } = useMarketStatus();
  const [timeRange, setTimeRangeState] = useState<TimeRange>('1d');
  const [historicalData, setHistoricalData] = useState<HistoricalDataCache>({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataAvailability, setDataAvailability] = useState<DataAvailabilityInfo>({
    availableTradingDays: 0,
    hasEnoughDataFor7D: false,
    hasEnoughDataFor30D: false,
    hasEnoughDataFor3M: false,
    hasEnoughDataFor6M: false,
    hasEnoughDataFor1Y: false,
    warning: null,
  });

  const isLive = timeRange === '1d';

  // In-flight history requests, keyed by `${symbol}:${range}`. The
  // dashboard mounts five StockGrids (All Stocks + one per category) and
  // CategoryPerformance, and every one of them calls fetchAllHistory on a
  // range change — without dedupe that fired 45 history requests for 15
  // symbols. Concurrent callers for the same symbol+range share one
  // request (and one loading/completion state update) instead.
  const inFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  // When each symbol+range last fetched successfully, for the freshness
  // cache. Written synchronously on success (deleted on error) so the
  // check never depends on state having re-rendered yet.
  const lastFetchedRef = useRef<Map<string, number>>(new Map());

  // Fetch data stats - only gets trading days, warning is calculated on demand
  const fetchDataStats = useCallback(async () => {
    try {
      const health = await stockService.checkHealth();
      if (health && 'dataStats' in health) {
        const stats = health.dataStats as {
          total1hCandles: number;
          symbols1h: string[];
        };

        // Filter to only tracked symbols (consistent with DataCollectionStatus)
        const trackedSymbolsSet = new Set(TRACKED_STOCKS);
        const symbolsWith1h = stats.symbols1h?.filter((s) =>
          trackedSymbolsSet.has(s as typeof TRACKED_STOCKS[number]),
        ).length || 0;

        // Calculate trading days from 1h candles (consistent with DataCollectionStatus)
        const tradingDays = (stats.total1hCandles > 0 && symbolsWith1h > 0)
          ? Math.floor((stats.total1hCandles / symbolsWith1h) / 6.5)
          : 0;

        setDataAvailability((prev) => ({
          ...prev,
          availableTradingDays: tradingDays,
          hasEnoughDataFor7D: tradingDays >= REQUIRED_TRADING_DAYS['7d'],
          hasEnoughDataFor30D: tradingDays >= REQUIRED_TRADING_DAYS['30d'],
          hasEnoughDataFor3M: tradingDays >= REQUIRED_TRADING_DAYS['90d'],
          hasEnoughDataFor6M: tradingDays >= REQUIRED_TRADING_DAYS['180d'],
          hasEnoughDataFor1Y: tradingDays >= REQUIRED_TRADING_DAYS['365d'],
        }));
      }
    } catch (err) {
      logger.error('[TimeRange] Failed to fetch data stats:', err);
    }
  }, []);

  // Initial fetch and periodic refresh of data stats
  useEffect(() => {
    fetchDataStats();
    const interval = setInterval(fetchDataStats, 30000); // Refresh every 30 seconds
    return () => { clearInterval(interval); };
  }, [fetchDataStats]);

  const setTimeRange = useCallback((range: TimeRange) => {
    setTimeRangeState(range);
    // Clear error when changing range
    setError(null);
  }, []);

  const isFresh = useCallback((symbol: string, range: TimeRange): boolean => {
    const lastFetched = lastFetchedRef.current.get(`${symbol}:${range}`);
    return lastFetched !== undefined && Date.now() - lastFetched < HISTORY_CACHE_TTL_MS;
  }, []);

  const fetchHistory = useCallback((symbol: string, options?: FetchHistoryOptions): Promise<void> => {
    const range = timeRange;
    const key = `${symbol}:${range}`;

    // Fresh cache: render what's already there — no network, and no
    // loading state, so cards don't flash skeletons on a switch-back.
    if (!options?.force && isFresh(symbol, range)) {
      return Promise.resolve();
    }

    // Already fetching this symbol+range: share the request. This holds
    // for forced callers too — the in-flight response is by definition
    // as fresh as a new request would be.
    const inFlight = inFlightRef.current.get(key);
    if (inFlight) {
      return inFlight;
    }

    const request = (async () => {
      try {
        setHistoricalData((prev) => ({
          ...prev,
          [symbol]: {
            ...prev[symbol],
            [range]: {
              candles: prev[symbol]?.[range]?.candles || [],
              splitsApplied: prev[symbol]?.[range]?.splitsApplied ?? [],
              loading: true,
              error: null,
              lastUpdated: Date.now(),
            },
          },
        }));

        const data = await stockService.getHistory(symbol, range);
        lastFetchedRef.current.set(key, Date.now());

        setHistoricalData((prev) => ({
          ...prev,
          [symbol]: {
            ...prev[symbol],
            [range]: {
              candles: data.candles,
              splitsApplied: data.splitsApplied ?? [],
              loading: false,
              error: null,
              lastUpdated: Date.now(),
            },
          },
        }));
      } catch (err) {
        // Failures are never cached: the next caller retries the network.
        lastFetchedRef.current.delete(key);
        const errorMessage = err instanceof Error ? err.message : 'Failed to fetch history';
        setHistoricalData((prev) => ({
          ...prev,
          [symbol]: {
            ...prev[symbol],
            [range]: {
              candles: prev[symbol]?.[range]?.candles || [],
              splitsApplied: prev[symbol]?.[range]?.splitsApplied ?? [],
              loading: false,
              error: errorMessage,
              lastUpdated: Date.now(),
            },
          },
        }));
      } finally {
        inFlightRef.current.delete(key);
      }
    })();

    inFlightRef.current.set(key, request);
    return request;
  }, [timeRange, isFresh]);

  const fetchAllHistory = useCallback(async (symbolsToFetch: string[], options?: FetchHistoryOptions) => {
    // Only show the loading state if something will actually hit the
    // network; an all-cache-hit switch-back shouldn't flash a spinner.
    const willFetch = options?.force
      || symbolsToFetch.some((symbol) => !isFresh(symbol, timeRange)
        && !inFlightRef.current.has(`${symbol}:${timeRange}`));
    if (willFetch) {
      setIsLoading(true);
    }
    setError(null);

    try {
      const promises = symbolsToFetch.map((symbol) => fetchHistory(symbol, options));
      await Promise.allSettled(promises);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch historical data');
    } finally {
      if (willFetch) {
        setIsLoading(false);
      }
    }
  }, [fetchHistory, isFresh, timeRange]);

  // Smart auto-refresh based on market hours. 1d only: longer ranges
  // are historical, and switching back to 1d refetches via the grids.
  //
  // Deliberately NOT force-fetched: the 60s freshness cache arbitrates.
  // During market hours the WebSocket historicalUpdate path already
  // force-refetches each symbol roughly once a minute and stamps the
  // same lastFetched timestamp, so a non-forced tick is a zero-cost
  // safety net for symbols that path missed (WS gaps are not replayed
  // on reconnect, no-trade symbols may not broadcast) — those are older
  // than the TTL at the next tick and fetch normally. Worst-case heal
  // latency after a client-side WS gap is ~60-120s, vs 60s for a forced
  // tick, at roughly half the steady-state traffic (~15 vs ~30 own-
  // backend history requests/min/client). Market closed, the 5min tick
  // always exceeds the TTL, so it fetches exactly as a forced tick
  // would (catches hourly continuous-aggregate updates and flushes).
  useEffect(() => {
    if (timeRange !== '1d') { return; }

    // Market open: check every 60s to match background collector.
    // Market closed: every 5 minutes (for stale data detection);
    // continuous aggregates update hourly, so this catches new data.
    const intervalMs = isMarketOpen ? 60000 : 5 * 60 * 1000;
    logger.info(`[TimeRange] Market ${isMarketOpen ? 'open' : 'closed'} - refreshing every ${isMarketOpen ? '60s' : '5min'}`);
    const interval = setInterval(() => {
      fetchAllHistory(AUTO_REFRESH_SYMBOLS);
    }, intervalMs);

    return () => { clearInterval(interval); };
  }, [timeRange, fetchAllHistory, isMarketOpen]);

  // Auto-refresh when window regains focus (after dev break, tab switch, etc.)
  useEffect(() => {
    if (timeRange === '1d') {
      const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          // Check if data is stale (older than 5 minutes)
          const now = Date.now();
          const staleThreshold = 5 * 60 * 1000; // 5 minutes

          const hasStaleData = AUTO_REFRESH_SYMBOLS.some((symbol) => {
            const lastUpdated = historicalData[symbol]?.[timeRange]?.lastUpdated;
            return !lastUpdated || (now - lastUpdated) > staleThreshold;
          });

          if (hasStaleData) {
            logger.info('[TimeRange] Window visible with stale data, refreshing...');
            fetchAllHistory(AUTO_REFRESH_SYMBOLS, { force: true });
          }
        }
      };

      document.addEventListener('visibilitychange', handleVisibilityChange);
      return () => { document.removeEventListener('visibilitychange', handleVisibilityChange); };
    }
  }, [timeRange, fetchAllHistory, historicalData]);

  // External refresh for updated symbols (from WebSocket historical updates)
  // Process ALL symbols that have been updated, not just the last one
  const processedUpdates = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!historicalUpdates || timeRange !== '1d') { return; }

    // Find symbols that haven't been processed yet
    const symbolsToUpdate: string[] = [];
    historicalUpdates.forEach((timestamp, symbol) => {
      const key = `${symbol}-${timestamp}`;
      if (!processedUpdates.current.has(key)) {
        processedUpdates.current.add(key);
        symbolsToUpdate.push(symbol);
      }
    });

    // Clean up old entries (keep only last 50 to prevent memory leak)
    if (processedUpdates.current.size > 100) {
      const entries = Array.from(processedUpdates.current);
      processedUpdates.current = new Set(entries.slice(-50));
    }

    // Refresh all updated symbols
    if (symbolsToUpdate.length > 0) {
      logger.info(`[TimeRange] Refreshing ${symbolsToUpdate.length} updated symbols: ${symbolsToUpdate.join(', ')}`);
      symbolsToUpdate.forEach((symbol) => { fetchHistory(symbol, { force: true }); });
    }
  }, [historicalUpdates, timeRange, fetchHistory]);

  const getSymbolData = useCallback((symbol: string): SymbolHistoryState | undefined => {
    return historicalData[symbol]?.[timeRange];
  }, [historicalData, timeRange]);

  const refreshData = useCallback(async () => {
    const symbols = Object.keys(historicalData);
    if (symbols.length > 0) {
      await fetchAllHistory(symbols, { force: true });
    }
  }, [fetchAllHistory, historicalData]);

  // Warning when stored history is shorter than the selected range; the
  // chart still shows whatever data exists (see utils/timeRange).
  const getDataWarning = useCallback(
    (): string | null => getDataAvailabilityWarning(timeRange, dataAvailability.availableTradingDays),
    [timeRange, dataAvailability.availableTradingDays],
  );

  // Memoised so provider re-renders that change nothing consumers read
  // (e.g. the 30s data-stats poll landing identical numbers) don't
  // re-render every card on the dashboard.
  const value = useMemo<TimeRangeContextType>(() => ({
    timeRange,
    setTimeRange,
    historicalData,
    fetchHistory,
    fetchAllHistory,
    getSymbolData,
    isLoading,
    error,
    refreshData,
    isLive,
    dataAvailability: {
      ...dataAvailability,
      warning: getDataWarning(),
    },
  }), [
    timeRange, setTimeRange, historicalData, fetchHistory, fetchAllHistory,
    getSymbolData, isLoading, error, refreshData, isLive, dataAvailability,
    getDataWarning,
  ]);

  return (
    <TimeRangeContext.Provider value={value}>
      {children}
    </TimeRangeContext.Provider>
  );
}

export function useTimeRange() {
  const context = useContext(TimeRangeContext);
  if (context === undefined) {
    throw new Error('useTimeRange must be used within a TimeRangeProvider');
  }
  return context;
}
