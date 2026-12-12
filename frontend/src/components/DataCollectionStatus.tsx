import { AlertTriangle, Database } from 'lucide-react';
import { useEffect, useState } from 'react';

import { stockService } from '../services/stockService';
import { TRACKED_STOCKS, STOCK_COUNTRIES, type GapSummary } from '../types';
import { FlagIcon } from './FlagIcon';
import { Tooltip } from './Tooltip';
import { logger } from '../utils/logger';
import { REQUIRED_TRADING_DAYS } from '../utils/timeRange';

interface DataStats {
  total1mCandles: number;
  total1hCandles: number;
  total1dCandles: number;
  symbols: string[];
  symbols1h?: string[];
  symbols1d?: string[];
}

export function DataCollectionStatus() {
  const [stats, setStats] = useState<DataStats | null>(null);
  const [gapSummary, setGapSummary] = useState<GapSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchStats = async () => {
      try {
        const health = await stockService.checkHealth();
        // The health endpoint now returns extended stats
        if (health && 'dataStats' in health) {
          setStats((health as any).dataStats);
        }
        setLoading(false);
      } catch (_err) {
        setError('Failed to load stats');
        setLoading(false);
      }
    };

    const fetchGaps = async () => {
      try {
        const summary = await stockService.getGapSummary('1d', 3);
        setGapSummary(summary);
      } catch (_err) {
        // Silently fail - gap detection is supplemental
        logger.info('[DataCollection] Gap summary unavailable');
      }
    };

    fetchStats();
    fetchGaps();

    // Refresh every 30 seconds
    const statsInterval = setInterval(fetchStats, 30000);
    const gapsInterval = setInterval(fetchGaps, 60000);

    return () => {
      clearInterval(statsInterval);
      clearInterval(gapsInterval);
    };
  }, []);

  if (loading) {
    return (
      <div className="bg-dark-800 border border-dark-700 rounded-lg p-4 animate-pulse">
        <div className="h-4 bg-dark-700 rounded-sm w-1/2 mb-2"></div>
        <div className="h-3 bg-dark-700 rounded-sm w-1/3"></div>
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div className="bg-dark-800 border border-dark-700 rounded-lg p-4">
        <p className="text-sm text-gray-500">Collection status unavailable</p>
      </div>
    );
  }

  // Check data availability for different resolutions
  const totalCandles1m = stats.total1mCandles;
  const totalCandles1h = stats.total1hCandles;
  const totalCandles1d = stats.total1dCandles;

  // Filter to only count symbols that are currently being tracked
  const trackedSymbolsSet = new Set(TRACKED_STOCKS);
  const symbolsWith1mData = stats.symbols?.filter((s) => trackedSymbolsSet.has(s as typeof TRACKED_STOCKS[number])).length || 0;
  const symbolsWith1hData = stats.symbols1h?.filter((s) => trackedSymbolsSet.has(s as typeof TRACKED_STOCKS[number])).length || 0;
  const symbolsWith1dData = stats.symbols1d?.filter((s) => trackedSymbolsSet.has(s as typeof TRACKED_STOCKS[number])).length || 0;

  const has1mData = totalCandles1m > 0;
  const has1hData = totalCandles1h > 0;
  const has1dData = totalCandles1d > 0;

  // Charts need 1h data for 1D view and 1d data for longer views
  const chartsReady = has1hData && symbolsWith1hData > 0;

  // Calculate estimated trading days based on 1h aggregate candles
  // This is more accurate and stable than 1m-based calculation because:
  // 1. New symbols without 1h data don't affect the count until they have enough data
  // 2. Untracked symbols are excluded (symbolsWith1hData is filtered to tracked symbols)
  // 3. 1h aggregates represent "chart-ready" hours, not raw collection time
  const estimatedTradingDays = (totalCandles1h > 0 && symbolsWith1hData > 0)
    ? Math.floor((totalCandles1h / symbolsWith1hData) / 6.5)
    : 0;

  // Define milestones for data collection progress, one per time range.
  // The 3M/6M/1Y windows are 90/180/365 calendar days, holding roughly
  // 63/126/252 trading sessions (REQUIRED_TRADING_DAYS), so those are
  // the unlocks. Seven labels across the bar (Data → 1 Yr); the long
  // ranges use the toggle shorthand so they stay readable at this size.
  type Milestone = {
    label: string;
    completed: boolean;
    inProgress: boolean;
    progressPercent: number;
    description: string;
  };

  const milestones: Milestone[] = [
    {
      label: 'Data',
      completed: has1mData,
      inProgress: !has1mData,
      progressPercent: 0,
      description: 'Collecting 1-minute price ticks',
    },
    {
      label: 'Today',
      completed: chartsReady,
      inProgress: has1mData && !chartsReady,
      progressPercent: 100 / 6,
      description: '1-hour charts ready for current day',
    },
    {
      label: '7 Days',
      completed: chartsReady && estimatedTradingDays >= REQUIRED_TRADING_DAYS['7d'],
      inProgress: chartsReady && estimatedTradingDays < REQUIRED_TRADING_DAYS['7d'],
      progressPercent: 200 / 6,
      description: '7 trading days for 7D view',
    },
    {
      label: '30 Days',
      completed: has1dData && estimatedTradingDays >= REQUIRED_TRADING_DAYS['30d'],
      inProgress: chartsReady
        && estimatedTradingDays >= REQUIRED_TRADING_DAYS['7d']
        && estimatedTradingDays < REQUIRED_TRADING_DAYS['30d'],
      progressPercent: 300 / 6,
      description: '30 trading days for 30D view',
    },
    {
      label: '3 Mo',
      completed: estimatedTradingDays >= REQUIRED_TRADING_DAYS['90d'],
      inProgress: estimatedTradingDays >= REQUIRED_TRADING_DAYS['30d']
        && estimatedTradingDays < REQUIRED_TRADING_DAYS['90d'],
      progressPercent: 400 / 6,
      description: `${REQUIRED_TRADING_DAYS['90d']} trading days for the full 3M view`,
    },
    {
      label: '6 Mo',
      completed: estimatedTradingDays >= REQUIRED_TRADING_DAYS['180d'],
      inProgress: estimatedTradingDays >= REQUIRED_TRADING_DAYS['90d']
        && estimatedTradingDays < REQUIRED_TRADING_DAYS['180d'],
      progressPercent: 500 / 6,
      description: `${REQUIRED_TRADING_DAYS['180d']} trading days for the full 6M view`,
    },
    {
      label: '1 Yr',
      completed: estimatedTradingDays >= REQUIRED_TRADING_DAYS['365d'],
      inProgress: estimatedTradingDays >= REQUIRED_TRADING_DAYS['180d']
        && estimatedTradingDays < REQUIRED_TRADING_DAYS['365d'],
      progressPercent: 100,
      description: `${REQUIRED_TRADING_DAYS['365d']} trading days for the full 1Y view`,
    },
  ];

  // Progress fills between the milestone positions above (six equal
  // stages), interpolating within each stage by trading days collected.
  // The bar only reaches 100% at the 1Y threshold (252 trading days) —
  // at 6 months of history it sits in the final stage, not complete.
  const stageWidth = 100 / 6;
  let progress: number;

  if (!has1mData) {
    progress = 5;
  } else if (!chartsReady) {
    progress = 12;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['7d']) {
    progress = stageWidth + (estimatedTradingDays / REQUIRED_TRADING_DAYS['7d']) * stageWidth;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['30d']) {
    const stageDays = REQUIRED_TRADING_DAYS['30d'] - REQUIRED_TRADING_DAYS['7d'];
    progress = 2 * stageWidth + ((estimatedTradingDays - REQUIRED_TRADING_DAYS['7d']) / stageDays) * stageWidth;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['90d']) {
    const stageDays = REQUIRED_TRADING_DAYS['90d'] - REQUIRED_TRADING_DAYS['30d'];
    progress = 3 * stageWidth + ((estimatedTradingDays - REQUIRED_TRADING_DAYS['30d']) / stageDays) * stageWidth;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['180d']) {
    const stageDays = REQUIRED_TRADING_DAYS['180d'] - REQUIRED_TRADING_DAYS['90d'];
    progress = 4 * stageWidth + ((estimatedTradingDays - REQUIRED_TRADING_DAYS['90d']) / stageDays) * stageWidth;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['365d']) {
    const stageDays = REQUIRED_TRADING_DAYS['365d'] - REQUIRED_TRADING_DAYS['180d'];
    progress = 5 * stageWidth + ((estimatedTradingDays - REQUIRED_TRADING_DAYS['180d']) / stageDays) * stageWidth;
  } else {
    progress = 100;
  }

  // Status text based on current stage - clear and actionable
  let status: string;
  let statusColor: string;
  let statusDetail: string;

  if (!has1mData) {
    status = 'Waiting for market data...';
    statusColor = 'text-gray-400';
    statusDetail = 'Collection starts when markets open (9:30 AM ET)';
  } else if (!chartsReady) {
    status = 'Preparing charts...';
    statusColor = 'text-yellow-400';
    statusDetail = `Processing ${totalCandles1m.toLocaleString()} price points into hourly charts`;
  } else if (estimatedTradingDays < 2) {
    status = '1D charts ready';
    statusColor = 'text-neon-blue';
    statusDetail = `Showing today's ${symbolsWith1hData} stocks. Collecting more days for 7D view...`;
  } else if (estimatedTradingDays < 7) {
    status = 'Building 7D charts...';
    statusColor = 'text-neon-blue';
    statusDetail = `${estimatedTradingDays} of 7 trading days collected. 7D view unlocks at 7 trading days.`;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['30d']) {
    status = 'Building 30D charts...';
    statusColor = 'text-neon-green';
    statusDetail = `${estimatedTradingDays} of ${REQUIRED_TRADING_DAYS['30d']} trading days collected. 30D view unlocks at ${REQUIRED_TRADING_DAYS['30d']} trading days.`;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['90d']) {
    status = 'Building 3M charts...';
    statusColor = 'text-neon-green';
    statusDetail = `${estimatedTradingDays} of ${REQUIRED_TRADING_DAYS['90d']} trading days collected. The full 3M view needs ${REQUIRED_TRADING_DAYS['90d']} trading days; it shows available data meanwhile.`;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['180d']) {
    status = 'Building 6M charts...';
    statusColor = 'text-neon-green';
    statusDetail = `${estimatedTradingDays} of ${REQUIRED_TRADING_DAYS['180d']} trading days collected. The full 6M view needs ${REQUIRED_TRADING_DAYS['180d']} trading days; it shows available data meanwhile.`;
  } else if (estimatedTradingDays < REQUIRED_TRADING_DAYS['365d']) {
    status = 'Building 1Y charts...';
    statusColor = 'text-neon-green';
    statusDetail = `${estimatedTradingDays} of ${REQUIRED_TRADING_DAYS['365d']} trading days collected. The full 1Y view needs ${REQUIRED_TRADING_DAYS['365d']} trading days; it shows available data meanwhile.`;
  } else {
    status = 'All charts ready';
    statusColor = 'text-neon-green';
    statusDetail = `${estimatedTradingDays}+ trading days of history. All views (1D, 7D, 30D, 3M, 6M, 1Y) available.`;
  }

  return (
    <div className="bg-dark-800 border border-dark-700 rounded-lg p-4">
      <div className="flex items-center justify-between mb-3">
        <Tooltip content="Shows data collection progress from Finnhub API. Collects 1-minute ticks during market hours and aggregates into hourly/daily candles for charts." position="right">
          <div className="flex items-center gap-2 cursor-help">
            <Database className="w-4 h-4 text-neon-blue" />
            <span className="text-sm font-medium text-white">Data Collection</span>
          </div>
        </Tooltip>
        <Tooltip content={statusDetail} position="left">
          <span className={`text-xs font-medium cursor-help ${statusColor}`}>
            {status}
          </span>
        </Tooltip>
      </div>

      {/* Status detail */}
      {statusDetail && (
        <p className="text-xs text-gray-400 mt-1 mb-2">{statusDetail}</p>
      )}

      {/* Progress bar with milestones */}
      <div className="mb-3">
        <div className="flex justify-between text-[10px] mb-1">
          {milestones.map((milestone) => {
            // Completed = green, In Progress = blue/active, Future = gray
            const labelClass = milestone.completed
              ? 'text-neon-green cursor-help' // Completed
              : milestone.inProgress
                ? 'text-neon-blue font-medium cursor-help' // Currently in progress
                : 'text-gray-600 cursor-help'; // Future/not reached
            return (
              <Tooltip key={milestone.label} content={milestone.description} position="top">
                <span className={labelClass}>
                  {milestone.label}
                </span>
              </Tooltip>
            );
          })}
        </div>
        <Tooltip content={`${Math.round(progress)}% complete - ${estimatedTradingDays} trading days collected`} position="bottom" fullWidth>
          <div className="w-full bg-dark-600 rounded-full h-2 cursor-help border border-dark-500/50">
            <div
              className={`h-2 rounded-full transition-all duration-500 ${
                progress === 100 ? 'bg-neon-green' : progress === 0 ? 'bg-gray-500' : 'bg-neon-blue'
              }`}
              style={{ width: `${progress}%` }}
            >
            </div>
          </div>
        </Tooltip>
      </div>

      {/* Stats by resolution */}
      <div className="flex flex-row gap-2 text-sm mb-3">
        <Tooltip content="Raw 1-minute price ticks collected from Finnhub API. Used for real-time quotes and processed into hourly candles for charts." position="top">
          <div className={`flex flex-col p-2 rounded-sm cursor-help border min-w-[100px] ${has1mData ? 'bg-dark-700/50 border-dark-600' : 'bg-dark-800/30 border-dark-700'}`}>
            <span className="text-xs text-gray-500">1-Minute Points</span>
            <span className={`font-mono font-medium ${has1mData ? 'text-white' : 'text-gray-600'}`}>
              {totalCandles1m.toLocaleString()}
            </span>
            <span className="text-[10px] text-gray-500">{symbolsWith1mData} symbols</span>
          </div>
        </Tooltip>
        <Tooltip content="1-hour OHLC candles processed from minute data by TimescaleDB continuous aggregates. Used for intraday charts." position="top">
          <div className={`flex flex-col p-2 rounded-sm cursor-help border min-w-[100px] ${has1hData ? 'bg-dark-700/50 border-dark-600' : 'bg-dark-800/30 border-dark-700'}`}>
            <span className="text-xs text-gray-500">Hourly Candles</span>
            <span className={`font-mono font-medium ${has1hData ? 'text-neon-blue' : 'text-gray-600'}`}>
              {totalCandles1h.toLocaleString()}
            </span>
            <span className="text-[10px] text-gray-500">{symbolsWith1hData} symbols</span>
          </div>
        </Tooltip>
        <Tooltip content="Daily OHLC candles aggregated from hourly data. Used for trading day calculations; the 3M, 6M and 1Y views chart daily bars built from hourly candles." position="top">
          <div className={`flex flex-col p-2 rounded-sm cursor-help border min-w-[100px] ${has1dData ? 'bg-dark-700/50 border-dark-600' : 'bg-dark-800/30 border-dark-700'}`}>
            <span className="text-xs text-gray-500">Daily Candles</span>
            <span className={`font-mono font-medium ${has1dData ? 'text-neon-green' : 'text-gray-600'}`}>
              {totalCandles1d.toLocaleString()}
            </span>
            <span className="text-[10px] text-gray-500">{symbolsWith1dData} symbols</span>
          </div>
        </Tooltip>
      </div>

      {/* Gap detection warning */}
      {gapSummary && gapSummary.symbolsWithGaps > 0 && (
        <div className="mb-3">
          <Tooltip
            content={`Detected ${gapSummary.totalGaps} data gap(s) across ${gapSummary.symbolsWithGaps} symbol(s). Largest gap: ${gapSummary.largestGapMinutes} minutes. Average coverage: ${gapSummary.averageCoveragePercent}%. Affected: ${gapSummary.worstSymbols.join(', ')}`}
            position="bottom"
            fullWidth
          >
            <div className="flex items-center gap-2 py-2 px-3 bg-yellow-500/10 border border-yellow-500/30 rounded-sm cursor-help">
              <AlertTriangle className="w-4 h-4 text-yellow-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs text-yellow-300 font-medium">
                  {gapSummary.symbolsWithGaps} symbol{gapSummary.symbolsWithGaps === 1 ? '' : 's'} with data gaps
                </p>
                <p className="text-[10px] text-yellow-400/80">
                  Largest gap: {gapSummary.largestGapMinutes} min • Coverage: {gapSummary.averageCoveragePercent}%
                </p>
              </div>
            </div>
          </Tooltip>
        </div>
      )}

      {/* No data warning */}
      {totalCandles1m === 0 && (
        <div className="mt-3 py-2 px-3 bg-dark-700/50 border border-dark-600 rounded-sm text-xs text-gray-400">
          📊 Data collection is initializing. Historical charts will populate as market data is collected over time.
          Chart data requires either: (1) Time for auto-collection to build up candles, or (2) ENABLE_HISTORICAL_FETCH=true with paid Finnhub tier.
        </div>
      )}

      {/* Processing warning */}
      {totalCandles1m > 0 && totalCandles1h === 0 && (
        <div className="mt-3 py-2 px-3 bg-dark-700/50 border border-dark-600 rounded-sm text-xs text-gray-400">
          ⏳ 1-minute data is being collected but 1-hour chart data is still processing.
          Continuous aggregates refresh every hour. Charts will appear once processing completes.
        </div>
      )}

      {/* Symbol indicators - All tracked symbols */}
      <div className="mt-3 pt-3 border-t border-dark-700">
        <p className="text-xs text-gray-500 mb-2">
          Tracking
          {' '}
          {TRACKED_STOCKS.length}
          {' '}
          AI stocks
          {chartsReady && (
            <span className="ml-2 text-neon-green">
              ({symbolsWith1hData}/{TRACKED_STOCKS.length} with charts)
            </span>
          )}
        </p>
        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
          {[...TRACKED_STOCKS].sort().map((symbol) => {
            const has1m = stats.symbols?.includes(symbol);
            const has1h = stats.symbols1h?.includes(symbol);
            // Show different colors based on what's available
            const symbolStatus = has1h
              ? 'chart-ready'
              : has1m
                ? 'data-only'
                : 'waiting';

            const tooltipContent = symbolStatus === 'chart-ready'
              ? `${symbol}: Chart-ready with hourly candles. ${STOCK_COUNTRIES[symbol]?.country || ''}`
              : symbolStatus === 'data-only'
                ? `${symbol}: Raw data collected, processing into hourly candles. ${STOCK_COUNTRIES[symbol]?.country || ''}`
                : `${symbol}: Waiting for first data collection. ${STOCK_COUNTRIES[symbol]?.country || ''}`;

            return (
              <Tooltip key={symbol} content={tooltipContent} position="top">
                <span
                  className={`text-xs px-2 py-1 rounded-sm flex items-center gap-1 cursor-help ${
                    symbolStatus === 'chart-ready'
                      ? 'bg-neon-green/20 text-neon-green border border-neon-green/30'
                      : symbolStatus === 'data-only'
                        ? 'bg-neon-blue/20 text-neon-blue border border-neon-blue/30'
                        : 'bg-dark-700 text-gray-500 border border-dark-600'
                  }`}
                >
                  <FlagIcon
                    countryCode={STOCK_COUNTRIES[symbol]?.countryCode || 'us'}
                    size="sm"
                  />
                  <span className="font-medium">{symbol}</span>
                  {has1dData && estimatedTradingDays >= 7 && <span className="text-[8px]">7D</span>}
                </span>
              </Tooltip>
            );
          })}
        </div>
        {(() => {
          const symbolsWith1m = stats.symbols || [];
          const symbolsWith1h = stats.symbols1h || [];
          const waitingSymbols = TRACKED_STOCKS.filter((s) => !symbolsWith1m.includes(s));
          const processingSymbols = TRACKED_STOCKS.filter((s) =>
            symbolsWith1m.includes(s) && !symbolsWith1h.includes(s),
          );
          const waitingCount = waitingSymbols.length;
          const processingCount = processingSymbols.length;

          if (waitingCount > 0 || processingCount > 0) {
            return (
              <div className="text-xs text-gray-500 mt-2 space-y-1">
                {waitingCount > 0 && (
                  <p>{waitingCount} symbol{waitingCount === 1 ? '' : 's'} waiting for first data...</p>
                )}
                {processingCount > 0 && (
                  <p className="text-neon-blue">{processingCount} symbol{processingCount === 1 ? '' : 's'} processing for charts...</p>
                )}
              </div>
            );
          }
          return null;
        })()}
      </div>

      {/* Help text - explains current stage in plain language */}
      <div className="mt-3 pt-3 border-t border-dark-700">
        <p className="text-xs text-gray-500">
          {!has1mData && (
            'Markets are closed or data collection is starting. Charts will appear when trading begins.'
          )}
          {has1mData && !chartsReady && (
            'Raw price data is being processed into hourly chart candles. This happens automatically every hour.'
          )}
          {chartsReady && estimatedTradingDays < 2 && (
            '1D view shows intraday charts for current trading day. Come back tomorrow to compare days.'
          )}
          {chartsReady && estimatedTradingDays >= 2 && estimatedTradingDays < 7 && (
            `You can view ${estimatedTradingDays} trading days of history. Keep collecting to unlock 7D view (shows week trends).`
          )}
          {chartsReady && estimatedTradingDays >= 7 && estimatedTradingDays < REQUIRED_TRADING_DAYS['30d'] && (
            `7D view is now available! Keep collecting to unlock 30D view (shows monthly trends). Currently at ${estimatedTradingDays} trading days.`
          )}
          {chartsReady && estimatedTradingDays >= REQUIRED_TRADING_DAYS['30d'] && estimatedTradingDays < REQUIRED_TRADING_DAYS['180d'] && (
            `30D view is now available! The 3M, 6M and 1Y views show available data and fill in as history grows to ${REQUIRED_TRADING_DAYS['90d']}, ${REQUIRED_TRADING_DAYS['180d']} and ${REQUIRED_TRADING_DAYS['365d']} trading days. Currently at ${estimatedTradingDays} trading days.`
          )}
          {chartsReady && estimatedTradingDays >= REQUIRED_TRADING_DAYS['180d'] && estimatedTradingDays < REQUIRED_TRADING_DAYS['365d'] && (
            `6M view is now available! The 1Y view shows available data and fills in as history grows to ${REQUIRED_TRADING_DAYS['365d']} trading days. Currently at ${estimatedTradingDays} trading days.`
          )}
          {chartsReady && estimatedTradingDays >= REQUIRED_TRADING_DAYS['365d'] && (
            'All time range views are available: 1D (today), 7D (week), 30D (month), 3M, 6M and 1Y (daily bars).'
          )}
        </p>
      </div>
    </div>
  );
}
