import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { config } from '../config';
import { AppHttpError, authRepository, StartPageMode, UsageActionType } from '../db/authRepository';
import { createLogger } from '../logger';
import { hashPassword, signAuthToken, verifyAuthToken, verifyPassword } from '../services/authToken';
import { mailService } from '../services/mailService';
import { CampusCode } from '../types';

const log = createLogger('AuthAPI');
export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_ACTIONS = new Set<UsageActionType>([
  'expand',
  'inspect_port',
  'search_hit',
  'refresh_focus',
  'map_group',
]);

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function validateEmail(email: string): boolean {
  return email.length >= 5 && email.length <= 120 && EMAIL_RE.test(email) && !/[\r\n]/.test(email);
}

interface AuthenticatedRequest extends Request {
  authUser?: {
    id: number;
    email: string;
    defaultPage: StartPageMode;
  };
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: '请先登录账号' });
      return;
    }

    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({ error: '登录状态已失效，请重新登录' });
      return;
    }

    const user = await authRepository.findUserById(payload.sub);
    if (!user) {
      res.status(401).json({ error: '账号不存在或已被禁用' });
      return;
    }

    req.authUser = { id: user.id, email: user.email, defaultPage: user.defaultPage };
    next();
  } catch (err) {
    log.error('鉴权中间件异常', { error: err instanceof Error ? err.message : String(err) });
    res.status(500).json({ error: '鉴权校验失败' });
  }
}

function handleRouteError(res: Response, err: unknown, fallbackMsg: string): void {
  if (err instanceof AppHttpError) {
    res.status(err.statusCode).json({
      error: err.message,
      ...(err.extra || {}),
    });
    return;
  }
  log.error(fallbackMsg, { error: err instanceof Error ? err.message : String(err) });
  res.status(500).json({ error: fallbackMsg });
}

authRouter.post('/auth/send-code', async (req: Request, res: Response) => {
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
    codeId = await authRepository.checkRateLimitAndCreateCode(email, clientIp, code);
    await mailService.sendVerificationCode(email, code);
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

authRouter.post('/auth/register', async (req: Request, res: Response) => {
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
    const user = await authRepository.registerWithVerificationCode(email, code, passwordHash);
    const token = signAuthToken(user);

    log.info('新用户注册成功', { userId: user.id });
    res.status(201).json({
      token,
      user,
      defaultPage: 'home',
      pinnedSuids: [],
      searchHistory: { nh: [], wc: [] },
      frequencyScores: {},
    });
  } catch (err) {
    handleRouteError(res, err, '注册失败，请稍后重试');
  }
});

/**
 * 忘记密码：发送重置密码邮箱验证码
 */
authRouter.post('/auth/send-reset-code', async (req: Request, res: Response) => {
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
});

/**
 * 忘记密码：校验邮箱验证码并设置新密码（自动登录返回会话）
 */
authRouter.post('/auth/reset-password', async (req: Request, res: Response) => {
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
    const resetUserRecord = await authRepository.resetPasswordWithVerificationCode(
      email,
      code,
      passwordHash
    );
    const user = { id: resetUserRecord.id, email: resetUserRecord.email };
    const [pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      authRepository.listPinnedSuids(user.id),
      authRepository.getSearchHistory(user.id),
      authRepository.getFrequencyScores(user.id),
    ]);
    const token = signAuthToken(user);

    log.info('用户通过邮箱验证码重置密码成功', { userId: user.id });
    res.json({
      token,
      user,
      defaultPage: resetUserRecord.defaultPage,
      pinnedSuids,
      searchHistory,
      frequencyScores,
    });
  } catch (err) {
    handleRouteError(res, err, '重置密码失败，请稍后重试');
  }
});

authRouter.post('/auth/login', async (req: Request, res: Response) => {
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
      res.status(401).json({ error: '邮箱或密码错误' });
      return;
    }

    const ok = await verifyPassword(password, userRecord.passwordHash);
    if (!ok) {
      res.status(401).json({ error: '邮箱或密码错误' });
      return;
    }

    const [pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      authRepository.listPinnedSuids(userRecord.id),
      authRepository.getSearchHistory(userRecord.id),
      authRepository.getFrequencyScores(userRecord.id),
    ]);

    const user = { id: userRecord.id, email: userRecord.email };
    const token = signAuthToken(user);

    log.info('用户登录成功', { userId: user.id, pinCount: pinnedSuids.length });
    res.json({
      token,
      user,
      defaultPage: userRecord.defaultPage,
      pinnedSuids,
      searchHistory,
      frequencyScores,
    });
  } catch (err) {
    handleRouteError(res, err, '登录失败，请稍后重试');
  }
});

authRouter.get('/auth/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.authUser!;
    const [pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      authRepository.listPinnedSuids(user.id),
      authRepository.getSearchHistory(user.id),
      authRepository.getFrequencyScores(user.id),
    ]);
    res.json({
      user: { id: user.id, email: user.email },
      defaultPage: user.defaultPage,
      pinnedSuids,
      searchHistory,
      frequencyScores,
    });
  } catch (err) {
    handleRouteError(res, err, '获取账号信息失败');
  }
});

/**
 * 修改账户密码
 */
authRouter.patch('/auth/password', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: '请输入当前密码与新密码' });
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 72) {
      res.status(400).json({ error: '新密码长度需在 8 到 72 位之间' });
      return;
    }

    const userRecord = await authRepository.findUserById(req.authUser!.id);
    if (!userRecord) {
      res.status(401).json({ error: '账号不存在' });
      return;
    }

    const match = await verifyPassword(currentPassword, userRecord.passwordHash);
    if (!match) {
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
});

authRouter.get('/pins', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const pinnedSuids = await authRepository.listPinnedSuids(req.authUser!.id);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '获取置顶列表失败');
  }
});

authRouter.post('/pins', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const suid =
      typeof (req.body as { suid?: unknown })?.suid === 'string'
        ? String((req.body as { suid: string }).suid).trim()
        : '';
    const pinnedSuids = await authRepository.pinPile(req.authUser!.id, suid);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '置顶充电桩失败');
  }
});

authRouter.delete('/pins/:suid', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const suid = String(req.params.suid || '').trim();
    const pinnedSuids = await authRepository.unpinPile(req.authUser!.id, suid);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '取消置顶失败');
  }
});

authRouter.patch('/pins/:suid/move', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const suid = String(req.params.suid || '').trim();
    const direction = (req.body as { direction?: unknown })?.direction;
    if (direction !== 'up' && direction !== 'down') {
      res.status(400).json({ error: '无效的移动方向' });
      return;
    }
    const pinnedSuids = await authRepository.movePinnedPile(req.authUser!.id, suid, direction);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '调整置顶顺序失败');
  }
});

/**
 * 新增或更新单校区搜索历史（南湖/文昌各保留最近 5 条）
 */
authRouter.post('/user/search-history', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body as { campus?: unknown; keyword?: unknown };
    const campus = body?.campus;
    const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : '';
    if (campus !== 'nh' && campus !== 'wc') {
      res.status(400).json({ error: '无效的校区标识' });
      return;
    }
    if (!keyword) {
      const searchHistory = await authRepository.getSearchHistory(req.authUser!.id);
      res.json({ searchHistory });
      return;
    }
    const searchHistory = await authRepository.addSearchHistory(req.authUser!.id, campus, keyword);
    res.json({ searchHistory });
  } catch (err) {
    handleRouteError(res, err, '保存搜索记录失败');
  }
});

/**
 * 删除单条搜索历史
 */
authRouter.delete('/user/search-history', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body as { campus?: unknown; keyword?: unknown };
    const campus = body?.campus;
    const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : '';
    if (campus !== 'nh' && campus !== 'wc') {
      res.status(400).json({ error: '无效的校区标识' });
      return;
    }
    const searchHistory = await authRepository.removeSearchHistoryItem(
      req.authUser!.id,
      campus as CampusCode,
      keyword
    );
    res.json({ searchHistory });
  } catch (err) {
    handleRouteError(res, err, '删除搜索记录失败');
  }
});

/**
 * 上报用户主动查询某充电桩的行为，用于时间衰减频率排序算法
 */
authRouter.post('/user/usage', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body as { suids?: unknown; action?: unknown };
    const suids = Array.isArray(body?.suids)
      ? body.suids.filter((s): s is string => typeof s === 'string')
      : [];
    const rawAction = typeof body?.action === 'string' ? (body.action as UsageActionType) : 'expand';
    const action: UsageActionType = VALID_ACTIONS.has(rawAction) ? rawAction : 'expand';

    const frequencyScores = await authRepository.recordPileUsage(req.authUser!.id, suids, action);
    res.json({ frequencyScores });
  } catch (err) {
    handleRouteError(res, err, '更新查询频率失败');
  }
});

/**
 * 仅清空双校区搜索历史记录（菜单历史记录右侧“清空历史”）
 */
authRouter.delete('/user/search-history/all', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await authRepository.clearSearchHistoryOnly(req.authUser!.id);
    res.json({
      ok: true,
      searchHistory: { nh: [], wc: [] },
    });
  } catch (err) {
    handleRouteError(res, err, '清空搜索历史失败');
  }
});

/**
 * 仅清空查询频率统计记录（进入按频率排序后右侧“清空频率记录”）
 */
authRouter.delete('/user/frequency', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await authRepository.clearFrequencyStatsOnly(req.authUser!.id);
    res.json({
      ok: true,
      frequencyScores: {},
    });
  } catch (err) {
    handleRouteError(res, err, '清空频率记录失败');
  }
});

/**
 * 更新账户个性化偏好（如默认起始页：列表 home / 地图 map）
 */
authRouter.patch('/user/preferences', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawPage = (req.body as { defaultPage?: unknown })?.defaultPage;
    if (rawPage !== 'home' && rawPage !== 'map') {
      res.status(400).json({ error: '无效的默认起始页选项' });
      return;
    }
    const defaultPage = await authRepository.updateUserDefaultPage(req.authUser!.id, rawPage);
    res.json({ ok: true, defaultPage });
  } catch (err) {
    handleRouteError(res, err, '保存个人偏好失败');
  }
});

/**
 * 一键清空用户搜索记录与频率历史
 */
authRouter.delete('/user/history', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    await authRepository.clearUserHistory(req.authUser!.id);
    res.json({
      ok: true,
      searchHistory: { nh: [], wc: [] },
      frequencyScores: {},
    });
  } catch (err) {
    handleRouteError(res, err, '清空历史失败');
  }
});
