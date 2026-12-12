/**
 * Frontend types.
 *
 * Types shared with the backend (wire shapes) live in @aipulse/shared and
 * are re-exported here so existing `from '../types'` imports keep working.
 * Only frontend-only types and stock metadata are defined in this file.
 */

import type {
  ApiResponse,
  CandleData,
  CollectionGap,
  EarningsEvent,
  GapDetectionResult,
  GapSummary,
  HistoryResponse,
  NextTradingDayInfo,
  RateLimitStatus,
  RefreshAllResult,
  RefreshAllSymbolResult,
  StockProfile,
  StockQuote,
  StockSplit,
  WebSocketMessage,
} from '@aipulse/shared';

export { TRACKED_STOCKS, STOCK_DISPLAY_NAMES } from '@aipulse/shared';
export type {
  ApiResponse,
  CandleData,
  CollectionGap,
  EarningsEvent,
  GapDetectionResult,
  GapSummary,
  HistoryResponse,
  NextTradingDayInfo,
  RateLimitStatus,
  RefreshAllResult,
  RefreshAllSymbolResult,
  StockProfile,
  StockQuote,
  StockSplit,
  WebSocketMessage,
};

export const STOCK_CATEGORIES: Record<string, string[]> = {
  'AI Chips': ['NVDA', 'AMD'],
  'Semiconductors': ['AVGO', 'TSM', 'ASML', 'ARM', 'MU', 'SNDK'],
  'AI Software': ['MSFT', 'GOOGL', 'META', 'ORCL'],
  'Tech Giants': ['AMZN', 'AAPL', 'TSLA'],
};

// Exchange information - all tracked stocks trade on US markets
export type StockExchange = 'NASDAQ' | 'NYSE';

export const STOCK_EXCHANGES: Record<string, StockExchange> = {
  // NASDAQ
  NVDA: 'NASDAQ',
  AMD: 'NASDAQ',
  AVGO: 'NASDAQ',
  ASML: 'NASDAQ',
  ARM: 'NASDAQ',
  MU: 'NASDAQ',
  SNDK: 'NASDAQ',
  MSFT: 'NASDAQ',
  GOOGL: 'NASDAQ',
  META: 'NASDAQ',
  AMZN: 'NASDAQ',
  AAPL: 'NASDAQ',
  // NYSE
  TSM: 'NYSE',
  ORCL: 'NYSE',
  TSLA: 'NYSE',
};

// Country flags and origins for each stock (where the company was founded/headquartered)
export const STOCK_COUNTRIES: Record<string, {
  country: string;
  flag: string;
  origin: string;
  countryCode: string; // ISO 3166-1 alpha-2 for flag images
}> = {
  NVDA: { country: 'United States', flag: '🇺🇸', origin: 'Santa Clara, CA', countryCode: 'us' },
  AMD: { country: 'United States', flag: '🇺🇸', origin: 'Sunnyvale, CA', countryCode: 'us' },
  AVGO: { country: 'United States', flag: '🇺🇸', origin: 'Palo Alto, CA', countryCode: 'us' },
  TSM: { country: 'Taiwan', flag: '🇹🇼', origin: 'Hsinchu, Taiwan', countryCode: 'tw' },
  ASML: { country: 'Netherlands', flag: '🇳🇱', origin: 'Veldhoven, Netherlands', countryCode: 'nl' },
  ARM: { country: 'United Kingdom', flag: '🇬🇧', origin: 'Cambridge, UK', countryCode: 'gb' },
  MU: { country: 'United States', flag: '🇺🇸', origin: 'Boise, ID', countryCode: 'us' },
  SNDK: { country: 'United States', flag: '🇺🇸', origin: 'Milpitas, CA', countryCode: 'us' },
  MSFT: { country: 'United States', flag: '🇺🇸', origin: 'Redmond, WA', countryCode: 'us' },
  GOOGL: { country: 'United States', flag: '🇺🇸', origin: 'Mountain View, CA', countryCode: 'us' },
  META: { country: 'United States', flag: '🇺🇸', origin: 'Menlo Park, CA', countryCode: 'us' },
  AMZN: { country: 'United States', flag: '🇺🇸', origin: 'Seattle, WA', countryCode: 'us' },
  AAPL: { country: 'United States', flag: '🇺🇸', origin: 'Cupertino, CA', countryCode: 'us' },
  ORCL: { country: 'United States', flag: '🇺🇸', origin: 'Austin, TX', countryCode: 'us' },
  TSLA: { country: 'United States', flag: '🇺🇸', origin: 'Austin, TX', countryCode: 'us' },
};

/**
 * Today's market status (fetched from backend, no local holiday data)
 */
export interface TodayStatus {
  isHoliday: boolean;
  holidayName: string | null;
  isTradingDay: boolean;
}

// Time range options
export type TimeRange = '1d' | '7d' | '30d' | '90d' | '180d' | '365d';

// Historical data state for a symbol
export interface SymbolHistoryState {
  candles: CandleData[];
  /** Splits the backend adjusted these candles for (history meta `splitsApplied`). */
  splitsApplied?: SplitMeta[];
  loading: boolean;
  error: string | null;
  lastUpdated: number;
}

/**
 * One split as the history endpoint reports it in `meta.splitsApplied`:
 * the shared StockSplit without the symbol (the endpoint is per-symbol).
 * Defined here rather than in @aipulse/shared because the backend keeps
 * the symbol out of the meta — see splitMarkers.ts.
 */
export type SplitMeta = Omit<StockSplit, 'symbol'>;

// Historical data cache structure
export type HistoricalDataCache = {
  [symbol: string]: {
    [_range in TimeRange]?: SymbolHistoryState;
  };
};
