import { NextFunction, Request, Response } from 'express';
import { createLogger } from '../logger';

const log = createLogger('RateLimit');

interface WindowBucket {
  count: number;
  resetAt: number;
  warnedInWindow: boolean;
}

/**
 * 零外部依赖的轻量滑动固定窗口 IP 并发限流器：
 * 保护上游查询与认证接口免受洪峰冲击，且同一窗口内对单个超限 IP 仅记录一次告警日志（防止日志放大攻击）。
 */
export function createIpRateLimiter(options: {
  name?: string;
  windowMs: number;
  maxRequests: number;
  message: string;
}) {
  const buckets = new Map<string, WindowBucket>();
  const limiterName = options.name || 'ip_limiter';
  let opsSinceSweep = 0;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    opsSinceSweep += 1;
    if (opsSinceSweep >= 500 || buckets.size > 4000) {
      opsSinceSweep = 0;
      for (const [key, b] of buckets.entries()) {
        if (b.resetAt <= now) {
          buckets.delete(key);
        }
      }
    }

    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const cur = buckets.get(ip);

    if (!cur || cur.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs, warnedInWindow: false });
      next();
      return;
    }

    if (cur.count >= options.maxRequests) {
      cur.count += 1;
      const retrySec = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
      if (!cur.warnedInWindow) {
        cur.warnedInWindow = true;
        log.warn('客户端触发接口并发频率限制', {
          limiter: limiterName,
          method: req.method,
          path: req.originalUrl || req.path,
          limit: options.maxRequests,
          windowMs: options.windowMs,
          retryAfterSec: retrySec,
        });
      }
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: options.message });
      return;
    }

    cur.count += 1;
    next();
  };
}
