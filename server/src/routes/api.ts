import { Request, Response, Router } from 'express';
import { config } from '../config';
import { database } from '../db/database';
import { pileRepository } from '../db/pileRepository';
import { statsRepository } from '../db/statsRepository';
import { detectNearestCampus } from '../domain/geoGroup';
import { createLogger } from '../logger';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import { verifyAuthToken } from '../services/authToken';
import { helpDocService } from '../services/helpDocService';
import {
  ClientBehaviorEventInput,
  mlTelemetryService,
} from '../services/mlTelemetryService';
import { powerliberService } from '../services/powerliberService';
import { qrCodeService } from '../services/qrCodeService';
import { CampusCode } from '../types';
import {
  extractBearerToken,
  extractClientIp,
  isCliProbeUserAgent,
} from '../utils/http';

const log = createLogger('API');
export const apiRouter = Router();

const statusQueryLimiter = createIpRateLimiter({
  name: 'status_query',
  windowMs: 10000,
  maxRequests: 140,
  message: '查询请求过于密集，请稍后再试',
});

const visitReportLimiter = createIpRateLimiter({
  name: 'visit_report',
  windowMs: 60000,
  maxRequests: 30,
  message: '访问统计请求过于频繁',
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
 * 获取使用帮助与网站信息 Markdown 原文（支持 mtime 热更新与 ETag 304 协商）
 */
apiRouter.get('/help', async (req: Request, res: Response) => {
  try {
    const doc = await helpDocService.getPublicDoc();
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', doc.etag);
    if (req.headers['if-none-match'] === doc.etag) {
      res.status(304).end();
      return;
    }
    res.json({
      markdown: doc.markdown,
      updatedAt: doc.updatedAt,
    });
  } catch (err) {
    log.warn('读取 help.md 失败，返回兜底提示', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.json({
      markdown: '# 使用帮助\n\n帮助文档准备中，请稍后查看。',
      updatedAt: Date.now(),
    });
  }
});

/**
 * 记录站点页面访问人次（前端单次进入会话静默上报，服务端内存微批刷盘）
 */
apiRouter.post('/stats/visit', visitReportLimiter, async (req: Request, res: Response) => {
  try {
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    if (isCliProbeUserAgent(ua)) {
      res.status(204).end();
      return;
    }
    const ip = extractClientIp(req);
    await statsRepository.recordSiteVisit(`${ip}|${ua}`);
    res.status(204).end();
  } catch (err) {
    log.warn('记录站点访问人次异常', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(204).end();
  }
});

/**
 * 接收前端上报的用户行为特征序列（支持登录与未登录匿名用户、fetch keepalive 与 sendBeacon）
 */
apiRouter.post('/telemetry/events', statusQueryLimiter, (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      anonId?: unknown;
      sessionKey?: unknown;
      token?: unknown;
      events?: unknown;
    };

    let userId: number | null = null;
    const bearerToken =
      extractBearerToken(req) || (typeof body.token === 'string' ? body.token.trim() : '');

    if (bearerToken) {
      const payload = verifyAuthToken(bearerToken);
      if (payload && Number.isFinite(payload.sub)) {
        userId = payload.sub;
      }
    }

    const events = Array.isArray(body.events)
      ? (body.events as ClientBehaviorEventInput[])
      : [];
    const accepted = mlTelemetryService.recordClientBehaviorEvents(req, userId, events, {
      anonId: typeof body.anonId === 'string' ? body.anonId : undefined,
      sessionKey: typeof body.sessionKey === 'string' ? body.sessionKey : undefined,
    });
    res.status(202).json({ ok: true, accepted });
  } catch {
    res.status(204).end();
  }
});

/**
 * 获取单座充电桩自带标题与提示语的高清二维码卡片 PNG（供微信原生预览识别，支持 ETag 304）
 */
apiRouter.get('/piles/:suid/qrcode-card.png', statusQueryLimiter, (req: Request, res: Response) => {
  try {
    const suid = String(req.params.suid || '').trim();
    const brief = pileRepository.getBriefBySuid(suid);
    if (!brief) {
      res.status(404).end();
      return;
    }

    const asset = qrCodeService.getOrRenderQrCard(brief.suid, brief.name, brief.campusCode);
    res.setHeader('ETag', asset.etag);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (req.headers['if-none-match'] === asset.etag) {
      res.status(304).end();
      return;
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', String(asset.buffer.length));
    res.status(200).send(asset.buffer);
  } catch (err) {
    log.error('生成充电桩微信预览二维码卡片 PNG 失败', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).end();
  }
});

/**
 * 获取单座充电桩真实 HTTPS PNG 二维码图片（Singleflight 去重 + ETag 304）
 */
apiRouter.get(
  '/piles/:suid/qrcode.png',
  statusQueryLimiter,
  async (req: Request, res: Response) => {
    try {
      const suid = String(req.params.suid || '').trim();
      if (!pileRepository.isValidSuid(suid)) {
        res.status(404).end();
        return;
      }

      const asset = await qrCodeService.getOrRenderQrPng(suid);
      res.setHeader('ETag', asset.etag);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      if (req.headers['if-none-match'] === asset.etag) {
        res.status(304).end();
        return;
      }

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Length', String(asset.buffer.length));
      res.status(200).send(asset.buffer);
    } catch (err) {
      log.error('生成充电桩二维码 PNG 失败', {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).end();
    }
  }
);

/**
 * 获取全校充电桩超轻量静态目录（预序列化零拷贝 Buffer + ETag 304）
 */
apiRouter.get('/piles/catalog', (req: Request, res: Response) => {
  const payload = pileRepository.getSerializedCatalog();
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('ETag', payload.etag);
  if (req.headers['if-none-match'] === payload.etag) {
    res.status(304).end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).send(payload.body);
});

/**
 * 获取充电桩排序节点列表（无定位走预序列化零拷贝快路径，有定位走预计算弧度极速距离排序）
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

    if (!hasValidGeo) {
      const targetCampus: CampusCode = rawCampus === 'wc' ? 'wc' : 'nh';
      const payload = pileRepository.getSerializedAlphaList(targetCampus);
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.setHeader('ETag', payload.etag);
      if (req.headers['if-none-match'] === payload.etag) {
        res.status(304).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.status(200).send(payload.body);
      return;
    }

    const recommendedCampus: CampusCode = detectNearestCampus(rawLat!, rawLng!);
    const targetCampus: CampusCode =
      rawCampus === 'nh' || rawCampus === 'wc' ? rawCampus : recommendedCampus;

    const piles = pileRepository.listPiles(targetCampus, rawLat, rawLng);

    log.debug('下发充电桩排序节点列表', {
      campus: targetCampus,
      sortBy: 'distance',
      count: piles.length,
    });

    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      campus: targetCampus,
      recommendedCampus,
      sortBy: 'distance',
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
 * 多用户并发按需懒加载与心跳轮询接口（先去重再截断上限，防止重复项挤掉有效 suid）
 */
apiRouter.post('/piles/status', statusQueryLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { suids?: unknown; trigger?: unknown };
    if (!Array.isArray(body?.suids)) {
      res.status(400).json({ error: '参数 suids 必须为数组' });
      return;
    }

    const uniqueValid: string[] = [];
    const seen = new Set<string>();
    for (const raw of body.suids) {
      if (typeof raw !== 'string') continue;
      const suid = raw.trim();
      if (!seen.has(suid) && pileRepository.isValidSuid(suid)) {
        seen.add(suid);
        uniqueValid.push(suid);
        if (uniqueValid.length >= config.upstream.maxLazyBatchSize) break;
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    if (uniqueValid.length === 0) {
      res.json({ statuses: {}, queriedAt: Date.now() });
      return;
    }

    const trigger = typeof body.trigger === 'string' ? body.trigger : 'lazy';
    log.debug('处理按需充电桩状态查询', {
      trigger,
      batchSize: uniqueValid.length,
    });

    const statuses = await powerliberService.queryBatch(uniqueValid);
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
