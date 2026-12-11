import { logger } from '../utils/logger';

import type { NextFunction, Request, Response } from 'express';

/**
 * Error-handling middleware (4-arg signature so Express routes errors
 * here). Registered after all routes in server.ts.
 *
 * Express 5 forwards rejected promises from async handlers here
 * automatically; in Express 4 those rejections hung the request.
 * Matches the existing error JSON shape used by the route handlers
 * ({ success: false, error, message }) and logs the error server-side.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  logger.error('[Error] Unhandled error:', err);

  if (res.headersSent) {
    next(err);
    return;
  }

  res.status(500).json({
    success: false,
    error: 'Internal server error',
    message: err instanceof Error ? err.message : 'Unknown error',
  });
}
