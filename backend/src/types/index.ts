/**
 * Backend types.
 *
 * Types shared with the frontend (wire shapes) live in @aipulse/shared and
 * are re-exported here so existing `from '../types'` imports keep working.
 * Only backend-only types are defined in this file.
 */

export type {
  StockQuote,
  StockProfile,
  WebSocketMessage,
  HistoryResponse,
  CandleData,
  EarningsEvent,
  CollectionGap,
  GapDetectionResult,
  GapSummary,
  RefreshAllSymbolResult,
  RefreshAllResult,
  StockSplit,
} from '@aipulse/shared';

export interface FinnhubQuote {
  c: number; // Current price
  d: number; // Change
  dp: number; // Change percent
  h: number; // High price
  l: number; // Low price
  o: number; // Open price
  pc: number; // Previous close
  t: number; // Timestamp
  v: number; // Volume
}

export interface FinnhubProfile {
  name: string;
  industry: string;
  sector: string;
  marketCapitalization: number;
  weburl: string;
  logo: string;
}

// Historical candle data (OHLCV)
export interface StockCandle {
  time: Date;
  symbol: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source?: string;
}

// System health status
export interface HealthStatus {
  status: 'ok' | 'degraded' | 'error';
  timestamp: string;
  services: {
    database: { connected: boolean; latency: number };
    redis: { connected: boolean; latency: number };
    finnhub: { configured: boolean; rateLimitRemaining: number };
    finnhubWebSocket: {
      enabled: boolean;
      connected: boolean;
      lastMessageAgeSeconds: number | null;
    };
  };
  dataStats: {
    total1mCandles: number;
    total1hCandles: number;
    total1dCandles: number;
    symbols: string[];
  };
}

// Flush operation result
export interface FlushResult {
  l1ToRedis: number;
  redisToDb: number;
  timestamp: string;
  message: string;
}

// Raw Finnhub earnings calendar response
export interface FinnhubEarningsCalendar {
  symbol: string;
  date: string;
  epsEstimate: number | null;
  epsActual: number | null;
  revenueEstimate: number | null;
  revenueActual: number | null;
  hour: string;
}

// Finnhub WebSocket real-time trade (wss://ws.finnhub.io)
export interface FinnhubTrade {
  s: string; // Symbol
  p: number; // Last price
  v: number; // Volume (shares in this trade)
  t: number; // Unix timestamp in milliseconds
}

// Finnhub WebSocket message wrapper
export interface FinnhubTradeMessage {
  type: 'trade' | 'ping';
  data?: FinnhubTrade[];
}
