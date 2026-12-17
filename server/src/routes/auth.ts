import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import { config } from '../config';
import { authRepository } from '../db/authRepository';
import { guestActivityRepository } from '../db/guestActivityRepository';
import { userActivityRepository } from '../db/userActivityRepository';
import { AppHttpError } from '../errors/AppHttpError';
import { createLogger, setLogContextUser } from '../logger';
import {
  AuthenticatedRequest,
  extractValidAnonId,
  requireAuth,
} from '../middleware/authMiddleware';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import { hashPassword, signAuthToken, verifyPassword } from '../services/authToken';
import { mailService } from '../services/mailService';
import { extractClientIp, sendHttpError } from '../utils/http';
import { isValidEmail, normalizeEmail } from '../utils/validation';

const log = createLogger('AuthAPI');
export const authRouter = Router();

const authAttemptLimiter = createIpRateLimiter({
  name: 'auth_attempt',
  windowMs: 60000,
  maxRequests: 25,
  message: '认证请求过于频繁，请 1 分钟后再试',
});

function createSendCodeHandler(purpose: 'register' | 'reset') {
  return async (req: Request, res: Response): Promise<void> => {
    const email = normalizeEmail((req.body as { email?: unknown })?.email);
    if (!isValidEmail(email)) {
      res.status(400).json({ error: '请输入有效的邮箱地址' });
      return;
    }

    if (!mailService.isConfigured()) {
      res.status(503).json({ error: '邮件服务暂未就绪，请稍后再试' });
      return;
    }

    const clientIp = extractClientIp(req);
    const code = String(crypto.randomInt(100000, 1000000));
    let codeId: number | null = null;

    try {
      codeId = await authRepository.checkRateLimitAndCreateCode(email, clientIp, code, purpose);
      await mailService.sendVerificationCode(email, code, purpose);
      res.json({
        ok: true,
        cooldownSeconds: config.auth.rateLimit.cooldownSeconds,
        expireMinutes: config.auth.rateLimit.codeExpireMinutes,
      });
    } catch (err) {
      if (codeId !== null && !(err instanceof AppHttpError)) {
        await authRepository.deleteVerificationCode(codeId).catch(() => {});
      }
      sendHttpError(res, err, '验证码邮件发送失败，请检查邮箱地址是否正确', log);
    }
  };
}

authRouter.post('/auth/send-code', authAttemptLimiter, createSendCodeHandler('register'));
authRouter.post('/auth/send-reset-code', authAttemptLimiter, createSendCodeHandler('reset'));

authRouter.post('/auth/register', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; code?: unknown; password?: unknown };
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!isValidEmail(email)) {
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
    sendHttpError(res, err, '注册失败，请稍后重试', log);
  }
});

authRouter.post('/auth/reset-password', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; code?: unknown; newPassword?: unknown };
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!isValidEmail(email)) {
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
    sendHttpError(res, err, '重置密码失败，请稍后重试', log);
  }
});

authRouter.post('/auth/login', authAttemptLimiter, async (req: Request, res: Response) => {
  try {
    const body = req.body as { email?: unknown; password?: unknown };
    const email = normalizeEmail(body?.email);
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!isValidEmail(email) || !password) {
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
    sendHttpError(res, err, '登录失败，请稍后重试', log);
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
    sendHttpError(res, err, '获取账号信息失败', log);
  }
});

// 限流置于鉴权之前，防止未认证泛洪击穿鉴权与数据库
authRouter.patch(
  '/auth/password',
  authAttemptLimiter,
  requireAuth,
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
      sendHttpError(res, err, '修改密码失败', log);
    }
  }
);
