import { NextFunction, Request, Response } from 'express';
import { adminAuthService } from '../services/adminAuthService';
import { extractBearerToken } from '../utils/http';

export interface AdminAuthenticatedRequest extends Request {
  adminUser?: {
    username: string;
    updatedAt: string;
  };
}

export function requireAdminAuth(
  req: AdminAuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const token = extractBearerToken(req);
  const admin = adminAuthService.verifyToken(token);
  if (!admin) {
    res.status(401).json({ error: '管理员会话未登录或已过期，请重新登录' });
    return;
  }

  req.adminUser = admin;
  next();
}
