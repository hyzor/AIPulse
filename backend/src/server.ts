// ./env MUST stay the first import: it loads .env before the service
// singletons below read process.env at import time. Do not let the
// linter reorder it.
// eslint-disable-next-line import/order
import { envPath } from './env';
import { createServer } from 'http';
import path from 'path';

// Now import everything else

import { TRACKED_STOCKS, isTrackedStock } from '@aipulse/shared';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';

import { errorHandler } from './middleware/errorHandler';
import stockRoutes from './routes/stockRoutes';
import { backgroundCollector, setHistoricalUpdateCallback } from './services/backgroundCollector';
import { getCachedQuote } from './services/cacheLookupService';
import { candleBufferService } from './services/candleBufferService';
import { databaseService } from './services/databaseService';
import { finnhubService } from './services/finnhubService';
import { finnhubWebSocketService } from './services/finnhubWebSocketService';
import { redisService } from './services/redisService';
import { refreshAllStocks } from './services/refreshService';
import { logger } from './utils/logger';
import {
  SHUTDOWN_CLOSE_TIMEOUT_MS,
  SHUTDOWN_DISCONNECT_TIMEOUT_MS,
  SHUTDOWN_FLUSH_TIMEOUT_MS,
  SHUTDOWN_TOTAL_TIMEOUT_MS,
  closeHttpServer,
  closeWebSocketServer,
  withTimeout,
} from './utils/shutdown';
import { broadcastToSubscribers, sendToClient } from './utils/wsBroadcast';

import type { WebSocketMessage, StockQuote, HealthStatus } from './types';
import type WebSocket from 'ws';

// Log which env file was loaded. Never log the Finnhub API key itself, its
// length, or any part of it; the startup banner below reports only whether
// the key is configured.
logger.info('[Config] Environment loaded from:', envPath);

const app = express();
const PORT = process.env.PORT || 3001;
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:5173';

// Stale data threshold - refresh if data is older than this (seconds)
// Default: 300s (5min) for production
// For development: 60s (1min) or 30s for frequent redeploys
const STALE_DATA_THRESHOLD = parseInt(process.env.STALE_DATA_THRESHOLD_SECONDS || '300', 10);
logger.info(`[Config] Stale data threshold: ${STALE_DATA_THRESHOLD}s`);

// Middleware
app.use(cors({
  origin: CORS_ORIGIN,
  credentials: true,
}));
app.use(express.json());

// API Routes (must be BEFORE static files)
app.use('/api', stockRoutes);

// Health check endpoint with full system status
app.get('/api/health', async (_req, res) => {
  const dbHealth = await databaseService.getHealthStatus();
  const redisHealth = { connected: redisService.getConnectionStatus(), latency: 0 };

  if (redisHealth.connected) {
    const start = Date.now();
    await redisService.ping();
    redisHealth.latency = Date.now() - start;
  }

  const dbStats = await databaseService.getStats();

  const status: HealthStatus = {
    status: dbHealth.connected && redisHealth.connected ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    services: {
      database: dbHealth,
      redis: redisHealth,
      finnhub: {
        configured: finnhubService.isConfigured(),
        rateLimitRemaining: finnhubService.getRateLimitStatus().callsRemaining,
      },
      finnhubWebSocket: {
        enabled: finnhubWebSocketService.isEnabled(),
        connected: finnhubWebSocketService.isConnected(),
        lastMessageAgeSeconds: finnhubWebSocketService.getLastMessageAgeSeconds(),
      },
    },
    dataStats: dbStats,
  };

  res.json(status);
});

// API info endpoint (moved from root to /api)
app.get('/api', (_req, res) => {
  res.json({
    name: 'AIPulse API',
    version: '1.0.0',
    description: 'AI Stock Monitoring API with Persistent Cache',
    endpoints: {
      stocks: '/api/stocks',
      stockDetail: '/api/stocks/:symbol',
      history: '/api/stocks/:symbol/history',
      profile: '/api/profile/:symbol',
      health: '/api/health',
      cacheClear: 'POST /api/cache/clear',
      flushCache: 'POST /api/admin/flush-cache',
      refresh: 'POST /api/stocks/:symbol/refresh - Manual refresh for live data',
      refreshAll: 'POST /api/stocks/refresh-all - Refresh all tracked stocks in one rate-limited sweep',
    },
    trackedStocks: TRACKED_STOCKS,
    timestamp: Date.now(),
  });
});

// Manual refresh endpoint - fetches live data from API if capacity available
app.post('/api/stocks/:symbol/refresh', async (req, res) => {
  const { symbol } = req.params;
  const upperSymbol = symbol.toUpperCase();

  // Reject unknown symbols before burning Finnhub quota (B11)
  if (!isTrackedStock(upperSymbol)) {
    return res.status(400).json({
      success: false,
      error: `Unknown symbol: ${upperSymbol}. Tracked symbols: ${TRACKED_STOCKS.join(', ')}`,
    });
  }

  logger.info(`[API] Manual refresh requested for ${upperSymbol}`);

  const rateLimitStatus = finnhubService.getRateLimitStatus();

  // Check API capacity - prioritize background collection
  // Only allow manual refresh if we have significant capacity remaining
  if (rateLimitStatus.callsRemaining < 15) {
    // Serve from cache
    const cachedResult = await getCachedQuote(upperSymbol);
    if (cachedResult) {
      return res.json({
        success: false,
        cached: true,
        symbol: upperSymbol,
        data: cachedResult.quote,
        message: 'API rate limit near capacity. Serving cached data. Background collector has priority.',
        rateLimit: rateLimitStatus,
      });
    }
    return res.status(503).json({
      success: false,
      error: 'API rate limit reached and no cached data available',
      rateLimit: rateLimitStatus,
    });
  }

  try {
    const freshQuote = await finnhubService.getQuote(upperSymbol, true); // Skip cache

    if (freshQuote) {
      // Update candle buffer with fresh data (for historical charts).
      // /quote `v` is cumulative daily volume — the buffer adds only the
      // increase since the previous sample (B3).
      candleBufferService.updatePrice(upperSymbol, freshQuote.currentPrice, freshQuote.volume, Date.now(), 'api', 'cumulative');

      // Also update latest quote in DB immediately (so stats show this symbol has data)
      // Pass the ORIGINAL timestamp from Finnhub (in seconds), not current time
      await candleBufferService.updateLatestQuote(upperSymbol, {
        currentPrice: freshQuote.currentPrice,
        change: freshQuote.change,
        changePercent: freshQuote.changePercent,
        high: freshQuote.highPrice,
        low: freshQuote.lowPrice,
        open: freshQuote.openPrice,
        previousClose: freshQuote.previousClose,
        volume: freshQuote.volume,
      }, 'api', freshQuote.timestamp * 1000); // Convert seconds to ms for storage

      return res.json({
        success: true,
        cached: false,
        symbol: upperSymbol,
        data: freshQuote,
        message: 'Live data fetched successfully',
        rateLimit: finnhubService.getRateLimitStatus(),
      });
    }

    return res.status(404).json({
      success: false,
      error: `No data available for ${upperSymbol}`,
    });
  } catch (error) {
    logger.error(`[API] Refresh failed for ${upperSymbol}:`, error);
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch live data',
    });
  }
});

// Refresh all tracked stocks in one rate-limited sweep (B10).
// Replaces the 15 parallel per-symbol refreshes the frontend used to fire:
// one request, cache-aware and batched server-side, so a click costs at most
// the number of symbols with stale cache (0 when data is fresh) instead of
// ~15 Finnhub tokens in a single burst.
app.post('/api/stocks/refresh-all', async (_req, res) => {
  logger.info('[API] Manual refresh-all requested');

  try {
    const result = await refreshAllStocks();

    return res.json({
      success: true,
      data: result.results,
      freshCount: result.freshCount,
      cachedCount: result.cachedCount,
      failedCount: result.failedCount,
      rateLimit: finnhubService.getRateLimitStatus(),
      timestamp: Date.now(),
    });
  } catch (error) {
    logger.error('[API] Refresh-all failed:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to refresh stocks',
    });
  }
});

// Serve static frontend files (production build)
const staticPath = path.resolve(process.cwd(), 'frontend/dist');
logger.info('[Server] Serving static files from:', staticPath);
app.use(express.static(staticPath));

// Catch-all: serve index.html for any non-API route (client-side routing)
// Express 5 rejects the bare '*' wildcard. '/{*splat}' is the v5
// syntax — unlike '/*splat', it also matches the bare '/' path.
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(staticPath, 'index.html'));
});

// Error-handling middleware: catches sync throws and async rejections
// from the routes above (Express 5 forwards async errors here).
app.use(errorHandler);

// Create HTTP server
const server = createServer(app);

// Create WebSocket server
const wss = new WebSocketServer({ server, path: '/ws' });

// Store connected clients with their subscribed symbols
const clients = new Map<WebSocket, Set<string>>();

// Broadcast to all clients subscribed to a symbol
const broadcastToSymbol = (symbol: string, data: StockQuote) => {
  const message: WebSocketMessage = {
    type: 'quote',
    symbol,
    data,
  };

  const messageStr = JSON.stringify(message);

  // Guarded + pruned by broadcastToSubscribers (B9): only OPEN sockets are
  // written to, and a dead client never aborts delivery to the rest.
  broadcastToSubscribers(clients, symbol, messageStr);
};

// Broadcast historical data update to all subscribed clients
const broadcastHistoricalUpdate = (symbol: string) => {
  const message = {
    type: 'historicalUpdate',
    symbol,
    timestamp: Date.now(),
  };

  const messageStr = JSON.stringify(message);

  broadcastToSubscribers(clients, symbol, messageStr);
};

// Export for use by background collector
export { broadcastHistoricalUpdate };

// WebSocket connection handler
wss.on('connection', (ws) => {
  logger.info('[WebSocket] New client connected');

  const subscribedSymbols = new Set<string>();
  clients.set(ws, subscribedSymbols);

  // Send welcome message
  sendToClient(ws, JSON.stringify({
    type: 'connected',
    message: 'Connected to AIPulse WebSocket',
    trackedStocks: TRACKED_STOCKS,
  }));

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message.toString());

      // Reject unknown symbols before any cache/API work (B11)
      if (data.symbol && ['subscribe', 'unsubscribe', 'refresh'].includes(data.action)) {
        const wsSymbol = String(data.symbol).toUpperCase();
        if (!isTrackedStock(wsSymbol)) {
          sendToClient(ws, JSON.stringify({
            type: 'error',
            symbol: wsSymbol,
            message: `Unknown symbol: ${wsSymbol}. Tracked symbols: ${TRACKED_STOCKS.join(', ')}`,
          }));
          return;
        }
      }

      if (data.action === 'subscribe' && data.symbol) {
        const symbol = data.symbol.toUpperCase();
        subscribedSymbols.add(symbol);
        logger.info(`[WebSocket] Client subscribed to ${symbol}`);

        // Serve from cache ONLY - no API calls on subscribe
        // Background collector keeps cache updated
        const cachedResult = await getCachedQuote(symbol);

        if (cachedResult) {
          // Send cached data immediately
          sendToClient(ws, JSON.stringify({
            type: 'quote',
            symbol,
            data: cachedResult.quote,
          }));

          // Indicate if data is stale (older than threshold)
          const isStale = cachedResult.quote.timestamp < Date.now() / 1000 - STALE_DATA_THRESHOLD;
          if (isStale) {
            sendToClient(ws, JSON.stringify({
              type: 'info',
              symbol,
              message: 'Data may be stale. Click refresh for live data.',
              isStale: true,
            }));
          }
        } else {
          // No cache available - background collector should populate it soon
          sendToClient(ws, JSON.stringify({
            type: 'loading',
            symbol,
            message: 'Waiting for background data collection...',
          }));
        }
      }

      if (data.action === 'unsubscribe' && data.symbol) {
        const symbol = data.symbol.toUpperCase();
        subscribedSymbols.delete(symbol);
        logger.info(`[WebSocket] Client unsubscribed from ${symbol}`);
      }

      // Manual refresh request - fetches fresh data if API capacity available
      if (data.action === 'refresh' && data.symbol) {
        const symbol = data.symbol.toUpperCase();
        logger.info(`[WebSocket] Manual refresh requested for ${symbol}`);

        const rateLimitStatus = finnhubService.getRateLimitStatus();

        // Only fetch live data if we have API capacity
        if (rateLimitStatus.callsRemaining > 10) { // Reserve some for background
          try {
            const freshQuote = await finnhubService.getQuote(symbol, true); // Skip cache
            if (freshQuote) {
              // Update candle buffer with fresh data (for historical charts).
              // /quote `v` is cumulative daily volume — the buffer adds only
              // the increase since the previous sample (B3).
              candleBufferService.updatePrice(symbol, freshQuote.currentPrice, freshQuote.volume, Date.now(), 'api', 'cumulative');

              // Also update latest quote in DB immediately
              // Pass the ORIGINAL timestamp from Finnhub (in seconds), not current time
              await candleBufferService.updateLatestQuote(symbol, {
                currentPrice: freshQuote.currentPrice,
                change: freshQuote.change,
                changePercent: freshQuote.changePercent,
                high: freshQuote.highPrice,
                low: freshQuote.lowPrice,
                open: freshQuote.openPrice,
                previousClose: freshQuote.previousClose,
                volume: freshQuote.volume,
              }, 'api', freshQuote.timestamp * 1000); // Convert seconds to ms for storage

              // Confirm to requesting client
              sendToClient(ws, JSON.stringify({
                type: 'refreshed',
                symbol,
                data: freshQuote,
                message: 'Live data fetched successfully',
              }));
            }
          } catch (error) {
            sendToClient(ws, JSON.stringify({
              type: 'error',
              symbol,
              message: 'Failed to fetch live data. Using cached data.',
            }));
          }
        } else {
          // No API capacity - serve from cache
          const cachedResult = await getCachedQuote(symbol);
          if (cachedResult) {
            sendToClient(ws, JSON.stringify({
              type: 'quote',
              symbol,
              data: cachedResult.quote,
              message: 'API rate limit reached. Serving cached data.',
            }));
          } else {
            sendToClient(ws, JSON.stringify({
              type: 'error',
              symbol,
              message: 'No data available and API rate limit reached. Please try again later.',
            }));
          }
        }
      }
    } catch (_error) {
      sendToClient(ws, JSON.stringify({
        type: 'error',
        error: 'Invalid message format',
      }));
    }
  });

  ws.on('close', () => {
    logger.info('[WebSocket] Client disconnected');
    clients.delete(ws);
  });

  ws.on('error', (error) => {
    logger.error('[WebSocket] Error:', error);
  });
});

// Background Data Collection
// Runs independently of WebSocket clients
// Maximizes API usage for historical data building
logger.info('[Server] Initializing background data collection service...');

// Broadcast persisted latest-quote updates to WebSocket clients.
// Hooked into updateLatestQuote (rather than updatePrice) so the broadcast is
// throttled by the caller: the Finnhub WebSocket service persists at most every
// 2s per symbol, while updatePrice fires on every single trade (which would
// flood clients and spam Redis reads). This also broadcasts the exact quote
// that was just persisted instead of re-reading it back from Redis.
const originalUpdateLatestQuote = candleBufferService.updateLatestQuote.bind(candleBufferService);
candleBufferService.updateLatestQuote = async (
  symbol: string,
  quote: {
    currentPrice: number;
    change: number;
    changePercent: number;
    high: number;
    low: number;
    open: number;
    previousClose: number;
    volume: number;
  },
  source: 'websocket' | 'api' | 'cache' = 'api',
  timestamp: number = Date.now(),
): Promise<void> => {
  await originalUpdateLatestQuote(symbol, quote, source, timestamp);

  const stockQuote: StockQuote = {
    symbol,
    currentPrice: quote.currentPrice,
    change: quote.change,
    changePercent: quote.changePercent,
    highPrice: quote.high,
    lowPrice: quote.low,
    openPrice: quote.open,
    previousClose: quote.previousClose,
    volume: quote.volume,
    timestamp: Math.floor(timestamp / 1000), // Convert ms to seconds
  };
  broadcastToSymbol(symbol, stockQuote);
};

// One shutdown step: bounded by a timeout, and a failure never blocks the
// remaining steps. Returns whether the step completed.
async function shutdownStep<T>(
  label: string,
  fn: () => Promise<T>,
  timeoutMs: number,
): Promise<{ ok: boolean; value?: T }> {
  logger.info(`[Shutdown] ${label}...`);
  let result: Promise<T>;
  try {
    result = fn();
  } catch (error) {
    logger.error(`[Shutdown] ${label} failed — continuing shutdown:`, error);
    return { ok: false };
  }
  try {
    const value = await withTimeout(result, timeoutMs, label);
    return { ok: true, value };
  } catch (error) {
    logger.error(`[Shutdown] ${label} failed or timed out — continuing shutdown:`, error);
    return { ok: false };
  }
}

// Graceful shutdown handler (B12).
//
// Every step is bounded by a timeout and a failure in one step never blocks
// the rest: a down Redis/DB used to hang shutdown forever (flush commands
// queueing on a dead Redis, `redisService.disconnect()` waiting on a QUIT
// that never answers, `server.close()` never awaited). A watchdog force-exits
// if the whole shutdown runs past SHUTDOWN_TOTAL_TIMEOUT_MS.
//
// Exit code: 0 for a signal-initiated shutdown — an operator stopping the
// process must not look like a crash to the process manager — and 1 for a
// fatal error (uncaught exception / unhandled rejection / failed init), so
// Docker/systemd restarts it.
let shutdownStarted = false;

async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
  if (shutdownStarted) {
    logger.warn(`[Shutdown] Already shutting down; received ${signal} — exiting immediately.`);
    process.exit(exitCode);
    return;
  }
  shutdownStarted = true;

  const watchdog = setTimeout(() => {
    logger.error(`[Shutdown] Shutdown did not finish within ${SHUTDOWN_TOTAL_TIMEOUT_MS}ms — forcing exit.`);
    process.exit(exitCode);
  }, SHUTDOWN_TOTAL_TIMEOUT_MS);

  try {
    logger.info(`\n[Shutdown] Received ${signal}. Starting graceful shutdown...`);

    // Stop the collectors first — no new trades or fetches after this point.
    // The background collector was never stopped here before: its interval
    // kept the event loop alive (and kept collecting) while shutting down.
    backgroundCollector.stop();
    finnhubWebSocketService.stop();
    candleBufferService.stop();

    // Flush L1 cache to Redis, then Redis to TimescaleDB.
    const l1 = await shutdownStep('Flushing L1 cache to Redis', () => candleBufferService.flushL1ToRedis(), SHUTDOWN_FLUSH_TIMEOUT_MS);
    await shutdownStep('Flushing Redis to TimescaleDB', () => candleBufferService.flushRedisToDatabase(), SHUTDOWN_FLUSH_TIMEOUT_MS);

    // Closed-minute bars that never reached Redis are still only in memory
    // (B8). If the DB is reachable, write them there directly; otherwise say
    // exactly what is being lost instead of dropping it silently.
    const { pendingFlushes, l1Buffers } = candleBufferService.getStats();
    if (pendingFlushes > 0) {
      if (databaseService.getConnectionStatus()) {
        const fallback = await shutdownStep('Saving pending bars directly to DB', () => candleBufferService.flushPendingBuffersToDatabase(), SHUTDOWN_FLUSH_TIMEOUT_MS);
        if (fallback.ok && fallback.value !== undefined && fallback.value.lost > 0) {
          logger.error(`[Shutdown] ${fallback.value.lost} closed-minute bar(s) could not be saved — data lost.`);
        }
      } else {
        logger.error(`[Shutdown] ${pendingFlushes} closed-minute bar(s) could not be saved — Redis and DB are both unreachable. Data lost.`);
      }
    }
    // The open-minute buffers are partial bars: they must never reach the DB
    // (see flushRedisToDatabase), so when the L1 flush did not complete they
    // are lost — log that instead of dropping them silently.
    if (!l1.ok && l1Buffers > 0) {
      logger.error(`[Shutdown] ${l1Buffers} open-minute buffer(s) could not be flushed — data lost.`);
    }

    // Close WebSocket server (terminate clients, then await the close).
    wss.clients.forEach((ws) => {
      ws.terminate();
    });
    await shutdownStep('Closing WebSocket server', () => closeWebSocketServer(wss, SHUTDOWN_CLOSE_TIMEOUT_MS), SHUTDOWN_CLOSE_TIMEOUT_MS);

    // Close HTTP server — awaited now: in-flight requests finish instead of
    // being cut off by process.exit. Bounded so a stuck keep-alive
    // connection cannot hang shutdown forever.
    await shutdownStep('Closing HTTP server', () => closeHttpServer(server, SHUTDOWN_CLOSE_TIMEOUT_MS), SHUTDOWN_CLOSE_TIMEOUT_MS);

    await shutdownStep('Disconnecting from Redis', () => redisService.disconnect(), SHUTDOWN_DISCONNECT_TIMEOUT_MS);
    await shutdownStep('Disconnecting from TimescaleDB', () => databaseService.disconnect(), SHUTDOWN_DISCONNECT_TIMEOUT_MS);
  } finally {
    clearTimeout(watchdog);
  }

  logger.info('[Shutdown] All connections closed. Exiting.');
  process.exit(exitCode);
}

// Register shutdown handlers
process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM', 0); });
process.on('SIGINT', () => { void gracefulShutdown('SIGINT', 0); });

// Handle uncaught errors — fatal: shut down and exit non-zero so the
// process manager restarts the process. Previously an uncaught exception
// exited 0 via gracefulShutdown, and an unhandled rejection only logged and
// kept the process running in an unknown state.
process.on('uncaughtException', (error) => {
  logger.error('[Fatal] Uncaught exception:', error);
  void gracefulShutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('[Fatal] Unhandled rejection at:', promise, 'reason:', reason);
  void gracefulShutdown('unhandledRejection', 1);
});

// Initialize services and start server
async function initializeServer(): Promise<void> {
  logger.info('[Init] Connecting to TimescaleDB...');
  const dbConnected = await databaseService.connect();
  if (!dbConnected) {
    logger.error('[Init] Failed to connect to TimescaleDB. Continuing without persistent storage...');
  }

  logger.info('[Init] Connecting to Redis...');
  const redisConnected = await redisService.connect();
  if (!redisConnected) {
    logger.error('[Init] Failed to connect to Redis. Continuing without L2 cache...');
  }

  // Recovery: Check for orphaned data in Redis
  if (dbConnected && redisConnected) {
    logger.info('[Init] Checking for orphaned data to recover...');
    const recovered = await candleBufferService.recoverFromRestart();
    if (recovered > 0) {
      logger.info(`[Init] Recovered ${recovered} candles from previous session`);
    } else {
      logger.info('[Init] No orphaned data found');
    }
  }

  // Start candle buffer persistence timers
  candleBufferService.start();

  // Register callback for historical data updates to broadcast via WebSocket
  setHistoricalUpdateCallback((symbol) => {
    broadcastHistoricalUpdate(symbol);
  });

  // Start background data collection service
  // This runs independently and maximizes API usage for historical data
  backgroundCollector.start();

  // Start Finnhub WebSocket feed (real-time trades) if enabled.
  // While connected, it feeds the candle buffer directly and the background
  // collector pauses its REST polling. Fire-and-forget: the initial session
  // seed is paced and non-blocking.
  finnhubWebSocketService.setOnMinuteUpdate((symbol) => {
    broadcastHistoricalUpdate(symbol);
  });
  finnhubWebSocketService.start().catch((error) => {
    logger.error('[FinnhubWS] Failed to start:', error);
  });

  // Start HTTP server
  server.listen(PORT, () => {
    logger.info(`
╔════════════════════════════════════════════════════════════╗
║                    AIPulse Server                          ║
║         AI Stock Monitoring API with Background Collection ║
╠════════════════════════════════════════════════════════════╣
║  HTTP Server: http://localhost:${PORT}                      ║
║  WebSocket:   ws://localhost:${PORT}/ws                     ║
╠════════════════════════════════════════════════════════════╣
║  Data Layer:                                               ║
║    ${dbConnected ? '✅' : '❌'} TimescaleDB (Persistent Storage)                      ║
║    ${redisConnected ? '✅' : '❌'} Redis (L2 Cache with AOF)                         ║
║    ✅ In-Memory (L1 Cache)                                  ║
╠════════════════════════════════════════════════════════════╣
║  Architecture:                                             ║
║    📊 Background Collector: Auto-runs during market hours  ║
║    📡 WebSocket: Serves from cache (no API calls)          ║
║    🔄 Manual Refresh: POST /api/stocks/:symbol/refresh    ║
╠════════════════════════════════════════════════════════════╣
║  API Endpoints:                                            ║
║    GET  /api/stocks              - All stocks              ║
║    GET  /api/stocks/:symbol      - Specific stock        ║
║    POST /api/stocks/:symbol/refresh - Manual refresh     ║
║    GET  /api/stocks/:symbol/history - Price history      ║
║    GET  /api/health              - Health check            ║
║    GET  /api/rate-limit          - Rate limit status       ║
╠════════════════════════════════════════════════════════════╣
║  Tracked Stocks: ${TRACKED_STOCKS.length} companies                         ║
║  Background Collection: ${backgroundCollector.isActive() ? '✅ RUNNING' : '❌ STOPPED'}          ║
║  Rate Limit: ${finnhubService.getRateLimitConfig().maxCallsPerMinute}/60 calls/min (maximized for history) ║
╚════════════════════════════════════════════════════════════╝
    `);

    if (!finnhubService.isConfigured()) {
      logger.warn('\n⚠️  WARNING: FINNHUB_API_KEY not configured!');
      logger.warn('   Set your API key in backend/.env file');
      logger.warn('   Get a free API key at: https://finnhub.io\n');
    } else {
      logger.info('\n✅ Finnhub API configured');
      logger.info(`   Rate limit: ${finnhubService.getRateLimitStatus().callsRemaining}/${finnhubService.getRateLimitConfig().maxCallsPerMinute} calls available`);
      logger.info('   Three-tier cache: L1 (memory) → L2 (Redis AOF) → L3 (TimescaleDB)\n');

      // Startup cache warm-up for development (fetch fresh data immediately)
      if (process.env.WARM_CACHE_ON_STARTUP === 'true') {
        logger.info('[Startup] Warming cache with fresh data...');
        // Wait a moment for any existing connections to stabilize
        setTimeout(async () => {
          const rateStatus = finnhubService.getRateLimitStatus();
          if (rateStatus.callsRemaining >= TRACKED_STOCKS.length) {
            const quotes = await finnhubService.getQuotes([...TRACKED_STOCKS], { batchSize: 6, delayMs: 500 });
            logger.info(`[Startup] Cache warmed with ${quotes.length} fresh quotes`);
          } else {
            logger.info(`[Startup] Skipping warm-up - rate limit too low (${rateStatus.callsRemaining} remaining)`);
          }
        }, 2000);
      }
    }
  });
}

// Start the server
initializeServer().catch((error) => {
  logger.error('[Fatal] Failed to initialize server:', error);
  process.exit(1);
});

export default app;
