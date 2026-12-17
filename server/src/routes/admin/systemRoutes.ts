import { Router } from 'express';
import { database } from '../../db/database';
import {
  createLogger,
  getRuntimeLogLevel,
  parseLogLevel,
  setRuntimeLogLevel,
} from '../../logger';
import { listLogFilesSummary, queryLogs } from '../../logging/logQueryService';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { mlTelemetryService } from '../../services/mlTelemetryService';
import {
  computeUpstreamSavedPct,
  powerliberService,
} from '../../services/powerliberService';
import { parseBoundedInt, sendHttpError } from '../../utils/http';

const log = createLogger('AdminAPI');
export const adminSystemRoutes = Router();

adminSystemRoutes.get('/system', (_req: AdminAuthenticatedRequest, res) => {
  const mem = process.memoryUsage();
  const upstream = powerliberService.getMetrics();
  const { totalQueries, savedPct } = computeUpstreamSavedPct(upstream);

  res.json({
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    pid: process.pid,
    storageMode: database.getStorageMode(),
    runtimeLogLevel: getRuntimeLogLevel(),
    memory: {
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMB: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    },
    upstream: {
      ...upstream,
      totalQueries,
      bufferSavedPct: savedPct,
    },
    mlPending: mlTelemetryService.getPendingQueueStatus(),
    serverTime: new Date().toISOString(),
  });
});

adminSystemRoutes.get('/logs', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const minLevel = parseLogLevel(req.query.level) || 'INFO';
    const rawStream = typeof req.query.stream === 'string' ? req.query.stream.trim() : '';
    const stream = rawStream === 'error' || rawStream === 'app' ? rawStream : undefined;
    const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : undefined;
    const reqId = typeof req.query.reqId === 'string' ? req.query.reqId.trim() : undefined;
    const rawUserId =
      req.query.userId !== undefined && String(req.query.userId).trim() !== ''
        ? Number(req.query.userId)
        : undefined;
    const userId =
      rawUserId !== undefined && Number.isFinite(rawUserId) ? rawUserId : undefined;
    const keyword = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
    const limit = parseBoundedInt(req.query.limit, 80, 10, 500);

    const [{ entries, source }, files] = await Promise.all([
      queryLogs({
        stream,
        date,
        minLevel,
        scope,
        reqId,
        userId,
        keyword,
        limit,
      }),
      listLogFilesSummary(),
    ]);

    res.json({
      runtimeLevel: getRuntimeLogLevel(),
      source,
      count: entries.length,
      files,
      entries,
    });
  } catch (err) {
    sendHttpError(res, err, '检索系统日志失败', log);
  }
});

adminSystemRoutes.patch('/logs/level', (req: AdminAuthenticatedRequest, res) => {
  const nextLevel = parseLogLevel((req.body as { level?: unknown })?.level);
  if (!nextLevel) {
    res.status(400).json({
      error: '无效的日志级别，可选值: TRACE, DEBUG, INFO, WARN, ERROR, FATAL',
    });
    return;
  }

  const prevLevel = getRuntimeLogLevel();
  setRuntimeLogLevel(nextLevel);
  log.info('管理员通过控制台切换运行时日志级别', {
    admin: req.adminUser?.username,
    prevLevel,
    nextLevel,
  });
  res.json({ ok: true, prevLevel, currentLevel: nextLevel });
});
