import crypto from 'crypto';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

export type LogLevelName = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

interface SecretsFileSchema {
  smtp?: {
    host?: string;
    port?: number;
    secure?: boolean;
    user?: string;
    pass?: string;
    fromName?: string;
  };
  auth?: {
    jwtSecret?: string;
    tokenExpiresDays?: number;
  };
}

let cachedSecretsFilePath: string | null = null;

export function resolveSecretsFilePath(): string {
  if (cachedSecretsFilePath) {
    return cachedSecretsFilePath;
  }
  const candidates = [
    process.env.SECRETS_FILE_PATH ? path.resolve(process.env.SECRETS_FILE_PATH) : '',
    path.resolve(__dirname, '../secrets.config.json'),
    path.resolve(process.cwd(), 'secrets.config.json'),
  ].filter(Boolean);

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      cachedSecretsFilePath = filePath;
      return filePath;
    }
  }
  cachedSecretsFilePath = candidates[0] || path.resolve(__dirname, '../secrets.config.json');
  return cachedSecretsFilePath;
}

function loadSecretsFile(): SecretsFileSchema {
  const filePath = resolveSecretsFilePath();
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as SecretsFileSchema;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.error(`[Config] 解析密钥配置文件失败 (${filePath}):`, err);
    }
    return {};
  }
}

const secrets = loadSecretsFile();

export const config = {
  port: Number(process.env.PORT || 3001),
  host: process.env.HOST || '127.0.0.1',
  logLevel: (process.env.LOG_LEVEL || 'INFO').toUpperCase() as LogLevelName,

  logging: {
    dir: process.env.LOG_DIR
      ? path.resolve(process.env.LOG_DIR)
      : path.resolve(__dirname, '../logs'),
    enableFile: process.env.LOG_TO_FILE !== 'false',
    appRetentionDays: Math.max(1, Number(process.env.LOG_APP_RETENTION_DAYS || 14)),
    errorRetentionDays: Math.max(3, Number(process.env.LOG_ERROR_RETENTION_DAYS || 30)),
    maxFileSizeBytes: Math.max(
      5 * 1024 * 1024,
      Number(process.env.LOG_MAX_FILE_MB || 50) * 1024 * 1024
    ),
    slowRequestMs: Math.max(200, Number(process.env.LOG_SLOW_REQUEST_MS || 1500)),
    digestIntervalMs: Math.max(
      60000,
      Number(process.env.LOG_DIGEST_MINUTES || 30) * 60 * 1000
    ),
  },

  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'cumt_charging',
    poolSize: Math.max(4, Number(process.env.DB_POOL_SIZE || 16)),
    allowSeedFallback: process.env.DB_FALLBACK_SEED !== 'false',
  },

  smtp: {
    host: process.env.SMTP_HOST || secrets.smtp?.host || 'smtpdm.aliyun.com',
    port: Number(process.env.SMTP_PORT || secrets.smtp?.port || 465),
    secure:
      process.env.SMTP_SECURE !== undefined
        ? process.env.SMTP_SECURE !== 'false'
        : (secrets.smtp?.secure ?? true),
    user: process.env.SMTP_USER || secrets.smtp?.user || '',
    pass: process.env.SMTP_PASS || secrets.smtp?.pass || '',
    fromName: process.env.SMTP_FROM_NAME || secrets.smtp?.fromName || '拉煤车主 Tool',
  },

  auth: {
    jwtSecret:
      process.env.JWT_SECRET ||
      secrets.auth?.jwtSecret ||
      crypto.randomBytes(32).toString('hex'),
    tokenExpiresDays: Number(
      process.env.JWT_EXPIRES_DAYS || secrets.auth?.tokenExpiresDays || 30
    ),
    userSessionCacheMs: 15000,
    rateLimit: {
      cooldownSeconds: 60,
      maxPerEmailPerDay: 6,
      maxPerIpPerHour: 10,
      maxGlobalPerHour: 120,
      codeExpireMinutes: 10,
      maxVerifyFailuresPerWindow: 5,
    },
  },

  admin: {
    sessionExpiresHours: Math.max(1, Number(process.env.ADMIN_SESSION_HOURS || 12)),
  },

  upstream: {
    apiUrl:
      process.env.POWERLIBER_API_URL || 'https://api.powerliber.com/client/1/device/detail',
    maxConcurrency: Math.max(1, Number(process.env.UPSTREAM_MAX_CONCURRENCY || 8)),
    adminMaxConcurrency: Math.max(1, Number(process.env.UPSTREAM_ADMIN_MAX_CONCURRENCY || 4)),
    maxQueueSize: Math.max(20, Number(process.env.UPSTREAM_MAX_QUEUE_SIZE || 240)),
    timeoutMs: Math.max(1500, Number(process.env.UPSTREAM_TIMEOUT_MS || 5500)),
    // 单座充电桩查询缓冲时间：默认 5000ms（5 秒内所有用户并发或重复请求均直接返回同一缓冲结果）
    pileBufferMs: Math.max(1000, Number(process.env.UPSTREAM_PILE_BUFFER_MS || 5000)),
    staleFallbackMs: Math.max(10000, Number(process.env.UPSTREAM_STALE_FALLBACK_MS || 120000)),
    errorCooldownMs: Math.max(500, Number(process.env.UPSTREAM_ERROR_COOLDOWN_MS || 2000)),
    maxLazyBatchSize: Math.max(1, Number(process.env.MAX_LAZY_BATCH_SIZE || 20)),
  },

  staticClientDir: process.env.STATIC_CLIENT_DIR
    ? path.resolve(process.env.STATIC_CLIENT_DIR)
    : path.resolve(__dirname, '../../client/dist'),
};
