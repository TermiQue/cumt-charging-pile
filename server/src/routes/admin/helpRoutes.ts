import { Router } from 'express';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { helpDocService } from '../../services/helpDocService';
import { sendHttpError } from '../../utils/http';

const log = createLogger('AdminAPI');
export const adminHelpRoutes = Router();

adminHelpRoutes.get('/help', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const doc = await helpDocService.getRawForAdmin();
    res.json(doc);
  } catch (err) {
    sendHttpError(res, err, '读取帮助文档源码失败', log);
  }
});

adminHelpRoutes.put('/help', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const rawMarkdown = (req.body as { markdown?: unknown })?.markdown;
    if (typeof rawMarkdown !== 'string' || !rawMarkdown.trim()) {
      res.status(400).json({ error: '帮助文档内容不能为空' });
      return;
    }
    if (rawMarkdown.length > 150000) {
      res.status(400).json({ error: '帮助文档内容超出最大长度限制' });
      return;
    }

    const saved = await helpDocService.saveFromAdmin(rawMarkdown);
    log.info('管理员在线更新并发布 help.md 帮助文档', {
      admin: req.adminUser?.username,
      sizeBytes: saved.sizeBytes,
    });

    res.json({
      ok: true,
      updatedAt: saved.updatedAt,
      sizeBytes: saved.sizeBytes,
    });
  } catch (err) {
    sendHttpError(res, err, '保存帮助文档失败', log);
  }
});
