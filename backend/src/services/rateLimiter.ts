/**
 * Rate Limiter for Finnhub API
 * Free tier: 60 calls per minute
 * Tracks usage and enforces limits to prevent hitting quota
 */
import { logger } from '../utils/logger';

interface RateLimitConfig {
  maxCallsPerMinute: number;
  warningThreshold: number;
}

export interface UsageStats {
  callsInCurrentWindow: number;
  windowStart: number;
  totalCalls: number;
  rateLimitedCount: number;
}

export class RateLimiter {
  private config: RateLimitConfig;
  private stats: UsageStats;
  private windowMs: number = 60000; // 1 minute window

  constructor(config: Partial<RateLimitConfig> = {}) {
    this.config = {
      maxCallsPerMinute: config.maxCallsPerMinute || 60,
      warningThreshold: config.warningThreshold || 50,
    };
    this.stats = {
      callsInCurrentWindow: 0,
      windowStart: Date.now(),
      totalCalls: 0,
      rateLimitedCount: 0,
    };
  }

  /**
   * Check if we can make a call, and record it if allowed
   */
  canMakeCall(): boolean {
    this.resetWindowIfNeeded();

    if (this.stats.callsInCurrentWindow >= this.config.maxCallsPerMinute) {
      this.stats.rateLimitedCount++;
      return false;
    }

    this.stats.callsInCurrentWindow++;
    this.stats.totalCalls++;
    return true;
  }

  /**
   * Get current usage stats
   */
  getStats(): UsageStats & { percentUsed: number; callsRemaining: number } {
    this.resetWindowIfNeeded();

    return {
      ...this.stats,
      percentUsed: Math.round((this.stats.callsInCurrentWindow / this.config.maxCallsPerMinute) * 100),
      callsRemaining: Math.max(0, this.config.maxCallsPerMinute - this.stats.callsInCurrentWindow),
    };
  }

  /**
   * Check if we're approaching the limit
   */
  isNearLimit(): boolean {
    this.resetWindowIfNeeded();
    return this.stats.callsInCurrentWindow >= this.config.warningThreshold;
  }

  /**
   * Calculate delay needed before next call to stay under limit
   */
  getRecommendedDelayMs(): number {
    this.resetWindowIfNeeded();

    if (this.stats.callsInCurrentWindow < this.config.maxCallsPerMinute) {
      return 0;
    }

    const elapsed = Date.now() - this.stats.windowStart;
    return Math.max(0, this.windowMs - elapsed);
  }

  /**
   * Wait until we can make a call (respects rate limit)
   */
  async throttle(): Promise<void> {
    const delay = this.getRecommendedDelayMs();
    if (delay > 0) {
      logger.info(`[RateLimiter] Throttling for ${delay}ms to respect rate limit`);
      await this.sleep(delay);
      this.resetWindowIfNeeded();
    }
  }

  private resetWindowIfNeeded(): void {
    const now = Date.now();
    if (now - this.stats.windowStart >= this.windowMs) {
      // Log window stats before reset
      if (this.stats.callsInCurrentWindow > 0) {
        logger.info(`[RateLimiter] Window reset. Used ${this.stats.callsInCurrentWindow}/${this.config.maxCallsPerMinute} calls`);
      }

      this.stats.callsInCurrentWindow = 0;
      this.stats.windowStart = now;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Get configuration
   */
  getConfig(): RateLimitConfig {
    return { ...this.config };
  }
}

// Single source of truth for Finnhub rate-limit defaults.
// Free tier allows 60 calls/min; we self-limit to 50 to leave headroom
// for bursts and background collection, and warn at 40 (80%).
// FINNHUB_MAX_CALLS_PER_MINUTE / FINNHUB_WARNING_THRESHOLD override
// these; server.ts and the /api/rate-limit response must use these
// constants (or the live limiter config) instead of their own literals.
export const FINNHUB_DEFAULT_MAX_CALLS_PER_MINUTE = 50;
export const FINNHUB_DEFAULT_WARNING_THRESHOLD = 40;

const maxCalls = parseInt(
  process.env.FINNHUB_MAX_CALLS_PER_MINUTE || String(FINNHUB_DEFAULT_MAX_CALLS_PER_MINUTE),
  10,
);
const warningThreshold = parseInt(
  process.env.FINNHUB_WARNING_THRESHOLD || String(FINNHUB_DEFAULT_WARNING_THRESHOLD),
  10,
);

logger.info(`[RateLimiter] Configured: ${maxCalls} calls/min (warning at ${warningThreshold})`);

export const finnhubRateLimiter = new RateLimiter({
  maxCallsPerMinute: maxCalls,
  warningThreshold,
});

// For profile data which changes less frequently
export const profileRateLimiter = new RateLimiter({
  maxCallsPerMinute: 10, // Very conservative for profile data
  warningThreshold: 8,
});
