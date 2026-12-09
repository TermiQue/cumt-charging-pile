import { NextFunction, Request, Response } from 'express';

interface WindowBucket {
  count: number;
  resetAt: number;
}

/**
 * 零外部依赖的轻量滑动固定窗口 IP 并发限流器，保护上游查询与密码哈希计算免受异常洪峰冲击。
 */
export function createIpRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message: string;
}) {
  const buckets = new Map<string, WindowBucket>();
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
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (cur.count >= options.maxRequests) {
      const retrySec = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: options.message });
      return;
    }

    cur.count += 1;
    next();
  };
}
