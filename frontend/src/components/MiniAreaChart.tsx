import { memo, useMemo } from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  type TooltipContentProps,
} from 'recharts';

import type { CandleData } from '../types';

interface MiniAreaChartProps {
  data: CandleData[];
  symbol: string;
  width?: number | string;
  height?: number;
}

interface ChartPoint {
  t: number;
  c: number;
}

// One shared formatter: constructing Intl machinery per point via
// toLocaleString cost ~12ms per card at 30d (195 points) on every data
// change, for text only the hover tooltip ever shows. Format lazily in
// the tooltip instead — one point, on hover.
const tooltipTimeFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

// Memoised: every historicalData update re-renders all 30 cards (each
// symbol appears in All Stocks and its category grid), but a card's
// candles array only changes identity when its own symbol's fetch
// completes — so memo keeps the other 29 Recharts trees out of each
// completion render. (StockCard itself can't be memoised usefully: it
// consumes TimeRangeContext, which bypasses memo.)
export const MiniAreaChart = memo(function MiniAreaChart({
  data,
  symbol,
  width: _width,
  height = 80,
}: MiniAreaChartProps) {
  const chartData = useMemo<ChartPoint[]>(() => {
    if (!data || data.length === 0) { return []; }
    return data.map((candle) => ({ t: candle.t, c: candle.c }));
  }, [data]);

  const trend = useMemo(() => {
    if (chartData.length < 2) { return 'neutral'; }
    const first = chartData[0].c;
    const last = chartData[chartData.length - 1].c;
    return last >= first ? 'up' : 'down';
  }, [chartData]);

  const color = trend === 'up' ? '#22d3ee' : '#f43f5e'; // neon-blue or neon-red
  const gradientId = `gradient-${symbol}`;

  if (chartData.length === 0) {
    return (
      <div
        className="flex items-center justify-center bg-dark-800/50 rounded-sm px-2 w-full"
        style={{ height }}
        title="Historical chart data not available. Charts require time-series data which is collected over time or can be fetched from Finnhub API (requires paid tier)."
      >
        <span className="text-gray-500 text-xs text-center">Collecting data...</span>
      </div>
    );
  }

  return (
    <div className="w-full" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={chartData}
          margin={{ top: 5, right: 5, bottom: 5, left: 5 }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.3} />
              <stop offset="95%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis dataKey="t" hide />
          <YAxis domain={['auto', 'auto']} hide />
          <Tooltip
            content={({ active, payload }: TooltipContentProps) => {
              if (active && payload?.length) {
                const point = payload[0].payload as ChartPoint;
                return (
                  <div className="bg-dark-800 px-3 py-2 rounded-lg border border-neon-blue shadow-lg">
                    <div className="text-white font-bold text-sm">
                      ${point.c.toFixed(2)}
                    </div>
                    <div className="text-gray-400 text-xs">
                      {tooltipTimeFormatter.format(point.t)}
                    </div>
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
            // 300ms, not 1000ms: 30 mini charts animating for a full
            // second after every range change reads as loading time.
            animationDuration={300}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
});
