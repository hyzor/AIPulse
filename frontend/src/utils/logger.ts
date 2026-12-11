/**
 * Levelled logger for the frontend (browser-safe).
 *
 * Same API as the backend logger in `backend/src/utils/logger.ts`, so log
 * calls look the same on both sides. Every line carries an ISO timestamp
 * and a level, and output goes through the matching `console` method so
 * browser console filtering keeps working. Minimum level via
 * `VITE_LOG_LEVEL` (`debug`|`info`|`warn`|`error`); defaults to `debug`
 * in development and `warn` in production, so production consoles stay
 * quiet except for warnings and errors.
 *
 * Nothing sensitive may be logged through this module: callers must never
 * pass API keys, tokens, secrets, passwords or full environment dumps.
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function parseLevel(value: unknown, fallback: LogLevel): LogLevel {
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') {
    return value;
  }
  return fallback;
}

const minLevel = parseLevel(
  import.meta.env.VITE_LOG_LEVEL,
  import.meta.env.PROD ? 'warn' : 'debug',
);

function formatArg(arg: unknown): string {
  if (arg instanceof Error) {
    return arg.stack ?? `${arg.name}: ${arg.message}`;
  }
  if (typeof arg === 'string') {
    return arg;
  }
  try {
    const json = JSON.stringify(arg);
    return json === undefined ? String(arg) : json;
  } catch {
    return '[Unserializable]';
  }
}

function write(level: LogLevel, message: string, args: unknown[]): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) {
    return;
  }
  const timestamp = new Date().toISOString();
  const parts = args.map(formatArg);
  const suffix = parts.length > 0 ? ` ${parts.join(' ')}` : '';
  const line = `[${timestamp}] [${level.toUpperCase()}] ${message}${suffix}`;
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else if (level === 'debug') {
    console.debug(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug(message: string, ...args: unknown[]): void {
    write('debug', message, args);
  },
  info(message: string, ...args: unknown[]): void {
    write('info', message, args);
  },
  warn(message: string, ...args: unknown[]): void {
    write('warn', message, args);
  },
  error(message: string, ...args: unknown[]): void {
    write('error', message, args);
  },
};
