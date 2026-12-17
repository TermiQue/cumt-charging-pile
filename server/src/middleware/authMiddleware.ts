import { NextFunction, Request, Response } from 'express';
import { authRepository, UserSessionProfile } from '../db/authRepository';
import { createLogger, setLogContextUser } from '../logger';
import { verifyAuthToken } from '../services/authToken';
import { extractBearerToken } from '../utils/http';

const log = createLogger('AuthGuard');

export interface AuthenticatedRequest extends Request {
  authUser?: UserSessionProfile;
}

export type SessionActor =
  | { kind: 'user'; user: UserSessionProfile }
  | { kind: 'guest'; anonId: string };

export interface SessionActorRequest extends AuthenticatedRequest {
  sessionActor?: SessionActor;
}

export function extractValidAnonId(req: Request): string | null {
  const raw = req.headers['x-anon-id'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return /^[a-zA-Z0-9_.-]{8,40}$/.test(trimmed) ? trimmed : null;
}

type BearerResolveResult =
  | { ok: true; user: UserSessionProfile }
  | { ok: false; status: number; message: string };

async function resolveUserFromToken(token: string): Promise<BearerResolveResult> {
  const payload = verifyAuthToken(token);
  if (!payload) {
    return { ok: false, status: 401, message: '登录状态已失效，请重新登录' };
  }

  const user = await authRepository.findActiveSessionUser(payload.sub);
  if (!user) {
    log.warn('鉴权拒绝：令牌对应账号不存在或已禁用', { targetUserId: payload.sub });
    return { ok: false, status: 401, message: '账号不存在或已被禁用' };
  }

  return { ok: true, user };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: '请先登录账号' });
      return;
    }

    const resolved = await resolveUserFromToken(token);
    if (!resolved.ok) {
      res.status(resolved.status).json({ error: resolved.message });
      return;
    }

    req.authUser = resolved.user;
    setLogContextUser(resolved.user.id);
    next();
  } catch (err) {
    log.error('鉴权中间件异常', { err });
    res.status(500).json({ error: '鉴权校验失败' });
  }
}

/**
 * 统一用户/访客会话中间件：
 * - 若携带 Bearer 令牌，按已登录用户严格校验（失效返回 401 以通知前端清理令牌）；
 * - 若未登录，提取浏览器会话标识 X-Anon-Id 作为服务端访客身份。
 */
export async function requireUserOrGuest(
  req: SessionActorRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (token) {
      const resolved = await resolveUserFromToken(token);
      if (!resolved.ok) {
        res.status(resolved.status).json({ error: resolved.message });
        return;
      }
      req.authUser = resolved.user;
      req.sessionActor = { kind: 'user', user: resolved.user };
      setLogContextUser(resolved.user.id);
      next();
      return;
    }

    const anonId = extractValidAnonId(req);
    if (!anonId) {
      res.status(400).json({ error: '缺少有效的浏览器会话标识' });
      return;
    }

    req.sessionActor = { kind: 'guest', anonId };
    next();
  } catch (err) {
    log.error('统一会话鉴权中间件异常', { err });
    res.status(500).json({ error: '会话校验失败' });
  }
}
