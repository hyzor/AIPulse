/**
 * Types shared by the backend and the frontend.
 *
 * These are the wire shapes: what the backend sends over HTTP/WebSocket is
 * what the frontend receives, so they are defined once here. Types that only
 * one side uses stay in that side's own types file
 * (backend/src/types/index.ts, frontend/src/types/index.ts).
 */

export interface StockQuote {
  symbol: string;
  currentPrice: number;
  change: number;
  changePercent: number;
  highPrice: number;
  lowPrice: number;
  openPrice: number;
  previousClose: number;
  volume: number;
  timestamp: number;
  isCached?: boolean; // True if data came from cache due to rate limiting
  isMarketClosed?: boolean; // True if market is closed and we're serving last known data
}

export interface StockProfile {
  symbol: string;
  name: string;
  industry: string;
  sector: string;
  marketCap: number;
  website: string;
  logo: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  timestamp: number;
  count?: number;
  error?: string;
  message?: string;
}

/**
 * One symbol's outcome inside a POST /api/stocks/refresh-all response (B10).
 * `cached` is true when the quote was served from cache without spending a
 * Finnhub token; `data` is null when no quote could be produced at all.
 */
export interface RefreshAllSymbolResult {
  symbol: string;
  success: boolean;
  cached: boolean;
  data: StockQuote | null;
}

/**
 * POST /api/stocks/refresh-all response (B10): one rate-limited sweep over
 * all tracked stocks instead of 15 parallel per-symbol refreshes.
 */
export interface RefreshAllResult {
  results: RefreshAllSymbolResult[];
  freshCount: number;
  cachedCount: number;
  failedCount: number;
}

export interface WebSocketMessage {
  type: 'quote' | 'error' | 'connected' | 'historicalUpdate';
  data?: StockQuote;
  symbol?: string;
  error?: string;
  message?: string;
  trackedStocks?: string[];
  timestamp?: number;
}

/**
 * Rate-limit status as returned by GET /api/rate-limit: the limiter stats
 * (callsInCurrentWindow, windowStart, totalCalls, rateLimitedCount,
 * percentUsed, callsRemaining) plus the configured maxPerMinute and the
 * account tier, which the route adds on top of the limiter stats.
 */
export interface RateLimitStatus {
  callsInCurrentWindow: number;
  windowStart: number;
  totalCalls: number;
  rateLimitedCount: number;
  percentUsed: number;
  callsRemaining: number;
  maxPerMinute: number;
  tier: string;
}

/**
 * Information about the next trading day (market holiday countdown)
 */
export interface NextTradingDayInfo {
  date: string; // YYYY-MM-DD format in ET
  dayOfWeek: string; // e.g., "Monday", "Tuesday"
  daysUntil: number; // Number of days until next trading day (0 = today, 1 = tomorrow, etc.)
  isToday: boolean;
  marketOpenTime: string; // e.g., "09:30 ET"
  reason?: 'weekend' | 'holiday' | 'closed' | null; // Why market is currently closed
  holidayName?: string; // Name of the holiday if applicable
}

// Historical candle data (OHLCV)
export interface CandleData {
  // Unix timestamp in milliseconds. All producers emit milliseconds: the
  // Finnhub candle endpoint returns seconds and finnhubService converts
  // with `t * 1000`, DB candles use `time.getTime()`, and Redis candles
  // store millisecond timestamps. Consumers use `new Date(candle.t)`.
  t: number;
  o: number; // Open price
  h: number; // High price
  l: number; // Low price
  c: number; // Close price
  v: number; // Volume
}

// API response for historical data
export interface HistoryResponse {
  symbol: string;
  resolution: '1m' | '5m' | '10m' | '30m' | '1h' | '4h' | '1d';
  from: string;
  to: string;
  candles: CandleData[];
  cached: boolean;
  partial: boolean;
}

// Earnings calendar event
export interface EarningsEvent {
  symbol: string;
  date: string; // YYYY-MM-DD
  epsEstimate: number | null;
  epsActual: number | null;
  revenueEstimate: number | null;
  revenueActual: number | null;
  hour: 'bmo' | 'amc' | null;
}

// Collection gap detection
export interface CollectionGap {
  start: number; // Raw timestamp: last candle before gap
  end: number; // Raw timestamp: first candle after gap
  durationMinutes: number; // Raw duration (may span overnight/weekend)
  tradingStart: number; // First market open within the gap period
  tradingEnd: number; // Last market-related time within the gap (data point or market close)
  tradingDurationMinutes: number; // Actual missing trading minutes
}

export interface GapDetectionResult {
  symbol: string;
  rangeFrom: number;
  rangeTo: number;
  totalExpectedMinutes: number;
  actualDataPoints: number;
  coveragePercent: number;
  gaps: CollectionGap[];
  hasSignificantGaps: boolean;
}

export interface GapSummary {
  totalSymbols: number;
  symbolsWithGaps: number;
  totalGaps: number;
  largestGapMinutes: number;
  averageCoveragePercent: number;
  worstSymbols: string[];
}
