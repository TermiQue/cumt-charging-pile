import { Router } from 'express';
import { adminRepository } from '../../db/adminRepository';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { parseBoundedInt, sendHttpError } from '../../utils/http';

const log = createLogger('AdminAPI');
export const adminDatabaseRoutes = Router();

adminDatabaseRoutes.get('/database/schema', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const schema = await adminRepository.getDatabaseSchema();
    res.json(schema);
  } catch (err) {
    sendHttpError(res, err, '读取数据库原始表结构失败', log);
  }
});

adminDatabaseRoutes.get(
  '/database/tables/:tableName/rows',
  async (req: AdminAuthenticatedRequest, res) => {
    try {
      const tableName = String(req.params.tableName || '').trim();
      if (!/^[A-Za-z0-9_]{1,64}$/.test(tableName)) {
        res.status(400).json({ error: '无效的物理表名格式' });
        return;
      }

      const pageSize = parseBoundedInt(req.query.pageSize, 50, 10, 200);
      const requestedPage = parseBoundedInt(req.query.page, 1, 1, 1000000);
      const requestedSortBy = String(req.query.sortBy ?? '').trim();
      const rawOrder = String(req.query.sortOrder ?? '').trim().toUpperCase();
      const keyword = String(req.query.q ?? '').trim().slice(0, 120);

      const data = await adminRepository.getTableRowsPaginated({
        tableName,
        requestedPage,
        pageSize,
        requestedSortBy,
        rawOrder,
        keyword,
      });
      res.json(data);
    } catch (err) {
      sendHttpError(res, err, '查询数据表原始内容失败', log);
    }
  }
);
