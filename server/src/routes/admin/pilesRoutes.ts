import { Router } from 'express';
import { adminRepository } from '../../db/adminRepository';
import { pileRepository } from '../../db/pileRepository';
import { createLogger } from '../../logger';
import { AdminAuthenticatedRequest } from '../../middleware/adminAuthMiddleware';
import { createIpRateLimiter } from '../../middleware/rateLimiter';
import { powerliberService } from '../../services/powerliberService';
import { qrCodeService } from '../../services/qrCodeService';
import { AdminPilePatchInput } from '../../types';
import { sendHttpError } from '../../utils/http';
import { parseBrokenPorts } from '../../utils/validation';
import { summarizeLiveStatuses, toAdminPileDto } from './helpers';

const log = createLogger('AdminAPI');
export const adminPilesRoutes = Router();

const inspectLimiter = createIpRateLimiter({
  name: 'admin_inspect',
  windowMs: 60000,
  maxRequests: 15,
  message: '设备巡检触发过于频繁，请稍后再试',
});

adminPilesRoutes.get('/piles', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const records = pileRepository.listAllPilesForAdmin();
    const buffered = powerliberService.getBufferedStatuses();
    const { pinMap, hitMap } = await adminRepository.getPileActivityCounts();

    const items = records.map((r) =>
      toAdminPileDto(r, buffered[r.suid] || null, {
        pinCount: pinMap.get(r.suid) ?? 0,
        hitCount: hitMap.get(r.suid) ?? 0,
      })
    );

    res.json({ total: items.length, items });
  } catch (err) {
    sendHttpError(res, err, '获取充电桩台账列表失败', log);
  }
});

adminPilesRoutes.post('/piles/inspect', inspectLimiter, async (req: AdminAuthenticatedRequest, res) => {
  try {
    const body = (req.body || {}) as { campus?: unknown; force?: unknown; suids?: unknown };
    const rawCampus = typeof body.campus === 'string' ? body.campus.toLowerCase() : 'all';
    const force = Boolean(body.force);

    const allPiles = pileRepository.listAllPilesForAdmin();
    let targetSuids: string[];

    if (Array.isArray(body.suids) && body.suids.length > 0) {
      const allowedSet = new Set(allPiles.map((p) => p.suid));
      targetSuids = body.suids
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter((s) => allowedSet.has(s));
    } else if (rawCampus === 'nh' || rawCampus === 'wc') {
      targetSuids = allPiles.filter((p) => p.campus_code === rawCampus).map((p) => p.suid);
    } else {
      targetSuids = allPiles.map((p) => p.suid);
    }

    const t0 = Date.now();
    const statuses = await powerliberService.inspectAllPiles(targetSuids, force);
    const durationMs = Date.now() - t0;
    const summary = summarizeLiveStatuses(targetSuids, statuses);

    log.info('管理员执行充电桩在线巡检完成', {
      admin: req.adminUser?.username,
      campus: rawCampus,
      force,
      totalChecked: targetSuids.length,
      onlineCount: summary.onlineCount,
      offlineCount: summary.offlineCount,
      faultPileCount: summary.faultPileCount,
      durationMs,
    });

    res.json({
      statuses,
      summary: {
        totalChecked: targetSuids.length,
        ...summary,
        durationMs,
        checkedAt: Date.now(),
      },
    });
  } catch (err) {
    sendHttpError(res, err, '执行充电桩实时巡检失败', log);
  }
});

adminPilesRoutes.patch('/piles/:suid', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const suid = String(req.params.suid || '').trim();
    const existing = pileRepository.findAdminPileBySuid(suid);
    if (!existing) {
      res.status(404).json({ error: '未找到对应的充电桩设备' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const patch: AdminPilePatchInput = {};

    if (typeof body.displayName === 'string') {
      if (!body.displayName.trim()) {
        res.status(400).json({ error: '充电桩显示名称不能为空' });
        return;
      }
      patch.displayName = body.displayName.trim();
    }
    if (typeof body.regionName === 'string') {
      if (!body.regionName.trim()) {
        res.status(400).json({ error: '所属区域名称不能为空' });
        return;
      }
      patch.regionName = body.regionName.trim();
    }
    if (body.campusCode !== undefined) {
      if (body.campusCode !== 'nh' && body.campusCode !== 'wc') {
        res.status(400).json({ error: '无效的校区标识' });
        return;
      }
      patch.campusCode = body.campusCode;
    }
    if (body.longitude !== undefined) {
      const num = Number(body.longitude);
      if (!Number.isFinite(num) || Math.abs(num) > 180) {
        res.status(400).json({ error: '经度数值不合法' });
        return;
      }
      patch.longitude = num;
    }
    if (body.latitude !== undefined) {
      const num = Number(body.latitude);
      if (!Number.isFinite(num) || Math.abs(num) > 90) {
        res.status(400).json({ error: '纬度数值不合法' });
        return;
      }
      patch.latitude = num;
    }
    if (body.mapX !== undefined) {
      const num = Number(body.mapX);
      if (!Number.isFinite(num) || num < 0 || num > 4000) {
        res.status(400).json({ error: '地图 X 坐标不合法' });
        return;
      }
      patch.mapX = num;
    }
    if (body.mapY !== undefined) {
      const num = Number(body.mapY);
      if (!Number.isFinite(num) || num < 0 || num > 4000) {
        res.status(400).json({ error: '地图 Y 坐标不合法' });
        return;
      }
      patch.mapY = num;
    }
    if (typeof body.isActive === 'boolean') {
      patch.isActive = body.isActive;
    }
    if (Array.isArray(body.brokenPorts)) {
      patch.brokenPorts = parseBrokenPorts(body.brokenPorts, existing.port_count || 12);
    }

    const updated = await pileRepository.updatePileFromAdmin(suid, patch);
    if (!updated) {
      res.status(404).json({ error: '未找到对应的充电桩设备' });
      return;
    }

    qrCodeService.invalidate(suid);
    log.info('管理员更新充电桩台账信息', {
      admin: req.adminUser?.username,
      suid,
      displayName: updated.display_name,
      brokenPorts: updated.broken_ports,
      isActive: updated.is_active === 1,
    });

    res.json({
      ok: true,
      pile: toAdminPileDto(updated, powerliberService.getBufferedStatusForPile(updated.suid)),
    });
  } catch (err) {
    sendHttpError(res, err, '更新充电桩台账失败', log);
  }
});
