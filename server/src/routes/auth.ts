import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import { config } from '../config';
import { authRepository } from '../db/authRepository';
import { AppHttpError } from '../db/errors';
import { guestActivityRepository } from '../db/guestActivityRepository';
import {
  LocalActivitySyncInput,
  UsageActionType,
  userActivityRepository,
} from '../db/userActivityRepository';
import { createLogger, setLogContextUser } from '../logger';
import {
  AuthenticatedRequest,
  extractValidAnonId,
  requireAuth,
  requireUserOrGuest,
  SessionActorRequest,
} from '../middleware/authMiddleware';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import { hashPassword, signAuthToken, verifyPassword } from '../services/authToken';
import { mailService } from '../services/mailService';
import { CampusCode } from '../types';

const log = createLogger('AuthAPI');
export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_ACTIONS = new Set<UsageActionType>([
  'launch_miniprogram',
  'expand',
  'inspect_port',
  'search_hit',
  'refresh_focus',
  'map_group',
]);

const authAttemptLimiter = createIpRateLimiter({
  name: 'auth_attempt',
  windowMs: 60000,
  maxRequests: 25,
  message: '认证请求过于频繁，请 1 分钟后再试',
});

const activityWriteLimiter = createIpRateLimiter({
  name: 'activity_write',
  windowMs: 60000,
  maxRequests: 140,
  message: '个性化配置请求过于频繁，请稍后再试',
});

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function validateEmail(email: string): boolean {
  return (
    email.length >= 5 &&
    email.length <= 120 &&
    EMAIL_RE.test(email) &&
    !/[\r\n]/.test(email)
  );
}

function handleRouteError(
  res: Response,
  err: unknown,
  fallbackMsg: string,
  contextMeta?: Record<string, unknown>
): void {
  if (err instanceof AppHttpError) {
    if (err.statusCode >= 429 || err.statusCode === 401 || err.statusCode === 403) {
      log.warn(`业务风控或鉴权拦截: ${err.message}`, {
        statusCode: err.statusCode,
        ...contextMeta,
      });
    }
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.extra || {}),
    });
    return;
  }
  log.error(fallbackMsg, { err, ...contextMeta });
  res.status(500).json({ error: fallbackMsg });
}

authRouter.post('/auth/send-code', authAttemptLimiter, async (req: Request, res: Response) => {
  const email = normalizeEmail((req.body as { email?: unknown })?.email);
  if (!validateEmail(email)) {
    res.status(400).json({ error: '请输入有效的邮箱地址' });
    return;
  }

  if (!mailService.isConfigured()) {
    res.status(503).json({ error: '邮件服务暂未就绪，请稍后再试' });
    return;
  }

  const clientIp = req.ip || req.socket.remoteAddress || '';
  const code = String(crypto.randomInt(100000, 1000000));
  let codeId: number | null = null;

  try {
    codeId = await authRepository.checkRateLimitAndCreateCode(email, clientIp, code, 'register');
    await mailService.sendVerificationCode(email, code, 'register');
    res.json({
      ok: true,
      cooldownSeconds: config.auth.rateLimit.cooldownSeconds,
      expireMinutes: config.auth.rateLimit.codeExpireMinutes,
    });
  } catch (err) {
    if (codeId !== null && !(err instanceof AppHttpError)) {
      await authRepository.deleteVerificationCode(codeId).catch(() => {});
    }
    handleRouteError(res, err, '验证码邮件发送失败，请检查邮箱地址是否正确');
  }
});

authRouter.post('/auth/register', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; code?: unknown; password?: unknown };
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!validateEmail(email)) {
      res.status(400).json({ error: '请输入有效的邮箱地址' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: '请输入 6 位数字邮箱验证码' });
      return;
    }
    if (password.length < 8 || password.length > 72) {
      res.status(400).json({ error: '密码长度需在 8 到 72 位之间' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const profile = await authRepository.registerWithVerificationCode(email, code, passwordHash);
    const user = { id: profile.id, email: profile.email };

    // 自动合并当前浏览器会话（anon_id）在服务端积累的非注册访客配置与历史
    const anonId = extractValidAnonId(req);
    const mergeRes = await guestActivityRepository.mergeServerGuestDataToUser(anonId, user.id);
    const state = mergeRes.mergedAny
      ? await userActivityRepository.getUserStateSnapshot(user.id)
      : { pinnedSuids: [], searchHistory: { nh: [], wc: [] }, frequencyScores: {} };

    const token = signAuthToken(user);

    setLogContextUser(user.id);
    log.info('新用户注册成功', {
      userId: user.id,
      email,
      mergedGuestAnonId: mergeRes.mergedAny ? anonId : null,
    });
    res.status(201).json({
      token,
      user,
      defaultPage: mergeRes.defaultPage ?? profile.defaultPage,
      defaultSort: mergeRes.defaultSort ?? profile.defaultSort,
      defaultCampus: mergeRes.defaultCampus ?? profile.defaultCampus,
      ...state,
    });
  } catch (err) {
    handleRouteError(res, err, '注册失败，请稍后重试');
  }
});

authRouter.post(
  '/auth/send-reset-code',
  authAttemptLimiter,
  async (req: Request, res: Response) => {
    const email = normalizeEmail((req.body as { email?: unknown })?.email);
    if (!validateEmail(email)) {
      res.status(400).json({ error: '请输入有效的邮箱地址' });
      return;
    }

    if (!mailService.isConfigured()) {
      res.status(503).json({ error: '邮件服务暂未就绪，请稍后再试' });
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || '';
    const code = String(crypto.randomInt(100000, 1000000));
    let codeId: number | null = null;

    try {
      codeId = await authRepository.checkRateLimitAndCreateCode(email, clientIp, code, 'reset');
      await mailService.sendVerificationCode(email, code, 'reset');
      res.json({
        ok: true,
        cooldownSeconds: config.auth.rateLimit.cooldownSeconds,
        expireMinutes: config.auth.rateLimit.codeExpireMinutes,
      });
    } catch (err) {
      if (codeId !== null && !(err instanceof AppHttpError)) {
        await authRepository.deleteVerificationCode(codeId).catch(() => {});
      }
      handleRouteError(res, err, '验证码邮件发送失败，请检查邮箱地址是否正确');
    }
  }
);

authRouter.post('/auth/reset-password', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; code?: unknown; newPassword?: unknown };
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!validateEmail(email)) {
      res.status(400).json({ error: '请输入有效的邮箱地址' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({ error: '请输入 6 位数字验证码' });
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 72) {
      res.status(400).json({ error: '新密码长度需在 8 到 72 位之间' });
      return;
    }

    const passwordHash = await hashPassword(newPassword);
    const profile = await authRepository.resetPasswordWithVerificationCode(
      email,
      code,
      passwordHash
    );
    const user = { id: profile.id, email: profile.email };

    const anonId = extractValidAnonId(req);
    const mergeRes = await guestActivityRepository.mergeServerGuestDataToUser(anonId, user.id);
    const state = await userActivityRepository.getUserStateSnapshot(user.id);
    const token = signAuthToken(user);

    setLogContextUser(user.id);
    log.info('用户通过邮箱验证码重置密码成功', { userId: user.id, email });
    res.json({
      token,
      user,
      defaultPage: mergeRes.defaultPage ?? profile.defaultPage,
      defaultSort: mergeRes.defaultSort ?? profile.defaultSort,
      defaultCampus: mergeRes.defaultCampus ?? profile.defaultCampus,
      ...state,
    });
  } catch (err) {
    handleRouteError(res, err, '重置密码失败，请稍后重试');
  }
});

authRouter.post('/auth/login', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; password?: unknown };
    const email = normalizeEmail(body?.email);
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!validateEmail(email) || !password) {
      res.status(400).json({ error: '请输入邮箱地址与登录密码' });
      return;
    }

    const userRecord = await authRepository.findUserByEmail(email);
    if (!userRecord || userRecord.status !== 1) {
      log.warn('用户登录失败：账号不存在或已禁用', { email });
      res.status(401).json({ error: '邮箱或密码错误' });
      return;
    }

    const ok = await verifyPassword(password, userRecord.passwordHash);
    if (!ok) {
      log.warn('用户登录失败：密码不匹配', { userId: userRecord.id, email });
      res.status(401).json({ error: '邮箱或密码错误' });
      return;
    }

    const anonId = extractValidAnonId(req);
    const mergeRes = await guestActivityRepository.mergeServerGuestDataToUser(
      anonId,
      userRecord.id
    );
    const state = await userActivityRepository.getUserStateSnapshot(userRecord.id);
    const user = { id: userRecord.id, email: userRecord.email };
    const token = signAuthToken(user);

    setLogContextUser(user.id);
    log.info('用户登录成功', {
      userId: user.id,
      email,
      pinCount: state.pinnedSuids.length,
      mergedGuestAnonId: mergeRes.mergedAny ? anonId : null,
    });
    res.json({
      token,
      user,
      defaultPage: mergeRes.defaultPage ?? userRecord.defaultPage,
      defaultSort: mergeRes.defaultSort ?? userRecord.defaultSort,
      defaultCampus: mergeRes.defaultCampus ?? userRecord.defaultCampus,
      ...state,
    });
  } catch (err) {
    handleRouteError(res, err, '登录失败，请稍后重试');
  }
});

authRouter.get('/auth/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const profile = req.authUser!;
    const anonId = extractValidAnonId(req);
    const mergeRes = await guestActivityRepository.mergeServerGuestDataToUser(anonId, profile.id);
    const state = await userActivityRepository.getUserStateSnapshot(profile.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      user: { id: profile.id, email: profile.email },
      defaultPage: mergeRes.defaultPage ?? profile.defaultPage,
      defaultSort: mergeRes.defaultSort ?? profile.defaultSort,
      defaultCampus: mergeRes.defaultCampus ?? profile.defaultCampus,
      ...state,
    });
  } catch (err) {
    handleRouteError(res, err, '获取账号信息失败');
  }
});

/**
 * 获取非注册用户（按浏览器会话标识 X-Anon-Id）在服务端保存的完整个性化状态
 */
authRouter.get('/guest/me', async (req: Request, res: Response) => {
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
    handleRouteError(res, err, '获取访客个性化配置失败');
  }
});

/**
 * 一次性平滑迁移旧版浏览器遗留的 localStorage 访客数据至服务端，随后浏览器不再缓存任何业务配置
 */
authRouter.post('/guest/sync-legacy', activityWriteLimiter, async (req: Request, res: Response) => {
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
    handleRouteError(res, err, '迁移访客配置至服务端失败');
  }
});

authRouter.patch(
  '/auth/password',
  requireAuth,
  authAttemptLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
      const currentPassword =
        typeof body?.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

      if (!currentPassword || !newPassword) {
        res.status(400).json({ error: '请输入当前密码与新密码' });
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 72) {
        res.status(400).json({ error: '新密码长度需在 8 到 72 位之间' });
        return;
      }

      const userRecord = await authRepository.findUserByIdWithHash(req.authUser!.id);
      if (!userRecord) {
        res.status(401).json({ error: '账号不存在' });
        return;
      }

      const match = await verifyPassword(currentPassword, userRecord.passwordHash);
      if (!match) {
        log.warn('用户修改密码失败：当前密码校验未通过', { userId: userRecord.id });
        res.status(400).json({ error: '当前密码不正确' });
        return;
      }

      const nextHash = await hashPassword(newPassword);
      await authRepository.updateUserPassword(userRecord.id, nextHash);
      log.info('用户修改密码成功', { userId: userRecord.id });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, '修改密码失败');
    }
  }
);

authRouter.get('/pins', requireUserOrGuest, async (req: SessionActorRequest, res: Response) => {
  try {
    const actor = req.sessionActor!;
    const pinnedSuids =
      actor.kind === 'user'
        ? await userActivityRepository.listPinnedSuids(actor.user.id)
        : await guestActivityRepository.listPinnedSuids(actor.anonId);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '获取置顶列表失败');
  }
});

authRouter.post(
  '/pins',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const suid =
        typeof (req.body as { suid?: unknown })?.suid === 'string'
          ? String((req.body as { suid: string }).suid).trim()
          : '';
      const actor = req.sessionActor!;
      const pinnedSuids =
        actor.kind === 'user'
          ? await userActivityRepository.pinPile(actor.user.id, suid)
          : await guestActivityRepository.pinPile(actor.anonId, suid);
      res.json({ pinnedSuids });
    } catch (err) {
      handleRouteError(res, err, '置顶充电桩失败');
    }
  }
);

authRouter.delete(
  '/pins/:suid',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const suid = String(req.params.suid || '').trim();
      const actor = req.sessionActor!;
      const pinnedSuids =
        actor.kind === 'user'
          ? await userActivityRepository.unpinPile(actor.user.id, suid)
          : await guestActivityRepository.unpinPile(actor.anonId, suid);
      res.json({ pinnedSuids });
    } catch (err) {
      handleRouteError(res, err, '取消置顶失败');
    }
  }
);

authRouter.patch(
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
      const actor = req.sessionActor!;
      const pinnedSuids =
        actor.kind === 'user'
          ? await userActivityRepository.movePinnedPile(actor.user.id, suid, direction)
          : await guestActivityRepository.movePinnedPile(actor.anonId, suid, direction);
      res.json({ pinnedSuids });
    } catch (err) {
      handleRouteError(res, err, '调整置顶顺序失败');
    }
  }
);

authRouter.post(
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
      const actor = req.sessionActor!;
      if (!keyword) {
        const searchHistory =
          actor.kind === 'user'
            ? await userActivityRepository.getSearchHistory(actor.user.id)
            : await guestActivityRepository.getSearchHistory(actor.anonId);
        res.json({ searchHistory });
        return;
      }
      const searchHistory =
        actor.kind === 'user'
          ? await userActivityRepository.addSearchHistory(actor.user.id, campus, keyword)
          : await guestActivityRepository.addSearchHistory(actor.anonId, campus, keyword);
      res.json({ searchHistory });
    } catch (err) {
      handleRouteError(res, err, '保存搜索记录失败');
    }
  }
);

authRouter.delete(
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
      const actor = req.sessionActor!;
      const searchHistory =
        actor.kind === 'user'
          ? await userActivityRepository.removeSearchHistoryItem(
              actor.user.id,
              campus as CampusCode,
              keyword
            )
          : await guestActivityRepository.removeSearchHistoryItem(
              actor.anonId,
              campus as CampusCode,
              keyword
            );
      res.json({ searchHistory });
    } catch (err) {
      handleRouteError(res, err, '删除搜索记录失败');
    }
  }
);

authRouter.post(
  '/user/sync-local',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = (req.body || {}) as LocalActivitySyncInput & {
        defaultPage?: unknown;
        defaultSort?: unknown;
        defaultCampus?: unknown;
      };
      const patchPage =
        body.defaultPage === 'home' || body.defaultPage === 'map'
          ? body.defaultPage
          : undefined;
      const patchSort =
        body.defaultSort === 'distance' ||
        body.defaultSort === 'alphabetical' ||
        body.defaultSort === 'frequency'
          ? body.defaultSort
          : undefined;
      const patchCampus =
        body.defaultCampus === 'distance' ||
        body.defaultCampus === 'nh' ||
        body.defaultCampus === 'wc'
          ? body.defaultCampus
          : undefined;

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

      const merged = await userActivityRepository.syncLocalActivityToCloud(
        req.authUser!.id,
        body
      );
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
      handleRouteError(res, err, '同步配置数据至云端失败');
    }
  }
);

authRouter.post(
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

      const actor = req.sessionActor!;
      const frequencyScores =
        actor.kind === 'user'
          ? await userActivityRepository.recordPileUsage(actor.user.id, suids, action)
          : await guestActivityRepository.recordPileUsage(actor.anonId, suids, action);
      res.json({ frequencyScores });
    } catch (err) {
      handleRouteError(res, err, '更新查询频率失败');
    }
  }
);

authRouter.delete(
  '/user/search-history/all',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const actor = req.sessionActor!;
      if (actor.kind === 'user') {
        await userActivityRepository.clearSearchHistoryOnly(actor.user.id);
      } else {
        await guestActivityRepository.clearSearchHistoryOnly(actor.anonId);
      }
      res.json({
        ok: true,
        searchHistory: { nh: [], wc: [] },
      });
    } catch (err) {
      handleRouteError(res, err, '清空搜索历史失败');
    }
  }
);

authRouter.delete(
  '/user/frequency',
  activityWriteLimiter,
  requireUserOrGuest,
  async (req: SessionActorRequest, res: Response) => {
    try {
      const actor = req.sessionActor!;
      if (actor.kind === 'user') {
        await userActivityRepository.clearFrequencyStatsOnly(actor.user.id);
      } else {
        await guestActivityRepository.clearFrequencyStatsOnly(actor.anonId);
      }
      res.json({
        ok: true,
        frequencyScores: {},
      });
    } catch (err) {
      handleRouteError(res, err, '清空频率记录失败');
    }
  }
);

authRouter.patch(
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
      if (hasPage && body.defaultPage !== 'home' && body.defaultPage !== 'map') {
        res.status(400).json({ error: '无效的默认起始页选项' });
        return;
      }
      if (
        hasSort &&
        body.defaultSort !== 'distance' &&
        body.defaultSort !== 'alphabetical' &&
        body.defaultSort !== 'frequency'
      ) {
        res.status(400).json({ error: '无效的默认排序选项' });
        return;
      }
      if (
        hasCampus &&
        body.defaultCampus !== 'distance' &&
        body.defaultCampus !== 'nh' &&
        body.defaultCampus !== 'wc'
      ) {
        res.status(400).json({ error: '无效的默认校区选项' });
        return;
      }

      const patch = {
        defaultPage: hasPage ? (body.defaultPage as 'home' | 'map') : undefined,
        defaultSort: hasSort
          ? (body.defaultSort as 'distance' | 'alphabetical' | 'frequency')
          : undefined,
        defaultCampus: hasCampus
          ? (body.defaultCampus as 'distance' | 'nh' | 'wc')
          : undefined,
      };

      const actor = req.sessionActor!;
      const prefs =
        actor.kind === 'user'
          ? await authRepository.updateUserPreferences(actor.user.id, patch)
          : await guestActivityRepository.updateGuestPreferences(actor.anonId, patch);
      res.json({ ok: true, ...prefs });
    } catch (err) {
      handleRouteError(res, err, '保存个人偏好失败');
    }
  }
);
