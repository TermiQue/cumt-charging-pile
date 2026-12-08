import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

export type LogLevelName = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

export const config = {
  port: Number(process.env.PORT || 3001),
  host: process.env.HOST || '127.0.0.1',
  nodeEnv: process.env.NODE_ENV || 'development',
  logLevel: ((process.env.LOG_LEVEL || 'INFO').toUpperCase() as LogLevelName),

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'cumt_charging',
    allowSeedFallback: process.env.DB_FALLBACK_SEED !== 'false',
  },

  upstream: {
    apiUrl: process.env.POWERLIBER_API_URL || 'https://api.powerliber.com/client/1/device/detail',
    maxConcurrency: Math.max(1, Number(process.env.UPSTREAM_MAX_CONCURRENCY || 6)),
    timeoutMs: Number(process.env.UPSTREAM_TIMEOUT_MS || 12000),
    cacheTtlMs: Number(process.env.UPSTREAM_CACHE_TTL_MS || 12000),
    minManualRefreshMs: Number(process.env.UPSTREAM_MIN_MANUAL_MS || 3000),
    maxLazyBatchSize: Number(process.env.MAX_LAZY_BATCH_SIZE || 20),
  },

  staticClientDir: process.env.STATIC_CLIENT_DIR
    ? path.resolve(process.env.STATIC_CLIENT_DIR)
    : path.resolve(__dirname, '../../client/dist'),
};
