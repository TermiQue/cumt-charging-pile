import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { config } from './config';
import { database } from './db/database';
import { pileRepository } from './db/pileRepository';
import { statsRepository } from './db/statsRepository';
import { AppHttpError } from './errors/AppHttpError';
import {
  closeLogger,
  createLogger,
  generateRequestId,
  getLogContext,
  runWithLogContext,
} from './logger';
import { activityRouter } from './routes/activity';
import { adminRouter } from './routes/admin';
import { apiRouter } from './routes/api';
import { authRouter } from './routes/auth';
import { mailService } from './services/mailService';
import { mlTelemetryService } from './services/mlTelemetryService';
import {
  computeUpstreamSavedPct,
  powerliberService,
} from './services/powerliberService';
import { extractClientIp } from './utils/http';

const log = createLogger('Server');
const httpLog = createLogger('HTTP');
const monitorLog = createLogger('Monitor');

interface HttpTrafficCounters {
  totalApiRequests: number;
  status2xx3xx: number;
  status4xx: number;
  status429: number;
  status5xx: number;
  slowRequests: number;
  maxDurationMs: number;
}

function createEmptyCounters(): HttpTrafficCounters {
  return {
    totalApiRequests: 0,
    status2xx3xx: 0,
    status4xx: 0,
    status429: 0,
    status5xx: 0,
    slowRequests: 0,
    maxDurationMs: 0,
  };
}

// 高频只读轮询/静态目录/行为埋点接口：正常 2xx 时仅在 DEBUG 级别输出并计入周期摘要，避免刷屏 INFO 日志
const HIGH_FREQ_QUIET_PATHS = new Set<string>([
  '/api/piles/status',
  '/api/piles',
  '/api/piles/catalog',
  '/api/stats/visit',
  '/api/telemetry/events',
  '/api/health',
  '/api/help',
]);

function isHighFrequencyQuietRequest(method: string, reqPath: string): boolean {
  if (HIGH_FREQ_QUIET_PATHS.has(reqPath)) return true;
  if (method === 'GET' && reqPath.startsWith('/api/piles/') && reqPath.endsWith('.png')) {
    return true;
  }
  return false;
}

async function bootstrap(): Promise<void> {
  process.on('unhandledRejection', (reason) => {
    log.error('捕获未处理的 Promise 拒绝 (unhandledRejection)', {
      reason: reason instanceof Error ? reason : String(reason),
    });
  });

  process.on('uncaughtException', (err) => {
    log.fatal('捕获未处理的同步致命异常 (uncaughtException)，进程即将退出', { err });
    process.exit(1);
  });

  // 解耦上游状态拉取与 ML 供需采样：通过事件回调注入而非服务间硬耦合
  powerliberService.setOnFreshStatusListener((status) => {
    mlTelemetryService.recordPileSupplySnapshot(status);
  });

  await database.init();
  await pileRepository.init();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use(cors());

  let digestCounters = createEmptyCounters();
  let lastUpstreamSnapshot = powerliberService.getMetrics();

  // 全链路请求上下文绑定（reqId + 客户端 IP）与分层 HTTP 访问日志
  app.use((req, res, next) => {
    const reqId = generateRequestId(req.headers['x-request-id']);
    const clientIp = extractClientIp(req);
    const fullPath = (req.originalUrl || req.url || req.path).split('?')[0];
    res.setHeader('X-Request-Id', reqId);

    runWithLogContext(
      {
        reqId,
        ip: clientIp,
        method: req.method,
        path: fullPath,
      },
      () => {
        const t0 = Date.now();
        res.on('finish', () => {
          if (!fullPath.startsWith('/api')) return;
          const durationMs = Date.now() - t0;
          const status = res.statusCode;

          mlTelemetryService.recordHttpRequest(req, fullPath, status, durationMs);

          if (
            (fullPath === '/api/admin/logs' || fullPath === '/api/admin/system') &&
            status < 400
          ) {
            return;
          }

          digestCounters.totalApiRequests += 1;
          if (durationMs > digestCounters.maxDurationMs) {
            digestCounters.maxDurationMs = durationMs;
          }
          if (status >= 500) {
            digestCounters.status5xx += 1;
          } else if (status >= 400) {
            digestCounters.status4xx += 1;
            if (status === 429) digestCounters.status429 += 1;
          } else {
            digestCounters.status2xx3xx += 1;
          }

          const isSlow = durationMs >= config.logging.slowRequestMs;
          if (isSlow) {
            digestCounters.slowRequests += 1;
          }

          const ctx = getLogContext();
          const summary = `${req.method} ${fullPath} -> ${status}`;
          const meta: Record<string, unknown> = {
            status,
            durationMs,
            ...(ctx?.userId !== undefined ? { userId: ctx.userId } : {}),
          };

          if (status >= 500) {
            httpLog.error(summary, meta);
          } else if (status === 429 || status === 401 || status === 403) {
            httpLog.warn(summary, meta);
          } else if (isSlow) {
            httpLog.warn(`慢请求告警: ${summary}`, meta);
          } else if (isHighFrequencyQuietRequest(req.method, fullPath)) {
            httpLog.debug(summary, meta);
          } else {
            httpLog.info(summary, meta);
          }
        });

        next();
      }
    );
  });

  app.use(express.json({ limit: '256kb' }));

  app.use('/api/admin', adminRouter);
  app.use('/api', apiRouter);
  app.use('/api', authRouter);
  app.use('/api', activityRouter);

  if (fs.existsSync(config.staticClientDir)) {
    const adminHtmlPath = path.join(config.staticClientDir, 'admin', 'index.html');
    const mainHtmlPath = path.join(config.staticClientDir, 'index.html');
    const hasAdminHtml = fs.existsSync(adminHtmlPath);

    app.use(
      '/assets',
      express.static(path.join(config.staticClientDir, 'assets'), {
        maxAge: '30d',
        immutable: true,
      })
    );
    app.use(
      express.static(config.staticClientDir, {
        maxAge: '1h',
        index: 'index.html',
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );

    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      if (hasAdminHtml && (req.path === '/admin' || req.path.startsWith('/admin/'))) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.sendFile(adminHtmlPath);
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(mainHtmlPath);
    });
  }

  // 全局 Express 异常兜底中间件（支持 AppHttpError、畸形 JSON 及未捕获路由异常）
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppHttpError) {
      if (!res.headersSent) {
        res.status(err.statusCode).json({ error: err.message, ...(err.extra || {}) });
      }
      return;
    }

    const isJsonSyntaxError =
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400;

    if (isJsonSyntaxError) {
      httpLog.warn('客户端请求 JSON 格式非法', {
        method: req.method,
        path: req.path,
      });
      res.status(400).json({ error: '请求体 JSON 格式不正确' });
      return;
    }

    log.error('未捕获的路由异常', {
      method: req.method,
      path: req.path,
      err,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: '服务器内部错误，请稍后重试' });
    }
  });

  const digestTimer = setInterval(() => {
    if (digestCounters.totalApiRequests === 0) return;

    const currentUpstream = powerliberService.getMetrics();
    const deltaHits = currentUpstream.totalBufferHits - lastUpstreamSnapshot.totalBufferHits;
    const deltaCoalesced =
      currentUpstream.totalInflightCoalesced - lastUpstreamSnapshot.totalInflightCoalesced;
    const deltaUpstreamReq =
      currentUpstream.totalUpstreamRequests - lastUpstreamSnapshot.totalUpstreamRequests;
    const deltaUpstreamErr =
      currentUpstream.totalUpstreamErrors - lastUpstreamSnapshot.totalUpstreamErrors;
    const { totalQueries, savedPct } = computeUpstreamSavedPct({
      totalBufferHits: deltaHits,
      totalInflightCoalesced: deltaCoalesced,
      totalUpstreamRequests: deltaUpstreamReq,
    });

    const mem = process.memoryUsage();
    monitorLog.info('周期运行摘要', {
      windowMin: Math.round(config.logging.digestIntervalMs / 60000),
      apiReqs: digestCounters.totalApiRequests,
      ok2xx3xx: digestCounters.status2xx3xx,
      err4xx: digestCounters.status4xx,
      rateLimit429: digestCounters.status429,
      err5xx: digestCounters.status5xx,
      slowReqs: digestCounters.slowRequests,
      maxDurationMs: digestCounters.maxDurationMs,
      pileQueries: totalQueries,
      upstreamFetches: deltaUpstreamReq,
      upstreamErrors: deltaUpstreamErr,
      bufferSavedPct: totalQueries > 0 ? `${savedPct.toFixed(1)}%` : '—',
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    });

    digestCounters = createEmptyCounters();
    lastUpstreamSnapshot = currentUpstream;
  }, config.logging.digestIntervalMs);
  digestTimer.unref();

  const server = app.listen(config.port, config.host, () => {
    log.info('拉煤车主 Tool 后端服务启动成功', {
      url: `http://${config.host}:${config.port}`,
      storage: database.getStorageMode(),
      logLevel: config.logLevel,
      logDir: config.logging.enableFile ? config.logging.dir : 'disabled',
      pileBufferMs: config.upstream.pileBufferMs,
      maxUpstreamConcurrency: config.upstream.maxConcurrency,
      maxLazyBatchSize: config.upstream.maxLazyBatchSize,
    });
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(digestTimer);
    log.info(`收到 ${signal} 信号，开始优雅关闭服务`);

    // 设置 8 秒兜底强制退出，防止长连接挂起阻塞进程退出
    const forceTimer = setTimeout(() => {
      process.exit(1);
    }, 8000);
    forceTimer.unref();

    server.close(async () => {
      await Promise.allSettled([
        statsRepository.flushAndStop(),
        mlTelemetryService.flushAndStop(),
      ]);
      mailService.close();
      await database.close();
      await closeLogger();
      clearTimeout(forceTimer);
      process.exit(0);
    });
    // 立即释放空闲 Keep-Alive 连接（Node 18.2+）
    server.closeIdleConnections?.();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  log.fatal('服务启动崩溃', { err });
  process.exit(1);
});
