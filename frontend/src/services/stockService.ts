import type { ApiResponse, StockQuote, StockProfile, RateLimitStatus, HistoryResponse, TimeRange, NextTradingDayInfo, TodayStatus, EarningsEvent, GapDetectionResult, GapSummary, RefreshAllResult, SplitMeta } from '../types';

const API_URL = import.meta.env.VITE_API_URL || '';

class StockService {
  async getAllStocks(): Promise<StockQuote[]> {
    const response = await fetch(`${API_URL}/api/stocks`);
    const data: ApiResponse<StockQuote[]> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch stocks');
    }

    return data.data;
  }

  async getStock(symbol: string): Promise<StockQuote> {
    const response = await fetch(`${API_URL}/api/stocks/${symbol}`);
    const data: ApiResponse<StockQuote> = await response.json();

    if (!data.success) {
      throw new Error(data.error || `Failed to fetch ${symbol}`);
    }

    return data.data;
  }

  async getProfile(symbol: string): Promise<StockProfile> {
    const response = await fetch(`${API_URL}/api/profile/${symbol}`);
    const data: ApiResponse<StockProfile> = await response.json();

    if (!data.success) {
      throw new Error(data.error || `Failed to fetch profile for ${symbol}`);
    }

    return data.data;
  }

  async checkHealth(): Promise<{ finnhubConfigured: boolean; cacheStats: { keys: number }; dataStats?: any }> {
    const response = await fetch(`${API_URL}/api/health`);
    const data = await response.json();
    return {
      finnhubConfigured: data.services?.finnhub?.configured ?? data.finnhubConfigured ?? false,
      cacheStats: data.cacheStats ?? { keys: 0 },
      dataStats: data.dataStats,
    };
  }

  async getRateLimitStatus(): Promise<RateLimitStatus> {
    const response = await fetch(`${API_URL}/api/rate-limit`);
    const data: ApiResponse<RateLimitStatus> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch rate limit status');
    }

    return data.data;
  }

  /**
   * History for a symbol, with the splits the backend adjusted the candles
   * for (`meta.splitsApplied`, see the history route). The splits drive the
   * split markers in the full-size chart — the charted candles and the
   * markers always come from the same response, so they can never disagree
   * about which splits were applied.
   */
  async getHistory(symbol: string, range: TimeRange, resolution?: '1m' | '5m' | '10m' | '30m' | '1h' | '4h' | '1d'): Promise<HistoryResponse & { splitsApplied: SplitMeta[] }> {
    // Send client's current timestamp so server calculates range from user's timezone
    const now = Date.now();

    // Build query params - only include resolution if explicitly provided
    // Let backend decide default resolution for best data availability
    const resolutionParam = resolution ? `&resolution=${resolution}` : '';

    const response = await fetch(
      `${API_URL}/api/stocks/${symbol}/history?range=${range}${resolutionParam}&now=${now}`,
    );
    const data: ApiResponse<HistoryResponse> & { meta?: { splitsApplied?: SplitMeta[] } } = await response.json();

    if (!data.success) {
      throw new Error(data.error || `Failed to fetch history for ${symbol}`);
    }

    return { ...data.data, splitsApplied: data.meta?.splitsApplied ?? [] };
  }

  /**
   * Manual refresh - fetches live data from API if capacity available
   * Background collector has priority, so this may return cached data
   */
  async refreshStock(symbol: string): Promise<{
    success: boolean;
    cached: boolean;
    symbol: string;
    data: StockQuote;
    message: string;
    rateLimit?: RateLimitStatus;
  }> {
    const response = await fetch(`${API_URL}/api/stocks/${symbol}/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || `Failed to refresh ${symbol}`);
    }

    return data;
  }

  /**
   * Refresh all tracked stocks in one request (B10). The backend sweeps all
   * symbols server-side — cache-aware and batched — so one click costs at
   * most the number of symbols with stale cache instead of 15 parallel
   * per-symbol refreshes.
   */
  async refreshAllStocks(): Promise<RefreshAllResult & { rateLimit?: RateLimitStatus }> {
    const response = await fetch(`${API_URL}/api/stocks/refresh-all`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Failed to refresh stocks');
    }

    return {
      results: data.data,
      freshCount: data.freshCount,
      cachedCount: data.cachedCount,
      failedCount: data.failedCount,
      rateLimit: data.rateLimit,
    };
  }

  async getNextTradingDay(): Promise<NextTradingDayInfo> {
    const response = await fetch(`${API_URL}/api/market/next-trading-day`);
    const data: ApiResponse<NextTradingDayInfo> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch next trading day');
    }

    return data.data;
  }

  async getTodayStatus(): Promise<TodayStatus> {
    const response = await fetch(`${API_URL}/api/market/today-status`);
    const data: ApiResponse<TodayStatus> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch today market status');
    }

    return data.data;
  }

  async getEarningsCalendar(): Promise<EarningsEvent[]> {
    const response = await fetch(`${API_URL}/api/earnings`);
    const data: ApiResponse<EarningsEvent[]> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch earnings calendar');
    }

    return data.data;
  }

  async getGaps(range: TimeRange = '1d', threshold: number = 3): Promise<GapDetectionResult[]> {
    const response = await fetch(
      `${API_URL}/api/gaps?range=${range}&threshold=${threshold}`,
    );
    const data: ApiResponse<GapDetectionResult[]> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch collection gaps');
    }

    return data.data;
  }

  async getGapSummary(range: TimeRange = '1d', threshold: number = 3): Promise<GapSummary> {
    const response = await fetch(
      `${API_URL}/api/gaps?range=${range}&threshold=${threshold}&summary=true`,
    );
    const data: ApiResponse<GapSummary> = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to fetch gap summary');
    }

    return data.data;
  }

  async getSymbolGaps(symbol: string, range: TimeRange = '1d', threshold: number = 3): Promise<GapDetectionResult> {
    const response = await fetch(
      `${API_URL}/api/gaps/${symbol}?range=${range}&threshold=${threshold}`,
    );
    const data: ApiResponse<GapDetectionResult> = await response.json();

    if (!data.success) {
      throw new Error(data.error || `Failed to fetch gaps for ${symbol}`);
    }

    return data.data;
  }
}

export const stockService = new StockService();
