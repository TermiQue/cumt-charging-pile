import { Request, Response, Router } from 'express';
import { config } from '../config';
import { database } from '../db/database';
import { pileRepository } from '../db/pileRepository';
import { detectNearestCampus } from '../domain/geoGroup';
import { createLogger } from '../logger';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import { powerliberService } from '../services/powerliberService';
import { CampusCode } from '../types';

const log = createLogger('API');
export const apiRouter = Router();

const statusQueryLimiter = createIpRateLimiter({
  windowMs: 10000,
  maxRequests: 140,
  message: '查询请求过于密集，请稍后再试',
});

apiRouter.get('/health', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    storage: database.getStorageMode(),
    upstream: powerliberService.getMetrics(),
    timestamp: Date.now(),
  });
});

/**
 * 获取全校 107 台充电桩超轻量静态目录（供跨校区置顶名称解析，避免首屏强耦合加载大体积矢量地图包）
 */
apiRouter.get('/piles/catalog', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json({
    items: pileRepository.getCatalogBriefs(),
  });
});

/**
 * 获取充电桩排序节点列表（基于内存预索引快照，零数据库往返，不触发上游充电桩查询）
 */
apiRouter.get('/piles', (req: Request, res: Response) => {
  try {
    const rawCampus = String(req.query.campus || 'auto').toLowerCase();
    const rawLat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const rawLng = req.query.lng !== undefined ? Number(req.query.lng) : undefined;

    const hasValidGeo =
      rawLat !== undefined &&
      rawLng !== undefined &&
      Number.isFinite(rawLat) &&
      Number.isFinite(rawLng) &&
      Math.abs(rawLat) <= 90 &&
      Math.abs(rawLng) <= 180;

    const recommendedCampus: CampusCode = hasValidGeo
      ? detectNearestCampus(rawLat!, rawLng!)
      : 'nh';

    const targetCampus: CampusCode =
      rawCampus === 'nh' || rawCampus === 'wc' ? rawCampus : recommendedCampus;

    const piles = pileRepository.listPiles(
      targetCampus,
      hasValidGeo ? rawLat : undefined,
      hasValidGeo ? rawLng : undefined
    );

    log.debug('下发充电桩排序节点列表', {
      campus: targetCampus,
      sortBy: hasValidGeo ? 'distance' : 'alphabetical',
      count: piles.length,
    });

    res.setHeader(
      'Cache-Control',
      hasValidGeo ? 'private, no-store' : 'public, max-age=60'
    );
    res.json({
      campus: targetCampus,
      recommendedCampus,
      sortBy: hasValidGeo ? 'distance' : 'alphabetical',
      count: piles.length,
      piles,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('查询充电桩列表异常', { error: msg });
    res.status(500).json({ error: '获取充电桩列表失败' });
  }
});

/**
 * 多用户并发按需懒加载与心跳轮询接口：
 * 内置 5 秒单桩缓冲与在途请求合并（Singleflight），5 秒内多用户查询同一座桩共享同一份结果。
 */
apiRouter.post('/piles/status', statusQueryLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { suids?: unknown; force?: unknown; trigger?: unknown };
    if (!Array.isArray(body?.suids)) {
      res.status(400).json({ error: '参数 suids 必须为数组' });
      return;
    }

    const validSuids = body.suids
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim())
      .filter((s) => pileRepository.isValidSuid(s))
      .slice(0, config.upstream.maxLazyBatchSize);

    res.setHeader('Cache-Control', 'no-store');
    if (validSuids.length === 0) {
      res.json({ statuses: {}, queriedAt: Date.now() });
      return;
    }

    const force = Boolean(body.force);
    const trigger = typeof body.trigger === 'string' ? body.trigger : 'lazy';
    log.debug('处理按需充电桩状态查询', {
      trigger,
      batchSize: validSuids.length,
      force,
    });

    const statuses = await powerliberService.queryBatch(validSuids, force);
    res.json({
      statuses,
      queriedAt: Date.now(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.error('批量懒加载充电桩状态失败', { error: msg });
    res.status(500).json({ error: '查询充电桩实时状态失败' });
  }
});
