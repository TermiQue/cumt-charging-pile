import { Router } from 'express';
import { requireAdminAuth } from '../../middleware/adminAuthMiddleware';
import { adminAuthRoutes } from './authRoutes';
import { adminDatabaseRoutes } from './databaseRoutes';
import { adminHelpRoutes } from './helpRoutes';
import { adminMlRoutes } from './mlRoutes';
import { adminOverviewRoutes } from './overviewRoutes';
import { adminPilesRoutes } from './pilesRoutes';
import { adminSystemRoutes } from './systemRoutes';
import { adminUsersRoutes } from './usersRoutes';

export const adminRouter = Router();

// 所有管理后台接口统一禁止中间代理与浏览器缓存
adminRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

adminRouter.use(adminAuthRoutes);

// 以下所有后台业务接口统一要求有效管理员会话
adminRouter.use(requireAdminAuth);

adminRouter.use(adminOverviewRoutes);
adminRouter.use(adminPilesRoutes);
adminRouter.use(adminUsersRoutes);
adminRouter.use(adminSystemRoutes);
adminRouter.use(adminMlRoutes);
adminRouter.use(adminHelpRoutes);
adminRouter.use(adminDatabaseRoutes);
