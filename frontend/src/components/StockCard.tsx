import { TrendingUp, TrendingDown, Activity, Cpu, Code2, Rocket, Zap } from 'lucide-react';

import { EarningsBadge } from './EarningsBadge';
import { FlagIcon } from './FlagIcon';
import { LoadingSkeleton } from './LoadingSkeleton';
import { MiniAreaChart } from './MiniAreaChart';
import { SymbolStatusIndicator, getSymbolStatusType } from './SymbolStatus';
import { Tooltip } from './Tooltip';
import { useMarketStatus } from '../contexts/MarketStatusContext';
import { useTimeRange } from '../contexts/TimeRangeContext';
import { STOCK_DISPLAY_NAMES, STOCK_CATEGORIES, STOCK_COUNTRIES } from '../types';
import { formatCurrency, formatChange, getChangeColor, getChangeBgColor, getChangeLabel, getExchangeForSymbol, formatRelativeTime, calculatePeriodChange } from '../utils/format';
import { getPastPeriodLabel } from '../utils/timeRange';

import type { StockQuote, EarningsEvent } from '../types';

interface StockCardProps {
  quote: StockQuote;
  isRealtime?: boolean;
  earningsEvent?: EarningsEvent;
  onClick?: () => void;
}

export function StockCard({ quote, isRealtime = false, earningsEvent, onClick }: StockCardProps) {
  const displayName = STOCK_DISPLAY_NAMES[quote.symbol] || quote.symbol;
  const { getSymbolData, timeRange } = useTimeRange();

  const historicalData = getSymbolData(quote.symbol);
  const isLoading = historicalData?.loading ?? true;
  const hasError = !!historicalData?.error;

  // Use the most recent price: either from WebSocket quote or chart's latest candle
  // This prevents the main price from lagging behind the chart
  const candles = historicalData?.candles || [];
  const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const chartPrice = latestCandle?.c ?? null;
  const chartTimestamp = latestCandle?.t ?? null;

  // Determine which price is more recent (chart or WebSocket)
  // Convert quote.timestamp (seconds) to ms for comparison
  const quoteTimestampMs = quote.timestamp * 1000;
  const chartTimestampMs = chartTimestamp ?? 0;

  // Use chart price if it's newer than WebSocket quote
  const displayPrice = (chartTimestampMs > quoteTimestampMs && chartPrice !== null)
    ? chartPrice
    : quote.currentPrice;

  // 1D change is vs previous close; longer-range change is vs the first candle's
  // open in the displayed window. Fall back to previous close while the
  // longer-range candles are still loading (fewer than two available).
  const periodChange = timeRange === '1d' ? null : calculatePeriodChange(candles, displayPrice);
  const referencePrice = periodChange?.referencePrice ?? quote.previousClose;
  const displayChange = displayPrice - referencePrice;
  const displayChangePercent = referencePrice > 0 ? (displayChange / referencePrice) * 100 : 0;
  const displayIsPositive = displayChange >= 0;
  const periodLabel = getPastPeriodLabel(timeRange);
  const firstCandle = candles[0];
  const changeTooltip = periodChange && firstCandle
    ? `Change since ${new Date(firstCandle.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...((timeRange === '90d' || timeRange === '180d' || timeRange === '365d') ? { timeZone: 'UTC' } : {}) })} open (${formatCurrency(referencePrice)}): ${displayChange >= 0 ? '+' : ''}${formatCurrency(displayChange)} (${formatChange(displayChangePercent)})`
    : `Change from previous close: ${displayChange >= 0 ? '+' : ''}${formatCurrency(displayChange)} (${formatChange(displayChangePercent)})`;

  // Find category for this stock
  const category = Object.entries(STOCK_CATEGORIES).find(([_, symbols]) =>
    symbols.includes(quote.symbol),
  )?.[0] || 'Other';

  // Category icon mapping
  const categoryIcons: Record<string, React.ReactNode> = {
    'AI Chips': <Zap className="w-3 h-3 text-neon-purple" />,
    'Semiconductors': <Cpu className="w-3 h-3 text-neon-blue" />,
    'AI Software': <Code2 className="w-3 h-3 text-neon-green" />,
    'Tech Giants': <Rocket className="w-3 h-3 text-orange-400" />,
  };

  // Category descriptions for tooltips
  const getCategoryDescription = (cat: string): string => {
    switch (cat) {
      case 'AI Chips':
        return 'Companies designing AI-specific processors and accelerators (GPUs, TPUs, NPUs)';
      case 'Semiconductors':
        return 'Chip manufacturers and semiconductor equipment suppliers enabling AI hardware';
      case 'AI Software':
        return 'Companies building AI platforms, models, and software applications';
      case 'Tech Giants':
        return 'Major technology companies with significant AI investments and cloud platforms';
      default:
        return 'AI-related stock category';
    }
  };

  const { isMarketOpen } = useMarketStatus();

  // Check market status and data freshness
  const exchange = getExchangeForSymbol(quote.symbol);

  // Calculate data freshness - use the most recent valid timestamp across all sources
  // Filter out invalid timestamps (0, undefined, NaN)
  const validTimestamps = [
    quoteTimestampMs,
    chartTimestampMs,
  ].filter((ts): ts is number => ts > 0 && !Number.isNaN(ts));

  // Only calculate freshness if we have valid timestamps
  const hasValidTimestamp = validTimestamps.length > 0;
  const freshnessTimestamp = hasValidTimestamp ? Math.max(...validTimestamps) : null;

  // Only show freshness warnings when market is open - otherwise show neutral info
  // When market is closed/pre-market, stale data is expected, not a problem
  const freshnessText = freshnessTimestamp ? formatRelativeTime(freshnessTimestamp) : null;

  // Get status type for conditional styling (ring around card when live)
  const statusType = getSymbolStatusType(quote, candles, isRealtime, isMarketOpen);
  const isLiveWs = statusType === 'live-ws';

  return (
    <div
      onClick={onClick}
      className={`
        relative bg-dark-700 border border-dark-600 rounded-xl p-5
        transition-all duration-300 hover:border-neon-blue/50 hover:shadow-lg hover:shadow-neon-blue/10
        group cursor-pointer
        ${isLiveWs ? 'ring-2 ring-neon-blue/30' : ''}
      `}
    >
      <div className="flex items-start justify-between mb-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <FlagIcon
              countryCode={STOCK_COUNTRIES[quote.symbol]?.countryCode || 'us'}
              size="md"
              title={STOCK_COUNTRIES[quote.symbol]?.country}
            />
            <h3 className="text-xl font-bold text-white tracking-tight">{quote.symbol}</h3>
            <SymbolStatusIndicator
              quote={quote}
              candles={candles}
              isRealtime={isRealtime}
              showLabel={false}
              size="sm"
              useCustomTooltip={true}
            />
          </div>
          <p className="text-sm text-gray-400 ml-7">{displayName}</p>
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <Tooltip content={changeTooltip} position="left">
            <div className={`flex items-center gap-1 px-3 py-1.5 rounded-lg cursor-help ${getChangeBgColor(displayChange)}`}>
              {displayIsPositive
                ? (
                  <TrendingUp className="w-4 h-4 text-neon-green" />
                )
                : (
                  <TrendingDown className="w-4 h-4 text-neon-red" />
                )}
              <span className={`text-sm font-bold ${getChangeColor(displayChange)}`}>
                {formatChange(displayChangePercent)}
              </span>
            </div>
          </Tooltip>
          <EarningsBadge symbol={quote.symbol} event={earningsEvent} />
        </div>
      </div>

      <div className="mb-3">
        <p className="text-2xl font-bold text-white font-mono">
          {formatCurrency(displayPrice)}
        </p>
        <p className={`text-sm font-medium ${getChangeColor(displayChange)}`}>
          {displayChange >= 0 ? '+' : ''}
          {formatCurrency(displayChange)}
          {' '}
          {periodChange ? periodLabel : getChangeLabel(quote.symbol, quote.timestamp)}
        </p>
        {/* Data freshness indicator - only relevant when market is open */}
        {freshnessText && freshnessTimestamp && (
          <p
            className="text-xs font-normal mt-1 text-gray-500"
            title={isMarketOpen
              ? `Last update: ${new Date(freshnessTimestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`
              : `Market closed - Last update from previous session: ${new Date(freshnessTimestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`}
          >
            {isMarketOpen ? 'Updated ' : 'Last session '}
            {freshnessText}
          </p>
        )}
      </div>

      {/* Chart Area */}
      <div className="mb-3 h-20">
        {isLoading
          ? (
            <LoadingSkeleton width={280} height={80} />
          )
          : hasError
            ? (
              <div className="h-full flex items-center justify-center bg-dark-800/50 rounded-sm">
                <span className="text-gray-500 text-xs">Chart unavailable</span>
              </div>
            )
            : (
              <MiniAreaChart
                data={historicalData?.candles || []}
                symbol={quote.symbol}
                height={80}
              />
            )}
      </div>

      <div className="pt-3 border-t border-dark-600">
        <div className="flex justify-between items-center">
          <div className="flex items-center gap-2">
            <Tooltip content={`${category}: ${getCategoryDescription(category)}`} position="bottom">
              <span className="text-xs text-gray-500 px-2 py-1 rounded-sm bg-dark-800 flex items-center gap-1.5 cursor-help">
                {categoryIcons[category]}
                {category}
              </span>
            </Tooltip>
            <Tooltip content={`Exchange: ${exchange} - Market where this stock is primarily traded`} position="bottom">
              <span className="text-xs text-gray-600 cursor-help">
                {exchange}
              </span>
            </Tooltip>
          </div>
          <Tooltip content="Click to view expanded chart with full historical data" position="left">
            <Activity className="w-4 h-4 text-gray-600 group-hover:text-neon-blue transition-colors cursor-help" />
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
