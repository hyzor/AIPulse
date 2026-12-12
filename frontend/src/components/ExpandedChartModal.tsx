import { AlertTriangle, X, RefreshCw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
  type TooltipContentProps,
} from 'recharts';

import { StatsPanel } from './StatsPanel';
import { SymbolStatusIndicator } from './SymbolStatus';
import { Tooltip as InfoTooltip } from './Tooltip';
import { useTimeRange } from '../contexts/TimeRangeContext';
import { stockService } from '../services/stockService';
import { STOCK_DISPLAY_NAMES } from '../types';
import { formatXAxisTick, getXAxisTickInterval } from '../utils/chartTicks';
import { formatCurrency, calculatePeriodChange } from '../utils/format';
import { getSplitMarkers } from '../utils/splitMarkers';
import { getPastPeriodLabel } from '../utils/timeRange';

import type { StockQuote, GapDetectionResult } from '../types';
import type { SplitMarker } from '../utils/splitMarkers';

interface ExpandedChartModalProps {
  symbol: string | null;
  quote: StockQuote | null;
  onClose: () => void;
}

interface ChartPoint {
  t: number;
  c: number;
}

// Shared tooltip formatters. Formatting every point up front via
// toLocaleString cost ~12ms at 30d for text only the hover tooltip
// shows; format the single hovered point instead. Daily bars are
// timestamped at UTC midnight, so their date is shown in UTC (with the
// year, as 6M/1Y can span a year boundary), not a misleading local
// time-of-day.
const tooltipDailyFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const tooltipIntradayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/**
 * Label chip for a split marker line. Recharts clones this element with
 * the computed label position (x, y) for `insideTop`, so the chip sits at
 * the top of the line. The chip is anchored by the marker: centred on the
 * line normally, pushed to the right of the line near the left edge and to
 * the left near the right edge, so it never hangs off the plot area.
 *
 * Colours are the logo palette — cyan #00edfc on dark navy #060d17 — the
 * same tokens the header uses (--color-logo-cyan, --color-logo-muted).
 * Raw hex is used here because these are SVG attributes, not Tailwind
 * classes.
 */
const SPLIT_CHIP_WIDTH = 104;
const SPLIT_CHIP_HEIGHT = 36;

function SplitMarkerChip({ x, y, marker }: {
  x?: number;
  y?: number;
  marker: SplitMarker;
}) {
  if (x === undefined || y === undefined) { return null; }

  const halfWidth = SPLIT_CHIP_WIDTH / 2;
  const rectX = marker.anchor === 'start' ? 6 : marker.anchor === 'end' ? -SPLIT_CHIP_WIDTH - 6 : -halfWidth;
  const textX = rectX + halfWidth;

  return (
    <g transform={`translate(${x},${y + 4})`}>
      <rect x={rectX} y={0} width={SPLIT_CHIP_WIDTH} height={SPLIT_CHIP_HEIGHT} rx={6} fill="#060d17" stroke="#00edfc" strokeWidth={1} />
      <text x={textX} y={15} textAnchor="middle" fill="#00edfc" fontSize={12} fontWeight={700}>{marker.label}</text>
      <text x={textX} y={30} textAnchor="middle" fill="#76949c" fontSize={10}>{marker.dateLabel}</text>
    </g>
  );
}

export function ExpandedChartModal({ symbol, quote, onClose }: ExpandedChartModalProps) {
  const { getSymbolData, timeRange, fetchHistory } = useTimeRange();

  const historicalData = symbol ? getSymbolData(symbol) : undefined;
  const candles = historicalData?.candles || [];
  const isLoading = historicalData?.loading ?? true;
  const hasError = !!historicalData?.error;

  const [gapData, setGapData] = useState<GapDetectionResult | null>(null);

  // Refresh data when modal opens
  useEffect(() => {
    if (symbol && !historicalData) {
      fetchHistory(symbol);
    }
  }, [symbol, fetchHistory, historicalData]);

  // Fetch gap data for this symbol with range-appropriate thresholds:
  // - 1D (5m resolution): 3 min threshold catches real collection misses
  // - 7D (30m resolution): 30 min threshold catches missed 30m buckets
  // - 30D (1h resolution): 60 min threshold catches missed hourly buckets
  // Small 4-5 min gaps are normal collection timing variance and are filtered out.
  // 3M/6M/1Y skip the check: gap detection scans 1-minute candles, so a
  // 90/180/365-day scan would pull ~25k/~49k/~98k rows to annotate daily
  // bars — the opposite of what those ranges are for. Collection gaps
  // still surface on the intraday ranges and in DataCollectionStatus.
  useEffect(() => {
    if (!symbol || timeRange === '90d' || timeRange === '180d' || timeRange === '365d') {
      setGapData(null);
      return;
    }

    const threshold = timeRange === '1d' ? 3 : timeRange === '7d' ? 30 : 60;

    const fetchGaps = async () => {
      try {
        const result = await stockService.getSymbolGaps(symbol, timeRange, threshold);
        setGapData(result);
      } catch (_err) {
        // Silently fail - gap detection is supplemental
        setGapData(null);
      }
    };

    fetchGaps();
  }, [symbol, timeRange]);

  const chartData = useMemo<ChartPoint[]>(() => {
    if (!candles || candles.length === 0) { return []; }
    return candles.map((candle) => ({ t: candle.t, c: candle.c }));
  }, [candles]);

  // Split markers: one prominent labelled line per split in view, from the
  // splits the backend adjusted these candles for (history meta). Markers
  // and candles come from the same response, so they can never disagree
  // about which splits were applied.
  const splits = historicalData?.splitsApplied ?? [];
  const splitMarkers = useMemo(() => getSplitMarkers(splits, candles), [splits, candles]);
  const splitMarkerByX = useMemo(
    () => new Map(splitMarkers.map((marker) => [marker.x, marker])),
    [splitMarkers],
  );

  const trend = useMemo(() => {
    if (chartData.length < 2) { return 'neutral'; }
    const first = chartData[0].c;
    const last = chartData[chartData.length - 1].c;
    return last >= first ? 'up' : 'down';
  }, [chartData]);

  const color = trend === 'up' ? '#22d3ee' : '#f43f5e';
  const gradientId = `modal-gradient-${symbol}`;

  if (!symbol || !quote) { return null; }

  const displayName = STOCK_DISPLAY_NAMES[symbol] || symbol;

  // Format a gap timestamp to a readable time string (24-hour format, local timezone)
  // Uses the browser's local timezone (e.g. CEST) for consistency with chart display
  const formatGapTime = (timestamp: number): string => {
    return new Date(timestamp).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };

  // Format duration in human-readable form (e.g. 1425 min → "23h 45m")
  const formatDuration = (minutes: number): string => {
    if (minutes < 60) { return `${minutes}m`; }
    if (minutes < 24 * 60) {
      const h = Math.floor(minutes / 60);
      const m = minutes % 60;
      return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    const d = Math.floor(minutes / (24 * 60));
    const h = Math.floor((minutes % (24 * 60)) / 60);
    const m = minutes % 60;
    if (h === 0 && m === 0) { return `${d}d`; }
    if (m === 0) { return `${d}d ${h}h`; }
    return `${d}d ${h}h ${m}m`;
  };

  // Header/stats change follows the selected range: 1D vs previous close
  // (the quote), longer ranges vs the first candle's open in the window.
  const periodChange = timeRange === '1d' ? null : calculatePeriodChange(candles, quote.currentPrice);
  const displayChange = periodChange?.change ?? quote.change;
  const displayChangePercent = periodChange?.changePercent ?? quote.changePercent;
  const isPositive = displayChange >= 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-dark-800 rounded-2xl border border-dark-600 shadow-2xl w-full max-w-4xl mx-4 overflow-hidden"
        onClick={(e) => { e.stopPropagation(); }}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-dark-700 flex justify-between items-start">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="text-2xl font-bold text-white">{symbol}</h2>
              <span className="text-gray-400">{displayName}</span>
              <SymbolStatusIndicator
                quote={quote}
                candles={candles}
                isRealtime={false}
                showLabel={true}
                size="md"
                useCustomTooltip={true}
              />
            </div>
            <div className="flex items-center gap-4 mt-2">
              <span className="text-3xl font-bold text-white font-mono">
                {formatCurrency(quote.currentPrice)}
              </span>
              <span className={`text-lg font-medium ${isPositive ? 'text-neon-green' : 'text-neon-red'}`}>
                {isPositive ? '+' : ''}
                {displayChange.toFixed(2)}
                {' '}
                (
                {displayChangePercent.toFixed(2)}
                %)
              </span>
              {periodChange && (
                <span className="text-sm text-gray-400">
                  {getPastPeriodLabel(timeRange)}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => fetchHistory(symbol, { force: true })}
              className="p-2 rounded-lg hover:bg-dark-700 text-gray-400 hover:text-white transition-colors"
              title="Refresh data"
            >
              <RefreshCw className="w-5 h-5" />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-dark-700 text-gray-400 hover:text-white transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Chart */}
        <div className="px-6 py-4">
          {/* Gap warning */}
          {gapData && gapData.hasSignificantGaps && gapData.gaps.length > 0 && (
            <div className="mb-3">
              <InfoTooltip
                position="bottom"
                maxWidth="420px"
                content={(
                  <div className="space-y-2">
                    <p className="font-medium text-yellow-300">
                      {gapData.gaps.length} data gap{gapData.gaps.length === 1 ? '' : 's'} detected
                    </p>
                    <p className="text-gray-400">
                      Coverage: {gapData.coveragePercent}% • Expected: {gapData.totalExpectedMinutes} min
                    </p>
                    <div className="border-t border-dark-600 pt-2 space-y-1.5 max-h-48 overflow-y-auto">
                      {gapData.gaps.map((gap, i) => (
                        <div key={i} className="flex justify-between gap-3 text-xs">
                          <span className="text-gray-300">
                            {formatGapTime(gap.tradingStart)} – {formatGapTime(gap.tradingEnd)}
                          </span>
                          <span className="text-yellow-400 shrink-0 font-mono">
                            {formatDuration(gap.tradingDurationMinutes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                fullWidth
              >
                <div className="flex items-center gap-2 py-2 px-3 bg-yellow-500/10 border border-yellow-500/30 rounded-sm cursor-help">
                  <AlertTriangle className="w-4 h-4 text-yellow-400 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-yellow-300 font-medium">
                      {gapData.gaps.length} data gap{gapData.gaps.length === 1 ? '' : 's'} detected
                    </p>
                    <p className="text-[10px] text-yellow-400/80">
                      Coverage: {gapData.coveragePercent}% • Hover for details
                    </p>
                  </div>
                </div>
              </InfoTooltip>
            </div>
          )}
          <div className="h-80 md:h-96">
            {isLoading
              ? (
                <div className="h-full flex items-center justify-center">
                  <div className="animate-pulse flex flex-col items-center">
                    <div className="h-4 w-32 bg-dark-600 rounded-sm mb-2"></div>
                    <div className="h-3 w-24 bg-dark-600 rounded-sm"></div>
                  </div>
                </div>
              )
              : hasError
                ? (
                  <div className="h-full flex flex-col items-center justify-center">
                    <p className="text-gray-400 mb-4">Failed to load chart data</p>
                    <button
                      onClick={() => fetchHistory(symbol, { force: true })}
                      className="px-4 py-2 bg-neon-blue text-dark-900 rounded-lg font-medium hover:bg-neon-blue/90 transition-colors"
                    >
                      Retry
                    </button>
                  </div>
                )
                : chartData.length === 0
                  ? (
                    <div className="h-full flex flex-col items-center justify-center">
                      <p className="text-gray-400 mb-2">Collecting data...</p>
                      <p className="text-gray-500 text-xs text-center max-w-md px-4">
                        Historical chart data is collected over time during market hours.
                        Charts require time-series data which can also be fetched via
                        ENABLE_HISTORICAL_FETCH=true with paid Finnhub tier.
                      </p>
                    </div>
                  )
                  : (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={chartData}
                        margin={{ top: 10, right: 10, bottom: 10, left: 10 }}
                      >
                        <defs>
                          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor={color} stopOpacity={0.3} />
                            <stop offset="95%" stopColor={color} stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="#374151" opacity={0.5} />
                        <XAxis
                          dataKey="t"
                          interval={getXAxisTickInterval(chartData.length, timeRange)}
                          tickFormatter={(value) => formatXAxisTick(value, timeRange)}
                          stroke="#6b7280"
                          fontSize={12}
                          tickLine={false}
                        />
                        <YAxis
                          domain={['auto', 'auto']}
                          tickFormatter={(value) => `$${value.toFixed(0)}`}
                          stroke="#6b7280"
                          fontSize={12}
                          tickLine={false}
                          axisLine={false}
                          width={60}
                        />
                        <Tooltip
                          content={({ active, payload }: TooltipContentProps) => {
                            if (active && payload?.length) {
                              const point = payload[0].payload as ChartPoint;
                              const splitHere = splitMarkerByX.get(point.t);
                              return (
                                <div className="bg-dark-800 px-4 py-3 rounded-lg border border-neon-blue shadow-xl">
                                  <div className="text-white font-bold text-lg mb-1">
                                    ${point.c.toFixed(2)}
                                  </div>
                                  <div className="text-gray-400 text-sm">
                                    {(timeRange === '90d' || timeRange === '180d' || timeRange === '365d'
                                      ? tooltipDailyFormatter
                                      : tooltipIntradayFormatter).format(point.t)}
                                  </div>
                                  {splitHere && (
                                    <div className="text-logo-cyan text-sm mt-1">
                                      {splitHere.detail}
                                    </div>
                                  )}
                                </div>
                              );
                            }
                            return null;
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="c"
                          stroke={color}
                          strokeWidth={2}
                          fill={`url(#${gradientId})`}
                          isAnimationActive={true}
                          animationDuration={1000}
                        />
                        {splitMarkers.map((marker) => (
                          <ReferenceLine
                            key={`${marker.x}-${marker.label}`}
                            x={marker.x}
                            stroke="#00edfc"
                            strokeWidth={2}
                            label={{
                              position: 'insideTop',
                              content: <SplitMarkerChip marker={marker} />,
                            }}
                          />
                        ))}
                      </AreaChart>
                    </ResponsiveContainer>
                  )}
          </div>
        </div>

        {/* Stats */}
        <div className="px-6 pb-6">
          <StatsPanel
            candles={candles}
            currentPrice={quote.currentPrice}
            change={displayChange}
            changePercent={displayChangePercent}
          />
        </div>
      </div>
    </div>
  );
}
