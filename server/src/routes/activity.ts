import { Request, Response, Router } from 'express';
import { authRepository } from '../db/authRepository';
import { guestActivityRepository } from '../db/guestActivityRepository';
import { userActivityRepository } from '../db/userActivityRepository';
import { createLogger } from '../logger';
import {
  AuthenticatedRequest,
  extractValidAnonId,
  requireAuth,
  requireUserOrGuest,
  SessionActorRequest,
} from '../middleware/authMiddleware';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import { activityService } from '../services/activityService';
import { CampusCode, LocalActivitySyncInput, UsageActionType } from '../types';
import { sendHttpError } from '../utils/http';
import {
  parseCampusPreference,
  parseSortPreference,
  parseStartPage,
} from '../utils/validation';

const log = createLogger('ActivityAPI');
export const activityRouter = Router();

const VALID_ACTIONS = new Set<UsageActionType>([
  'launch_miniprogram',
  'expand',
  'inspect_port',
  'search_hit',
  'refresh_focus',
  'map_group',
]);

const activityWriteLimiter = createIpRateLimiter({
  name: 'activity_write',
  windowMs: 60000,
  maxRequests: 140,
  message: '个性化配置请求过于频繁，请稍后再试',
});

/**
 * 获取非注册用户（按浏览器会话标识 X-Anon-Id）在服务端保存的完整个性化状态
 */
activityRouter.get('/guest/me', async (req: Request, res: Response) => {
  try {
    const anonId = extractValidAnonId(req);
    if (!anonId) {
      res.status(400).json({ error: '缺少有效的浏览器会话标识' });
      return;
    }

    const snapshot = await guestActivityRepository.getGuestSessionSnapshot(anonId);
    res.setHeader('Cache-Control', 'no-store');
    res.json(snapshot);
  } catch (err) {
    sendHttpError(res, err, '获取访客个性化配置失败', log);
  }
});

/**
 * 一次性平滑迁移旧版浏览器遗留的 localStorage 访客数据至服务端
 */
activityRouter.post(
  '/guest/sync-legacy',
  activityWriteLimiter,
  async (req: Request, res: Response) => {
    try {
      const anonId = extractValidAnonId(req);
      if (!anonId) {
        res.status(400).json({ error: '缺少有效的浏览器会话标识' });
        return;
      }

      const body = (req.body || {}) as LocalActivitySyncInput & {
        defaultPage?: unknown;
        defaultSort?: unknown;
        defaultCampus?: unknown;
      };
      const snapshot = await guestActivityRepository.syncLegacyLocalToGuest(anonId, body);
      res.setHeader('Cache-Control', 'no-store');
      res.json(snapshot);
    } catch (err) {
      sendHttpError(res, err, '迁移访客配置至服务端失败', log);
    }
  }
);

activityRouter.get('/pins', requireUserOrGuest, async (req: SessionActorRequest, res: Response) => {
  try {
    const pinnedSuids = await activityService.listPinnedSuids(req.sessionActor!);
    res.json({ pinnedSuids });
  } catch (err) {
    sendHttpError(res, err, '获取置顶列表失败', log);
  }
});

activityRouter.post(
  '/pins',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const suid =
        typeof (req.body as { suid?: unknown })?.suid === 'string'
          ? String((req.body as { suid: string }).suid).trim()
          : '';
      const pinnedSuids = await activityService.pinPile(req.sessionActor!, suid);
      res.json({ pinnedSuids });
    } catch (err) {
      sendHttpError(res, err, '置顶充电桩失败', log);
    }
  }
);

activityRouter.delete(
  '/pins/:suid',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const suid = String(req.params.suid || '').trim();
      const pinnedSuids = await activityService.unpinPile(req.sessionActor!, suid);
      res.json({ pinnedSuids });
    } catch (err) {
      sendHttpError(res, err, '取消置顶失败', log);
    }
  }
);

activityRouter.patch(
  '/pins/:suid/move',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const suid = String(req.params.suid || '').trim();
      const direction = (req.body as { direction?: unknown })?.direction;
      if (direction !== 'up' && direction !== 'down') {
        res.status(400).json({ error: '无效的移动方向' });
        return;
      }
      const pinnedSuids = await activityService.movePinnedPile(req.sessionActor!, suid, direction);
      res.json({ pinnedSuids });
    } catch (err) {
      sendHttpError(res, err, '调整置顶顺序失败', log);
    }
  }
);

activityRouter.post(
  '/user/search-history',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const body = req.body as { campus?: unknown; keyword?: unknown };
      const campus = body?.campus;
      const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : '';
      if (campus !== 'nh' && campus !== 'wc') {
        res.status(400).json({ error: '无效的校区标识' });
        return;
      }
      const searchHistory = keyword
        ? await activityService.addSearchHistory(req.sessionActor!, campus, keyword)
        : await activityService.getSearchHistory(req.sessionActor!);
      res.json({ searchHistory });
    } catch (err) {
      sendHttpError(res, err, '保存搜索记录失败', log);
    }
  }
);

activityRouter.delete(
  '/user/search-history',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const body = req.body as { campus?: unknown; keyword?: unknown };
      const campus = body?.campus;
      const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : '';
      if (campus !== 'nh' && campus !== 'wc') {
        res.status(400).json({ error: '无效的校区标识' });
        return;
      }
      const searchHistory = await activityService.removeSearchHistoryItem(
        req.sessionActor!,
        campus as CampusCode,
        keyword
      );
      res.json({ searchHistory });
    } catch (err) {
      sendHttpError(res, err, '删除搜索记录失败', log);
    }
  }
);

activityRouter.post(
  '/user/sync-local',
  activityWriteLimiter,
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = (req.body || {}) as LocalActivitySyncInput & {
        defaultPage?: unknown;
        defaultSort?: unknown;
        defaultCampus?: unknown;
      };
      const patchPage = parseStartPage(body.defaultPage);
      const patchSort = parseSortPreference(body.defaultSort);
      const patchCampus = parseCampusPreference(body.defaultCampus);

      let effectiveDefaultPage = req.authUser!.defaultPage;
      let effectiveDefaultSort = req.authUser!.defaultSort;
      let effectiveDefaultCampus = req.authUser!.defaultCampus;
      if (patchPage !== undefined || patchSort !== undefined || patchCampus !== undefined) {
        const updatedPrefs = await authRepository.updateUserPreferences(req.authUser!.id, {
          defaultPage: patchPage,
          defaultSort: patchSort,
          defaultCampus: patchCampus,
        });
        effectiveDefaultPage = updatedPrefs.defaultPage;
        effectiveDefaultSort = updatedPrefs.defaultSort;
        effectiveDefaultCampus = updatedPrefs.defaultCampus;
      }

      const merged = await userActivityRepository.syncLocalActivityToCloud(req.authUser!.id, body);
      log.info('已将浏览器遗留配置合并至云端账户', {
        userId: req.authUser!.id,
        defaultPage: effectiveDefaultPage,
        defaultSort: effectiveDefaultSort,
        defaultCampus: effectiveDefaultCampus,
        mergedPins: merged.pinnedSuids.length,
        mergedFreqPiles: Object.keys(merged.frequencyScores).length,
      });
      res.json({
        ...merged,
        defaultPage: effectiveDefaultPage,
        defaultSort: effectiveDefaultSort,
        defaultCampus: effectiveDefaultCampus,
      });
    } catch (err) {
      sendHttpError(res, err, '同步配置数据至云端失败', log);
    }
  }
);

activityRouter.post(
  '/user/usage',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const body = req.body as { suids?: unknown; action?: unknown };
      const suids = Array.isArray(body?.suids)
        ? body.suids.filter((s): s is string => typeof s === 'string')
        : [];
      const rawAction =
        typeof body?.action === 'string' ? (body.action as UsageActionType) : 'expand';
      const action: UsageActionType = VALID_ACTIONS.has(rawAction) ? rawAction : 'expand';

      const frequencyScores = await activityService.recordPileUsage(
        req.sessionActor!,
        suids,
        action
      );
      res.json({ frequencyScores });
    } catch (err) {
      sendHttpError(res, err, '更新查询频率失败', log);
    }
  }
);

activityRouter.delete(
  '/user/search-history/all',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      await activityService.clearSearchHistory(req.sessionActor!);
      res.json({
        ok: true,
        searchHistory: { nh: [], wc: [] },
      });
    } catch (err) {
      sendHttpError(res, err, '清空搜索历史失败', log);
    }
  }
);

activityRouter.delete(
  '/user/frequency',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      await activityService.clearFrequencyStats(req.sessionActor!);
      res.json({
        ok: true,
        frequencyScores: {},
      });
    } catch (err) {
      sendHttpError(res, err, '清空频率记录失败', log);
    }
  }
);

activityRouter.patch(
  '/user/preferences',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const body = (req.body || {}) as {
        defaultPage?: unknown;
        defaultSort?: unknown;
        defaultCampus?: unknown;
      };
      const hasPage = body.defaultPage !== undefined;
      const hasSort = body.defaultSort !== undefined;
      const hasCampus = body.defaultCampus !== undefined;

      if (!hasPage && !hasSort && !hasCampus) {
        res.status(400).json({ error: '未提供有效的个人偏好项' });
        return;
      }

      const defaultPage = hasPage ? parseStartPage(body.defaultPage) : undefined;
      if (hasPage && !defaultPage) {
        res.status(400).json({ error: '无效的默认起始页选项' });
        return;
      }

      const defaultSort = hasSort ? parseSortPreference(body.defaultSort) : undefined;
      if (hasSort && !defaultSort) {
        res.status(400).json({ error: '无效的默认排序选项' });
        return;
      }

      const defaultCampus = hasCampus ? parseCampusPreference(body.defaultCampus) : undefined;
      if (hasCampus && !defaultCampus) {
        res.status(400).json({ error: '无效的默认校区选项' });
        return;
      }

      const prefs = await activityService.updatePreferences(req.sessionActor!, {
        defaultPage,
        defaultSort,
        defaultCampus,
      });
      res.json({ ok: true, ...prefs });
    } catch (err) {
      sendHttpError(res, err, '保存个人偏好失败', log);
    }
  }
);
