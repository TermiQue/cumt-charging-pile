import { NextFunction, Request, Response } from 'express';
import { authRepository, UserSessionProfile } from '../db/authRepository';
import { createLogger, setLogContextUser } from '../logger';
import { verifyAuthToken } from '../services/authToken';

const log = createLogger('AuthGuard');

export interface AuthenticatedRequest extends Request {
  authUser?: UserSessionProfile;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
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

    const user = await authRepository.findActiveSessionUser(payload.sub);
    if (!user) {
      log.warn('鉴权拒绝：令牌对应账号不存在或已禁用', { targetUserId: payload.sub });
      res.status(401).json({ error: '账号不存在或已被禁用' });
      return;
    }

    req.authUser = user;
    setLogContextUser(user.id);
    next();
  } catch (err) {
    log.error('鉴权中间件异常', { err });
    res.status(500).json({ error: '鉴权校验失败' });
  }
}
