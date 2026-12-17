import { NextFunction, Request, Response } from 'express';
import { AppHttpError } from '../errors/AppHttpError';

export const CLI_PROBE_UA_RE = /^(curl|wget|python-urllib|go-http-client)/i;

export function extractClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function extractBearerToken(req: Request): string {
  const authHeader = req.headers.authorization || '';
  return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

export function isCliProbeUserAgent(ua: string): boolean {
  return !ua || CLI_PROBE_UA_RE.test(ua);
}

export function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function asyncHandler<TReq extends Request = Request>(
  fn: (req: TReq, res: Response, next: NextFunction) => Promise<void> | void
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as TReq, res, next)).catch(next);
  };
}

interface ErrorLoggerLike {
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function sendHttpError(
  res: Response,
  err: unknown,
  fallbackMsg: string,
  logger: ErrorLoggerLike,
  contextMeta?: Record<string, unknown>
): void {
  if (err instanceof AppHttpError) {
    if (err.statusCode >= 429 || err.statusCode === 401 || err.statusCode === 403) {
      logger.warn(`业务风控或鉴权拦截: ${err.message}`, {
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
  logger.error(fallbackMsg, { err, ...contextMeta });
  if (!res.headersSent) {
    res.status(500).json({ error: fallbackMsg });
  }
}
