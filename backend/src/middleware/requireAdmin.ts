import { timingSafeEqual } from 'crypto';

import type { NextFunction, Request, Response } from 'express';

/**
 * Gate for admin-only endpoints (cache clear, manual flush, buffer stats).
 *
 * - If ADMIN_SECRET is set, the request must carry a matching
 *   `x-admin-secret` header (compared in constant time). This is the
 *   mode to use in production.
 * - If ADMIN_SECRET is not set (local development), only loopback
 *   requests are allowed, so `curl localhost:3001/...` and the
 *   scripts/test-persistence.* helpers keep working unchanged.
 *   Anything else gets 403 — an unconfigured production deploy does
 *   not silently expose these endpoints to the internet.
 *
 * NOTE: POST /api/stocks/:symbol/refresh is intentionally NOT gated
 * here — the frontend calls it from the browser (stockService.
 * refreshStock), so a secret/localhost rule would break the in-app
 * Refresh button. It is already guarded by its own rate-limit check
 * (serves cached data when fewer than 15 calls remain).
 */
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLoopback(req: Request): boolean {
  const ip = req.ip ?? req.socket.remoteAddress ?? '';
  return LOOPBACK_IPS.has(ip);
}

function secretsMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const secret = process.env.ADMIN_SECRET;

  if (secret) {
    if (secretsMatch(req.header('x-admin-secret') ?? '', secret)) {
      next();
      return;
    }
    res.status(401).json({
      success: false,
      error: 'Unauthorized: a valid x-admin-secret header is required',
    });
    return;
  }

  if (isLoopback(req)) {
    next();
    return;
  }

  res.status(403).json({
    success: false,
    error: 'Forbidden: admin endpoints require ADMIN_SECRET to be set (see .env.example) or a localhost request',
  });
}
