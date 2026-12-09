import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { config } from '../config';
import { AppHttpError, authRepository } from '../db/authRepository';
import { createLogger } from '../logger';
import { hashPassword, signAuthToken, verifyAuthToken, verifyPassword } from '../services/authToken';
import { mailService } from '../services/mailService';

const log = createLogger('AuthAPI');
export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

    req.authUser = { id: user.id, email: user.email };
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

/**
 * 发送注册邮箱验证码（带四级防刷限流 + 阿里云 DirectMail SMTP 投递）
 */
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

/**
 * 验证邮箱验证码并注册新账号（注册成功后自动签发登录凭证）
 */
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
      pinnedSuids: [],
    });
  } catch (err) {
    handleRouteError(res, err, '注册失败，请稍后重试');
  }
});

/**
 * 邮箱 + 密码登录
 */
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

    const pinnedSuids = await authRepository.listPinnedSuids(userRecord.id);
    const user = { id: userRecord.id, email: userRecord.email };
    const token = signAuthToken(user);

    log.info('用户登录成功', { userId: user.id, pinCount: pinnedSuids.length });
    res.json({
      token,
      user,
      pinnedSuids,
    });
  } catch (err) {
    handleRouteError(res, err, '登录失败，请稍后重试');
  }
});

/**
 * 恢复当前会话信息与置顶充电桩列表
 */
authRouter.get('/auth/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const user = req.authUser!;
    const pinnedSuids = await authRepository.listPinnedSuids(user.id);
    res.json({
      user,
      pinnedSuids,
    });
  } catch (err) {
    handleRouteError(res, err, '获取账号信息失败');
  }
});

/**
 * 获取用户全部置顶充电桩顺序
 */
authRouter.get('/pins', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const pinnedSuids = await authRepository.listPinnedSuids(req.authUser!.id);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '获取置顶列表失败');
  }
});

/**
 * 新增置顶充电桩
 */
authRouter.post('/pins', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const suid = typeof (req.body as { suid?: unknown })?.suid === 'string'
      ? String((req.body as { suid: string }).suid).trim()
      : '';
    const pinnedSuids = await authRepository.pinPile(req.authUser!.id, suid);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '置顶充电桩失败');
  }
});

/**
 * 取消置顶充电桩
 */
authRouter.delete('/pins/:suid', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const suid = String(req.params.suid || '').trim();
    const pinnedSuids = await authRepository.unpinPile(req.authUser!.id, suid);
    res.json({ pinnedSuids });
  } catch (err) {
    handleRouteError(res, err, '取消置顶失败');
  }
});

/**
 * 调整置顶充电桩上下顺序（同校区内上移 / 下移）
 */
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
