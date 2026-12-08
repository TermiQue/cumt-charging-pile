import { Router, Request, Response } from 'express';
import { config } from '../config';
import { detectNearestCampus, pileRepository } from '../db/pileRepository';
import { createLogger } from '../logger';
import { powerliberService } from '../services/powerliberService';
import { CampusCode } from '../types';

const log = createLogger('API');
export const apiRouter = Router();

apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    storage: pileRepository.getStorageMode(),
    upstream: powerliberService.getMetrics(),
    timestamp: Date.now(),
  });
});

/**
 * 获取充电桩排序节点列表（仅返回轻量元数据，不触发上游充电桩查询；前端按顺序懒渲染与懒请求）。
 * - 若携带有效 lat/lng 且未显式锁定 campus（campus=auto），自动根据定位决定默认进入南湖或文昌
 * - 若携带有效 lat/lng，按相对距离从近到远排序；否则按拼音字母序默认排序
 */
apiRouter.get('/piles', async (req: Request, res: Response) => {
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

    const piles = await pileRepository.listPiles(
      targetCampus,
      hasValidGeo ? rawLat : undefined,
      hasValidGeo ? rawLng : undefined
    );

    log.info('下发充电桩排序节点列表', {
      campus: targetCampus,
      sortBy: hasValidGeo ? 'distance' : 'alphabetical',
      count: piles.length,
    });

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
 * 按需懒加载与心跳轮询接口：仅查询前端可见列表与预加载缓冲窗口内的 suid。
 */
apiRouter.post('/piles/status', async (req: Request, res: Response) => {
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
