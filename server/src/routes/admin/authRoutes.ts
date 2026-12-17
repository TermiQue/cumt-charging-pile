import { Router } from 'express';
import { createLogger } from '../../logger';
import {
  AdminAuthenticatedRequest,
  requireAdminAuth,
} from '../../middleware/adminAuthMiddleware';
import { createIpRateLimiter } from '../../middleware/rateLimiter';
import { adminAuthService } from '../../services/adminAuthService';
import { sendHttpError } from '../../utils/http';

const log = createLogger('AdminAPI');
export const adminAuthRoutes = Router();

const adminLoginLimiter = createIpRateLimiter({
  name: 'admin_login',
  windowMs: 10 * 60 * 1000,
  maxRequests: 12,
  message: '管理员登录尝试过于频繁，请 10 分钟后再试',
});

adminAuthRoutes.post('/auth/login', adminLoginLimiter, async (req, res) => {
  try {
    const body = (req.body || {}) as { username?: unknown; password?: unknown };
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: '请输入管理员账号与密码' });
      return;
    }

    const session = await adminAuthService.login(username, password);
    res.json(session);
  } catch (err) {
    sendHttpError(res, err, '管理员登录失败', log);
  }
});

adminAuthRoutes.get('/auth/me', requireAdminAuth, (req: AdminAuthenticatedRequest, res) => {
  res.json({ admin: req.adminUser! });
});

adminAuthRoutes.patch(
  '/auth/credentials',
  adminLoginLimiter,
  requireAdminAuth,
  async (req: AdminAuthenticatedRequest, res) => {
    try {
      const body = (req.body || {}) as {
        currentPassword?: unknown;
        newUsername?: unknown;
        newPassword?: unknown;
      };
      const currentPassword =
        typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newUsername =
        typeof body.newUsername === 'string' ? body.newUsername.trim() : undefined;
      const newPassword =
        typeof body.newPassword === 'string' ? body.newPassword : undefined;

      if (!currentPassword) {
        res.status(400).json({ error: '请输入当前管理员密码' });
        return;
      }

      const updated = await adminAuthService.updateCredentials({
        currentPassword,
        newUsername,
        newPassword,
      });
      res.json(updated);
    } catch (err) {
      sendHttpError(res, err, '修改管理员账号凭据失败', log);
    }
  }
);
