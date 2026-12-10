import path from 'path';
import { fileURLToPath } from 'url';

import dotenv from 'dotenv';

// Load environment variables BEFORE any service module is imported.
//
// ES-module imports execute in the order they appear, so this file must
// be the first import in server.ts. Service singletons (rateLimiter,
// databaseService, cacheService, backgroundCollector,
// candleBufferService) read process.env in their constructors at import
// time; the previous dotenv.config() call in the body of server.ts ran
// after those imports, so custom DATABASE_URL / CACHE_TTL_SECONDS /
// rate-limit values from .env were silently ignored and defaults used.
// Only FINNHUB_API_KEY worked, because finnhubService reads it lazily.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const envPath = path.resolve(__dirname, '../../.env');

dotenv.config({ path: envPath });
