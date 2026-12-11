import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  RateLimiter,
  FINNHUB_DEFAULT_MAX_CALLS_PER_MINUTE,
  FINNHUB_DEFAULT_WARNING_THRESHOLD,
} from './rateLimiter';

describe('RateLimiter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-05T15:00:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('defaults to the free-tier ceiling (60/min, warn at 50) when no config is given', () => {
    const limiter = new RateLimiter();
    expect(limiter.getConfig()).toEqual({ maxCallsPerMinute: 60, warningThreshold: 50 });
  });

  it('the app self-limits below that ceiling via the exported defaults', () => {
    // The live singleton is built from these constants (or the FINNHUB_*
    // env overrides); the class fallback above is only the ceiling.
    expect(FINNHUB_DEFAULT_MAX_CALLS_PER_MINUTE).toBe(50);
    expect(FINNHUB_DEFAULT_WARNING_THRESHOLD).toBe(40);
  });

  it('honours a custom config', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 3, warningThreshold: 2 });
    expect(limiter.getConfig()).toEqual({ maxCallsPerMinute: 3, warningThreshold: 2 });
  });

  it('allows one token per call up to the limit, then denies', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 3, warningThreshold: 2 });

    expect(limiter.canMakeCall()).toBe(true);
    expect(limiter.canMakeCall()).toBe(true);
    expect(limiter.canMakeCall()).toBe(true);
    expect(limiter.canMakeCall()).toBe(false);
    expect(limiter.canMakeCall()).toBe(false);

    const stats = limiter.getStats();
    expect(stats.callsInCurrentWindow).toBe(3);
    expect(stats.totalCalls).toBe(3);
    expect(stats.rateLimitedCount).toBe(2);
  });

  it('reports usage stats with percent used and calls remaining', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 4, warningThreshold: 3 });
    limiter.canMakeCall();
    limiter.canMakeCall();

    const stats = limiter.getStats();
    expect(stats.callsInCurrentWindow).toBe(2);
    expect(stats.percentUsed).toBe(50);
    expect(stats.callsRemaining).toBe(2);
  });

  it('isNearLimit only once the warning threshold is reached', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 5, warningThreshold: 3 });
    expect(limiter.isNearLimit()).toBe(false);
    limiter.canMakeCall();
    limiter.canMakeCall();
    expect(limiter.isNearLimit()).toBe(false);
    limiter.canMakeCall();
    expect(limiter.isNearLimit()).toBe(true);
  });

  it('recommends no delay under the limit and the rest of the window at the limit', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 2, warningThreshold: 1 });
    expect(limiter.getRecommendedDelayMs()).toBe(0);

    limiter.canMakeCall();
    limiter.canMakeCall();
    expect(limiter.getRecommendedDelayMs()).toBe(60000);

    vi.advanceTimersByTime(10000);
    expect(limiter.getRecommendedDelayMs()).toBe(50000);
  });

  it('resets the window after 60 seconds', () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 2, warningThreshold: 1 });
    limiter.canMakeCall();
    limiter.canMakeCall();
    expect(limiter.canMakeCall()).toBe(false);

    vi.advanceTimersByTime(59999);
    expect(limiter.canMakeCall()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(limiter.canMakeCall()).toBe(true);
    expect(limiter.getStats().callsInCurrentWindow).toBe(1);
    // Total calls are cumulative across windows; only the window count resets.
    expect(limiter.getStats().totalCalls).toBe(3);
  });

  it('throttle waits out the window and then allows calls again', async () => {
    const limiter = new RateLimiter({ maxCallsPerMinute: 1, warningThreshold: 1 });
    expect(limiter.canMakeCall()).toBe(true);
    expect(limiter.canMakeCall()).toBe(false);

    const throttled = limiter.throttle();
    await vi.advanceTimersByTimeAsync(60000);
    await throttled;

    expect(limiter.canMakeCall()).toBe(true);
  });
});
