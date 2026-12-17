import { NextFunction, Request, Response } from 'express';
import { createLogger } from '../logger';
import { extractClientIp } from '../utils/http';
import { BoundedTtlMap } from '../utils/lruCache';

const log = createLogger('RateLimit');

interface WindowBucket {
  count: number;
  resetAt: number;
  warnedInWindow: boolean;
}

/**
 * 零外部依赖的有界固定窗口 IP 并发限流器：
 * 底层使用 BoundedTtlMap（O(1) 淘汰，杜绝高并发泛洪下的 O(N) 扫描风暴与内存无限增长）。
 */
export function createIpRateLimiter(options: {
  name?: string;
  windowMs: number;
  maxRequests: number;
  message: string;
}) {
  const buckets = new BoundedTtlMap<string, WindowBucket>(4000);
  const limiterName = options.name || 'ip_limiter';

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = extractClientIp(req);
    const cur = buckets.get(ip, now);

    if (!cur || cur.resetAt <= now) {
      buckets.set(
        ip,
        { count: 1, resetAt: now + options.windowMs, warnedInWindow: false },
        options.windowMs,
        now
      );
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
