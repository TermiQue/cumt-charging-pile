import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import { config } from '../config';
import { database } from '../db/database';
import { pileRepository } from '../db/pileRepository';
import { statsRepository } from '../db/statsRepository';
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

const visitReportLimiter = createIpRateLimiter({
  windowMs: 60000,
  maxRequests: 30,
  message: '访问统计请求过于频繁',
});

const adminStatsLimiter = createIpRateLimiter({
  windowMs: 60000,
  maxRequests: 30,
  message: '统计查询过于频繁，请稍后再试',
});

// 基于文件 mtime 的零磁盘开销热加载缓存：替换 server/data/help.md 后无需重启自动生效
let cachedHelpDoc: { mtimeMs: number; markdown: string } | null = null;

// 充电桩微信扫码 PNG 二维码内存缓存（107 台桩总计不足 300KB，零磁盘 I/O）
const pileQrPngCache = new Map<string, Buffer>();

function resolveHelpMarkdownPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../help.md'),
    path.resolve(process.cwd(), 'help.md'),
    path.resolve(process.cwd(), '../help.md'),
    path.resolve(__dirname, '../../data/help.md'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

function verifyAdminKey(provided: string, expected: string): boolean {
  if (!expected || !provided) return false;
  const bufA = Buffer.from(provided, 'utf-8');
  const bufB = Buffer.from(expected, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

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
 * 获取使用帮助与网站信息 Markdown 原文（支持热更新）
 */
apiRouter.get('/help', async (_req: Request, res: Response) => {
  try {
    const filePath = resolveHelpMarkdownPath();
    const stat = await fs.promises.stat(filePath);
    if (!cachedHelpDoc || cachedHelpDoc.mtimeMs !== stat.mtimeMs) {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      cachedHelpDoc = { mtimeMs: stat.mtimeMs, markdown: raw };
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      markdown: cachedHelpDoc.markdown,
      updatedAt: Math.round(stat.mtimeMs),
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
 * 记录站点页面访问人次（前端单次进入会话静默上报，不在前台界面展示）
 */
apiRouter.post('/stats/visit', visitReportLimiter, async (req: Request, res: Response) => {
  try {
    const ua = String(req.headers['user-agent'] || '').slice(0, 120);
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    // 过滤命令行探测脚本，仅统计真实浏览器访问人次
    if (!ua || /^(curl|wget|python-urllib|go-http-client)/i.test(ua)) {
      res.status(204).end();
      return;
    }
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
 * 后台使用人次与累计注册用户统计接口（专供管理员通过 curl 访问）
 */
apiRouter.get('/admin/stats', adminStatsLimiter, async (req: Request, res: Response) => {
  try {
    const expectedKey = config.admin.statsKey;
    if (!expectedKey) {
      res.status(503).json({ error: '服务端尚未配置 admin.statsKey' });
      return;
    }

    const headerKey =
      typeof req.headers['x-admin-key'] === 'string' ? req.headers['x-admin-key'].trim() : '';
    const authHeader =
      typeof req.headers.authorization === 'string' &&
      req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';
    const queryKey = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    const candidate = headerKey || authHeader || queryKey;

    if (!verifyAdminKey(candidate, expectedKey)) {
      res.status(401).json({ error: '无权访问统计接口，请携带有效的 X-Admin-Key' });
      return;
    }

    const snapshot = await statsRepository.getAdminStatistics();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(JSON.stringify(snapshot, null, 2) + '\n');
  } catch (err) {
    log.error('查询站点统计数据失败', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: '获取统计数据失败' });
  }
});

/**
 * 获取单座充电桩真实 HTTPS PNG 二维码图片
 * （iOS 微信 WKWebView 仅对真实 http/https 图片 URL 稳定唤起微信原生「识别图中二维码」菜单，data:image Base64 会降级触发 iOS 系统「共享/拷贝/查询」菜单）
 */
apiRouter.get('/piles/:suid/qrcode.png', statusQueryLimiter, async (req: Request, res: Response) => {
  try {
    const suid = String(req.params.suid || '').trim();
    if (!pileRepository.isValidSuid(suid)) {
      res.status(404).end();
      return;
    }

    let pngBuffer = pileQrPngCache.get(suid);
    if (!pngBuffer) {
      const payloadUrl = `http://iot.rebuildware.com/p/${encodeURIComponent(suid)}`;
      pngBuffer = await QRCode.toBuffer(payloadUrl, {
        type: 'png',
        width: 440,
        margin: 4,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
      pileQrPngCache.set(suid, pngBuffer);
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', String(pngBuffer.length));
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.status(200).send(pngBuffer);
  } catch (err) {
    log.error('生成充电桩二维码 PNG 失败', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).end();
  }
});

/**
 * 获取全校 107 台充电桩超轻量静态目录
 */
apiRouter.get('/piles/catalog', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json({
    items: pileRepository.getCatalogBriefs(),
  });
});

/**
 * 获取充电桩排序节点列表（基于内存预索引快照，零数据库往返）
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
 * 多用户并发按需懒加载与心跳轮询接口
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
