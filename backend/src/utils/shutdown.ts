import type { Server } from 'http';
import type { WebSocketServer } from 'ws';

// Shutdown budgets (B12). A down Redis/DB used to hang shutdown forever —
// every step is bounded, and the total watchdog force-exits so the process
// can never hang past this point.
export const SHUTDOWN_FLUSH_TIMEOUT_MS = 10_000;
export const SHUTDOWN_CLOSE_TIMEOUT_MS = 5_000;
export const SHUTDOWN_DISCONNECT_TIMEOUT_MS = 5_000;
export const SHUTDOWN_TOTAL_TIMEOUT_MS = 30_000;

/**
 * Race a promise against a timeout. Rejects with a labelled error when the
 * timeout fires first; the timer is cleared as soon as the promise settles.
 * The timer is unref'd so a pending timeout never holds the process open on
 * its own.
 */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`[Shutdown] ${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) { clearTimeout(timer); }
  });
}

/**
 * Close an HTTP server, resolving once in-flight connections drain.
 * Resolves immediately when the server is not listening. Never hangs: the
 * close is bounded by `timeoutMs`.
 */
export function closeHttpServer(server: Server, timeoutMs: number): Promise<void> {
  if (!server.listening) { return Promise.resolve(); }
  return withTimeout(
    new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
    timeoutMs,
    'HTTP server close',
  );
}

/**
 * Close a WebSocket server. Resolves immediately when it is already closed.
 * Bounded by `timeoutMs` like the HTTP close.
 */
export function closeWebSocketServer(wss: WebSocketServer, timeoutMs: number): Promise<void> {
  return withTimeout(
    new Promise<void>((resolve) => {
      wss.close(() => resolve());
    }),
    timeoutMs,
    'WebSocket server close',
  );
}
