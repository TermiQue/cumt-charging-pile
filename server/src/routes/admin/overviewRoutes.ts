import { Router } from 'express';
import { adminRepository } from '../../db/adminRepository';
import { pileRepository } from '../../db/pileRepository';
import { statsRepository } from '../../db/statsRepository';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { mlTelemetryService } from '../../services/mlTelemetryService';
import { powerliberService } from '../../services/powerliberService';
import { sendHttpError } from '../../utils/http';
import { summarizeLiveStatuses } from './helpers';

const log = createLogger('AdminAPI');
export const adminOverviewRoutes = Router();

adminOverviewRoutes.get('/overview', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const [siteStats, mlDataset, breakdown] = await Promise.all([
      statsRepository.getAdminStatistics(30),
      mlTelemetryService.getDatasetCounts(),
      adminRepository.getOverviewBreakdown(),
    ]);

    const allPiles = pileRepository.listAllPilesForAdmin();
    const bufferedStatuses = powerliberService.getBufferedStatuses();

    const nhAll = allPiles.filter((p) => p.campus_code === 'nh');
    const wcAll = allPiles.filter((p) => p.campus_code === 'wc');
    const nhActive = nhAll.filter((p) => p.is_active === 1);
    const wcActive = wcAll.filter((p) => p.is_active === 1);

    const campusSupply = {
      nh: {
        totalPiles: nhAll.length,
        activePiles: nhActive.length,
        ...summarizeLiveStatuses(
          nhActive.map((p) => p.suid),
          bufferedStatuses
        ),
      },
      wc: {
        totalPiles: wcAll.length,
        activePiles: wcActive.length,
        ...summarizeLiveStatuses(
          wcActive.map((p) => p.suid),
          bufferedStatuses
        ),
      },
    };

    res.json({
      siteStats,
      mlDataset,
      campusSupply,
      preferenceStats: breakdown.preferenceStats,
      hotPiles: breakdown.hotPiles,
      upstream: powerliberService.getMetrics(),
    });
  } catch (err) {
    sendHttpError(res, err, '获取数据运营看板失败', log);
  }
});
