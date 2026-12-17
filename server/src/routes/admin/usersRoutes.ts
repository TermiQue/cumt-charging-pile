import { Router } from 'express';
import { adminRepository } from '../../db/adminRepository';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { parseBoundedInt, sendHttpError } from '../../utils/http';

const log = createLogger('AdminAPI');
export const adminUsersRoutes = Router();

adminUsersRoutes.get('/users', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    const page = parseBoundedInt(req.query.page, 1, 1, 100000);
    const pageSize = parseBoundedInt(req.query.pageSize, 20, 5, 100);

    const data = await adminRepository.listUsersPaginated({
      q,
      statusFilter,
      page,
      pageSize,
    });
    res.json(data);
  } catch (err) {
    sendHttpError(res, err, '查询注册用户列表失败', log);
  }
});

adminUsersRoutes.patch('/users/:id/status', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const userId = Number(req.params.id);
    const rawStatus = (req.body as { status?: unknown })?.status;
    if (!Number.isInteger(userId) || userId <= 0 || (rawStatus !== 0 && rawStatus !== 1)) {
      res.status(400).json({ error: '无效的用户 ID 或目标状态' });
      return;
    }

    const updated = await adminRepository.updateUserStatus(userId, rawStatus);
    if (!updated) {
      res.status(404).json({ error: '未找到对应的注册用户' });
      return;
    }

    log.info('管理员修改注册用户账号状态', {
      admin: req.adminUser?.username,
      targetUserId: userId,
      nextStatus: rawStatus,
    });

    res.json({ ok: true, id: userId, status: rawStatus });
  } catch (err) {
    sendHttpError(res, err, '更新用户状态失败', log);
  }
});
