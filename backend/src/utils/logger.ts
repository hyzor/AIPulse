/**
 * Structured, levelled logger for the backend.
 *
 * Replaces raw `console.*` calls. Every log line carries an ISO timestamp
 * and a level. In development the output is human-readable; in production
 * (`NODE_ENV=production`) each entry is a single JSON line for log
 * aggregation. Minimum level via `LOG_LEVEL` (`debug`|`info`|`warn`|`error`,
 * default `info`).
 *
 * Nothing sensitive may be logged through this module: callers must never
 * pass API keys, tokens, secrets, passwords or full environment dumps.
 * Errors passed as arguments are serialised as `{ name, message, stack }`.
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function parseLevel(value: string | undefined, fallback: LogLevel): LogLevel {
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') {
    return value;
  }
  return fallback;
}

const minLevel = parseLevel(process.env.LOG_LEVEL, 'info');
const isProduction = process.env.NODE_ENV === 'production';

function formatArg(arg: unknown): unknown {
  if (arg instanceof Error) {
    return { name: arg.name, message: arg.message, stack: arg.stack };
  }
  return arg;
}

function stringify(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return '[Unserializable]';
  }
}

function formatHuman(level: LogLevel, timestamp: string, message: string, args: unknown[]): string {
  const parts = args.map((arg) => {
    if (arg instanceof Error) {
      return arg.stack ?? `${arg.name}: ${arg.message}`;
    }
    if (typeof arg === 'string') {
      return arg;
    }
    return stringify(arg);
  });
  const suffix = parts.length > 0 ? ` ${parts.join(' ')}` : '';
  return `[${timestamp}] [${level.toUpperCase()}] ${message}${suffix}`;
}

function write(level: LogLevel, message: string, args: unknown[]): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) {
    return;
  }
  const timestamp = new Date().toISOString();
  if (isProduction) {
    const entry: Record<string, unknown> = { timestamp, level, message };
    if (args.length > 0) {
      entry.meta = args.map(formatArg);
    }
    try {
      console.log(JSON.stringify(entry));
    } catch {
      // A circular (or otherwise unserialisable) arg must never make logging
      // throw — especially from inside a catch block. Fall back to the
      // human-readable line, whose formatter already guards serialisation.
      console.log(formatHuman(level, timestamp, message, args));
    }
    return;
  }
  const line = formatHuman(level, timestamp, message, args);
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
