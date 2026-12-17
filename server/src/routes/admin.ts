import { Response, Router } from 'express';
import fs from 'fs';
import { RowDataPacket } from 'mysql2/promise';
import path from 'path';
import { config } from '../config';
import { authRepository } from '../db/authRepository';
import { database } from '../db/database';
import { AppHttpError } from '../db/errors';
import { AdminPilePatchInput, pileRepository } from '../db/pileRepository';
import { statsRepository } from '../db/statsRepository';
import {
  createLogger,
  getRuntimeLogLevel,
  listLogFilesSummary,
  parseLogLevel,
  queryLogs,
  setRuntimeLogLevel,
} from '../logger';
import { createIpRateLimiter } from '../middleware/rateLimiter';
import {
  adminAuthService,
  AdminAuthenticatedRequest,
  requireAdminAuth,
} from '../services/adminAuthService';
import { mlTelemetryService } from '../services/mlTelemetryService';
import { powerliberService } from '../services/powerliberService';
import { CampusCode, PileLiveStatus } from '../types';
import {
  invalidateHelpDocCache,
  invalidatePileQrCache,
  resolveHelpMarkdownPath,
} from './api';

const log = createLogger('AdminAPI');
export const adminRouter = Router();

const adminLoginLimiter = createIpRateLimiter({
  name: 'admin_login',
  windowMs: 10 * 60 * 1000,
  maxRequests: 12,
  message: '管理员登录尝试过于频繁，请 10 分钟后再试',
});

function handleAdminError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof AppHttpError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  log.error(fallbackMessage, { err });
  res.status(500).json({ error: fallbackMessage });
}

function summarizeLiveStatuses(
  suids: string[],
  statuses: Record<string, PileLiveStatus>
): {
  bufferedCount: number;
  onlineCount: number;
  offlineCount: number;
  faultPileCount: number;
  faultPortCount: number;
  availablePorts: number;
  almostFullPorts: number;
  busyPorts: number;
  totalPowerW: number;
} {
  let bufferedCount = 0;
  let onlineCount = 0;
  let offlineCount = 0;
  let faultPileCount = 0;
  let faultPortCount = 0;
  let availablePorts = 0;
  let almostFullPorts = 0;
  let busyPorts = 0;
  let totalPowerW = 0;

  for (const suid of suids) {
    const st = statuses[suid];
    if (!st) continue;
    bufferedCount += 1;
    if (st.online) onlineCount += 1;
    else offlineCount += 1;

    availablePorts += st.availableCount;
    almostFullPorts += st.almostFullCount;
    busyPorts += st.unavailableCount;

    let pileHasFault = false;
    for (const p of st.ports) {
      if (p.statusText === '故障') {
        pileHasFault = true;
        faultPortCount += 1;
      }
      if (p.powerW !== null && p.powerW > 0 && p.barState !== 'available') {
        totalPowerW += p.powerW;
      }
    }
    if (pileHasFault) faultPileCount += 1;
  }

  return {
    bufferedCount,
    onlineCount,
    offlineCount,
    faultPileCount,
    faultPortCount,
    availablePorts,
    almostFullPorts,
    busyPorts,
    totalPowerW: Math.round(totalPowerW),
  };
}

function csvEscapeCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// ============================================================================
// 0. 管理员独立账号鉴权与凭据管理
// ============================================================================

adminRouter.post('/auth/login', adminLoginLimiter, async (req, res) => {
  try {
    const body = (req.body || {}) as { username?: unknown; password?: unknown };
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: '请输入管理员账号与密码' });
      return;
    }

    const session = await adminAuthService.login(username, password);
    res.setHeader('Cache-Control', 'no-store');
    res.json(session);
  } catch (err) {
    handleAdminError(res, err, '管理员登录失败');
  }
});

adminRouter.get('/auth/me', requireAdminAuth, (req: AdminAuthenticatedRequest, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    admin: req.adminUser!,
  });
});

adminRouter.patch(
  '/auth/credentials',
  requireAdminAuth,
  adminLoginLimiter,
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
      res.setHeader('Cache-Control', 'no-store');
      res.json(updated);
    } catch (err) {
      handleAdminError(res, err, '修改管理员账号凭据失败');
    }
  }
);

// 以下所有后台业务接口统一要求有效管理员会话
adminRouter.use(requireAdminAuth);

// ============================================================================
// 1. 数据与运营看板 (/api/admin/overview)
// ============================================================================

adminRouter.get('/overview', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const [siteStats, mlDataset] = await Promise.all([
      statsRepository.getAdminStatistics(30),
      mlTelemetryService.getDatasetCounts(),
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

    const preferenceStats = {
      disabledUsers: 0,
      defaultPage: { home: 0, map: 0 },
      defaultSort: { distance: 0, alphabetical: 0, frequency: 0 },
      defaultCampus: { distance: 0, nh: 0, wc: 0 },
    };

    const hotPiles: Array<{
      suid: string;
      name: string;
      campusCode: CampusCode;
      pinCount: number;
      hitCount: number;
      activeUsers: number;
      miniprogramJumps: number;
    }> = [];

    const pool = database.getPool();
    if (pool) {
      const [[userPrefRows], [hotRows]] = await Promise.all([
        pool.query<RowDataPacket[]>(
          `SELECT status, default_page, default_sort, default_campus, COUNT(*) AS cnt
           FROM users
           GROUP BY status, default_page, default_sort, default_campus`
        ),
        pool.query<RowDataPacket[]>(
          `SELECT
             cp.suid,
             cp.display_name,
             cp.campus_code,
             COALESCE(pin_agg.pin_cnt, 0) AS pin_cnt,
             COALESCE(stat_agg.hit_cnt, 0) AS hit_cnt,
             COALESCE(stat_agg.user_cnt, 0) AS user_cnt,
             COALESCE(mp_agg.mp_cnt, 0) AS mp_cnt
           FROM charging_piles cp
           LEFT JOIN (
             SELECT pile_suid, COUNT(*) AS pin_cnt
             FROM (
               SELECT pile_suid FROM user_pinned_piles
               UNION ALL
               SELECT pile_suid FROM guest_pinned_piles
             ) all_pins
             GROUP BY pile_suid
           ) pin_agg ON pin_agg.pile_suid = cp.suid
           LEFT JOIN (
             SELECT pile_suid, SUM(hit_count) AS hit_cnt, COUNT(*) AS user_cnt
             FROM (
               SELECT pile_suid, hit_count FROM user_pile_stats
               UNION ALL
               SELECT pile_suid, hit_count FROM guest_pile_stats
             ) all_stats
             GROUP BY pile_suid
           ) stat_agg ON stat_agg.pile_suid = cp.suid
           LEFT JOIN (
             SELECT target_suid, COUNT(*) AS mp_cnt
             FROM ml_behavior_events
             WHERE event_type = 'launch_miniprogram' AND target_suid IS NOT NULL
             GROUP BY target_suid
           ) mp_agg ON mp_agg.target_suid = cp.suid
           WHERE COALESCE(pin_agg.pin_cnt, 0) > 0
              OR COALESCE(stat_agg.hit_cnt, 0) > 0
              OR COALESCE(mp_agg.mp_cnt, 0) > 0
           ORDER BY (COALESCE(mp_agg.mp_cnt, 0) * 5 + COALESCE(pin_agg.pin_cnt, 0) * 4 + COALESCE(stat_agg.hit_cnt, 0)) DESC
           LIMIT 12`
        ),
      ]);

      for (const r of userPrefRows) {
        const cnt = Number(r.cnt ?? 0);
        if (Number(r.status) !== 1) {
          preferenceStats.disabledUsers += cnt;
        }
        const dp = r.default_page === 'map' ? 'map' : 'home';
        preferenceStats.defaultPage[dp] += cnt;

        const ds: 'distance' | 'alphabetical' | 'frequency' =
          r.default_sort === 'alphabetical' || r.default_sort === 'frequency'
            ? r.default_sort
            : 'distance';
        preferenceStats.defaultSort[ds] += cnt;

        const dc: 'distance' | 'nh' | 'wc' =
          r.default_campus === 'nh' || r.default_campus === 'wc' ? r.default_campus : 'distance';
        preferenceStats.defaultCampus[dc] += cnt;
      }

      for (const r of hotRows) {
        hotPiles.push({
          suid: String(r.suid),
          name: String(r.display_name),
          campusCode: (r.campus_code === 'wc' ? 'wc' : 'nh') as CampusCode,
          pinCount: Number(r.pin_cnt ?? 0),
          hitCount: Number(r.hit_cnt ?? 0),
          activeUsers: Number(r.user_cnt ?? 0),
          miniprogramJumps: Number(r.mp_cnt ?? 0),
        });
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      siteStats,
      mlDataset,
      campusSupply,
      preferenceStats,
      hotPiles,
      upstream: powerliberService.getMetrics(),
    });
  } catch (err) {
    handleAdminError(res, err, '获取数据运营看板失败');
  }
});

// ============================================================================
// 2. 充电桩设备巡检与台账管理 (/api/admin/piles/*)
// ============================================================================

adminRouter.get('/piles', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const records = pileRepository.listAllPilesForAdmin();
    const buffered = powerliberService.getBufferedStatuses();

    const pinMap = new Map<string, number>();
    const hitMap = new Map<string, number>();

    const pool = database.getPool();
    if (pool) {
      const [[pinRows], [hitRows]] = await Promise.all([
        pool.query<RowDataPacket[]>(
          `SELECT pile_suid, COUNT(*) AS cnt
           FROM (
             SELECT pile_suid FROM user_pinned_piles
             UNION ALL
             SELECT pile_suid FROM guest_pinned_piles
           ) all_pins
           GROUP BY pile_suid`
        ),
        pool.query<RowDataPacket[]>(
          `SELECT pile_suid, SUM(hit_count) AS cnt
           FROM (
             SELECT pile_suid, hit_count FROM user_pile_stats
             UNION ALL
             SELECT pile_suid, hit_count FROM guest_pile_stats
           ) all_stats
           GROUP BY pile_suid`
        ),
      ]);
      for (const r of pinRows) pinMap.set(String(r.pile_suid), Number(r.cnt ?? 0));
      for (const r of hitRows) hitMap.set(String(r.pile_suid), Number(r.cnt ?? 0));
    }

    const items = records.map((r) => ({
      suid: r.suid,
      deviceId: r.device_id,
      campusCode: r.campus_code,
      campusName: r.campus_name,
      regionName: r.region_name,
      groupKey: r.group_key,
      displayName: r.display_name,
      backendName: r.backend_name,
      portCount: r.port_count,
      brokenPorts: r.broken_ports,
      longitude: r.longitude,
      latitude: r.latitude,
      mapX: r.map_x,
      mapY: r.map_y,
      modelCode: r.model_code,
      isActive: r.is_active === 1,
      updatedAt: r.updated_at || null,
      pinCount: pinMap.get(r.suid) ?? 0,
      hitCount: hitMap.get(r.suid) ?? 0,
      liveStatus: buffered[r.suid] || null,
    }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      total: items.length,
      items,
    });
  } catch (err) {
    handleAdminError(res, err, '获取充电桩台账列表失败');
  }
});

adminRouter.post('/piles/inspect', async (req: AdminAuthenticatedRequest, res) => {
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
      targetSuids = allPiles
        .filter((p) => p.campus_code === rawCampus)
        .map((p) => p.suid);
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

    res.setHeader('Cache-Control', 'no-store');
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
    handleAdminError(res, err, '执行充电桩实时巡检失败');
  }
});

adminRouter.patch('/piles/:suid', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const suid = String(req.params.suid || '').trim();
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
    if (body.campusCode === 'nh' || body.campusCode === 'wc') {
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
      patch.brokenPorts = body.brokenPorts
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 24);
    }

    const updated = await pileRepository.updatePileFromAdmin(suid, patch);
    if (!updated) {
      res.status(404).json({ error: '未找到对应的充电桩设备' });
      return;
    }

    invalidatePileQrCache(suid);
    log.info('管理员更新充电桩台账信息', {
      admin: req.adminUser?.username,
      suid,
      displayName: updated.display_name,
      brokenPorts: updated.broken_ports,
      isActive: updated.is_active === 1,
    });

    res.json({
      ok: true,
      pile: {
        suid: updated.suid,
        deviceId: updated.device_id,
        campusCode: updated.campus_code,
        campusName: updated.campus_name,
        regionName: updated.region_name,
        groupKey: updated.group_key,
        displayName: updated.display_name,
        backendName: updated.backend_name,
        portCount: updated.port_count,
        brokenPorts: updated.broken_ports,
        longitude: updated.longitude,
        latitude: updated.latitude,
        mapX: updated.map_x,
        mapY: updated.map_y,
        modelCode: updated.model_code,
        isActive: updated.is_active === 1,
        updatedAt: updated.updated_at || null,
        liveStatus: powerliberService.getBufferedStatusForPile(updated.suid),
      },
    });
  } catch (err) {
    handleAdminError(res, err, '更新充电桩台账失败');
  }
});

// ============================================================================
// 3. 注册用户管理 (/api/admin/users/*)
// ============================================================================

adminRouter.get('/users', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 20)));

    if (!pool) {
      res.json({ total: 0, page, pageSize, items: [] });
      return;
    }

    const whereParts: string[] = [];
    const whereParams: Array<string | number> = [];

    if (statusFilter === '1' || statusFilter === '0') {
      whereParts.push('u.status = ?');
      whereParams.push(Number(statusFilter));
    }
    if (q) {
      if (/^\d+$/.test(q)) {
        whereParts.push('(u.id = ? OR u.email LIKE ?)');
        whereParams.push(Number(q), `%${q}%`);
      } else {
        whereParts.push('u.email LIKE ?');
        whereParams.push(`%${q}%`);
      }
    }

    const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';
    const offset = (page - 1) * pageSize;

    const [[countRows], [userRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`, whereParams),
      pool.query<RowDataPacket[]>(
        `SELECT
           u.id,
           u.email,
           u.status,
           u.default_page,
           u.default_sort,
           u.default_campus,
           DATE_FORMAT(u.created_at, '%Y-%m-%d %H:%i:%s') AS created_at_str,
           COALESCE(p.pin_cnt, 0) AS pin_cnt,
           COALESCE(s.pile_cnt, 0) AS interacted_piles,
           COALESCE(s.hit_cnt, 0) AS total_hits,
           DATE_FORMAT(s.last_act, '%Y-%m-%d %H:%i:%s') AS last_active_str,
           COALESCE(h.kw_cnt, 0) AS search_cnt
         FROM users u
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS pin_cnt
           FROM user_pinned_piles
           GROUP BY user_id
         ) p ON p.user_id = u.id
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS pile_cnt, SUM(hit_count) AS hit_cnt, MAX(last_interacted_at) AS last_act
           FROM user_pile_stats
           GROUP BY user_id
         ) s ON s.user_id = u.id
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS kw_cnt
           FROM user_search_history
           GROUP BY user_id
         ) h ON h.user_id = u.id
         ${whereSql}
         ORDER BY u.id DESC
         LIMIT ? OFFSET ?`,
        [...whereParams, pageSize, offset]
      ),
    ]);

    const items = userRows.map((r) => ({
      id: Number(r.id),
      email: String(r.email),
      status: Number(r.status) === 1 ? 1 : 0,
      defaultPage: r.default_page === 'map' ? 'map' : 'home',
      defaultSort:
        r.default_sort === 'alphabetical' || r.default_sort === 'frequency'
          ? r.default_sort
          : 'distance',
      defaultCampus:
        r.default_campus === 'nh' || r.default_campus === 'wc' ? r.default_campus : 'distance',
      createdAt: String(r.created_at_str || ''),
      pinCount: Number(r.pin_cnt ?? 0),
      interactedPiles: Number(r.interacted_piles ?? 0),
      totalHits: Number(r.total_hits ?? 0),
      lastActiveAt: r.last_active_str ? String(r.last_active_str) : null,
      searchCount: Number(r.search_cnt ?? 0),
    }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      total: Number(countRows[0]?.cnt ?? 0),
      page,
      pageSize,
      items,
    });
  } catch (err) {
    handleAdminError(res, err, '查询注册用户列表失败');
  }
});

adminRouter.patch('/users/:id/status', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    if (!pool) {
      res.status(503).json({ error: '当前处于无数据库降级模式，无法修改用户状态' });
      return;
    }

    const userId = Number(req.params.id);
    const rawStatus = (req.body as { status?: unknown })?.status;
    if (!Number.isInteger(userId) || userId <= 0 || (rawStatus !== 0 && rawStatus !== 1)) {
      res.status(400).json({ error: '无效的用户 ID 或目标状态' });
      return;
    }

    await pool.query('UPDATE users SET status = ? WHERE id = ?', [rawStatus, userId]);
    authRepository.invalidateUserSessionCache(userId);

    log.info('管理员修改注册用户账号状态', {
      admin: req.adminUser?.username,
      targetUserId: userId,
      nextStatus: rawStatus,
    });

    res.json({ ok: true, id: userId, status: rawStatus });
  } catch (err) {
    handleAdminError(res, err, '更新用户状态失败');
  }
});

// ============================================================================
// 4. 日志检索与系统运行监控 (/api/admin/system & /api/admin/logs/*)
// ============================================================================

adminRouter.get('/system', (_req: AdminAuthenticatedRequest, res) => {
  const mem = process.memoryUsage();
  const upstream = powerliberService.getMetrics();
  const totalQueries =
    upstream.totalBufferHits + upstream.totalInflightCoalesced + upstream.totalUpstreamRequests;
  const savedQueries = upstream.totalBufferHits + upstream.totalInflightCoalesced;
  const bufferSavedPct =
    totalQueries > 0 ? Math.round((savedQueries / totalQueries) * 1000) / 10 : 0;

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    uptimeSeconds: Math.round(process.uptime()),
    nodeVersion: process.version,
    pid: process.pid,
    storageMode: database.getStorageMode(),
    runtimeLogLevel: getRuntimeLogLevel(),
    memory: {
      rssMB: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMB: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMB: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    },
    upstream: {
      ...upstream,
      totalQueries,
      bufferSavedPct,
    },
    mlPending: mlTelemetryService.getPendingQueueStatus(),
    serverTime: new Date().toISOString(),
  });
});

adminRouter.get('/logs', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const minLevel = parseLogLevel(req.query.level) || 'INFO';
    const rawStream = typeof req.query.stream === 'string' ? req.query.stream.trim() : '';
    const stream = rawStream === 'error' || rawStream === 'app' ? rawStream : undefined;
    const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : undefined;
    const reqId = typeof req.query.reqId === 'string' ? req.query.reqId.trim() : undefined;
    const userId =
      req.query.userId !== undefined && String(req.query.userId).trim() !== ''
        ? Number(req.query.userId)
        : undefined;
    const keyword = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
    const limit =
      req.query.limit !== undefined
        ? Math.min(500, Math.max(10, Number(req.query.limit)))
        : 120;

    const [{ entries, source }, files] = await Promise.all([
      queryLogs({
        stream,
        date,
        minLevel,
        scope,
        reqId,
        userId,
        keyword,
        limit,
      }),
      listLogFilesSummary(),
    ]);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      runtimeLevel: getRuntimeLogLevel(),
      source,
      count: entries.length,
      files,
      entries,
    });
  } catch (err) {
    handleAdminError(res, err, '检索系统日志失败');
  }
});

adminRouter.patch('/logs/level', (req: AdminAuthenticatedRequest, res) => {
  const nextLevel = parseLogLevel((req.body as { level?: unknown })?.level);
  if (!nextLevel) {
    res.status(400).json({
      error: '无效的日志级别，可选值: TRACE, DEBUG, INFO, WARN, ERROR, FATAL',
    });
    return;
  }

  const prevLevel = getRuntimeLogLevel();
  setRuntimeLogLevel(nextLevel);
  log.info('管理员通过控制台切换运行时日志级别', {
    admin: req.adminUser?.username,
    prevLevel,
    nextLevel,
  });
  res.json({ ok: true, prevLevel, currentLevel: nextLevel });
});

// ============================================================================
// 5. 推荐模型（ML）数据集看板与流式导出 (/api/admin/ml/*)
// ============================================================================

adminRouter.get('/ml/summary', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const counts = await mlTelemetryService.getDatasetCounts();
    const pending = mlTelemetryService.getPendingQueueStatus();
    const pool = database.getPool();

    if (!pool) {
      res.json({
        counts,
        pending,
        eventBreakdown: [],
        envBreakdown: { clientEnv: [], osFamily: [], geoRatePct: 0 },
        hourlyDemand: Array.from({ length: 24 }, (_, h) => ({ hour: h, events: 0, requests: 0 })),
        recentEvents: [],
      });
      return;
    }

    const [
      [eventTypeRows],
      [clientEnvRows],
      [osRows],
      [geoRows],
      [hourlyEventRows],
      [hourlyReqRows],
      [recentEventRows],
    ] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT event_type, COUNT(*) AS cnt, ROUND(AVG(dwell_ms)) AS avg_dwell_ms, MAX(reward_weight) AS weight
         FROM ml_behavior_events
         GROUP BY event_type
         ORDER BY cnt DESC`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT container_env AS label, COUNT(*) AS cnt
         FROM ml_visit_sessions
         GROUP BY container_env
         ORDER BY cnt DESC`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT os_family AS label, COUNT(*) AS cnt
         FROM ml_visit_sessions
         GROUP BY os_family
         ORDER BY cnt DESC`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total_cnt, SUM(CASE WHEN has_geo = 1 THEN 1 ELSE 0 END) AS geo_cnt
         FROM ml_visit_sessions`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT hour_of_day AS hr, COUNT(*) AS cnt
         FROM ml_behavior_events
         GROUP BY hour_of_day`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT hour_of_day AS hr, COUNT(*) AS cnt
         FROM ml_request_traces
         GROUP BY hour_of_day`
      ),
      pool.query<RowDataPacket[]>(
        `SELECT
           id,
           event_type,
           reward_weight,
           campus_code,
           page_mode,
           sort_mode,
           target_suid,
           list_rank,
           distance_m,
           avail_ports,
           almost_full_ports,
           busy_ports,
           channel,
           search_keyword,
           dwell_ms,
           user_id,
           DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at_str
         FROM ml_behavior_events
         ORDER BY id DESC
         LIMIT 25`
      ),
    ]);

    const totalSess = Number(geoRows[0]?.total_cnt ?? 0);
    const geoSess = Number(geoRows[0]?.geo_cnt ?? 0);
    const geoRatePct = totalSess > 0 ? Math.round((geoSess / totalSess) * 1000) / 10 : 0;

    const hrEvtMap = new Map<number, number>();
    for (const r of hourlyEventRows) hrEvtMap.set(Number(r.hr), Number(r.cnt ?? 0));
    const hrReqMap = new Map<number, number>();
    for (const r of hourlyReqRows) hrReqMap.set(Number(r.hr), Number(r.cnt ?? 0));

    const hourlyDemand = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      events: hrEvtMap.get(hour) ?? 0,
      requests: hrReqMap.get(hour) ?? 0,
    }));

    const recentEvents = recentEventRows.map((r) => {
      const suid = r.target_suid ? String(r.target_suid) : null;
      const brief = suid ? pileRepository.getBriefBySuid(suid) : null;
      return {
        id: Number(r.id),
        eventType: String(r.event_type),
        rewardWeight: Number(r.reward_weight ?? 0),
        campusCode: String(r.campus_code),
        pageMode: String(r.page_mode),
        sortMode: String(r.sort_mode || ''),
        targetSuid: suid,
        pileName: brief?.name || null,
        listRank: r.list_rank != null ? Number(r.list_rank) : null,
        distanceM: r.distance_m != null ? Number(r.distance_m) : null,
        availPorts: r.avail_ports != null ? Number(r.avail_ports) : null,
        almostFullPorts: r.almost_full_ports != null ? Number(r.almost_full_ports) : null,
        busyPorts: r.busy_ports != null ? Number(r.busy_ports) : null,
        channel: String(r.channel || ''),
        searchKeyword: String(r.search_keyword || ''),
        dwellMs: r.dwell_ms != null ? Number(r.dwell_ms) : null,
        userId: r.user_id != null ? Number(r.user_id) : null,
        createdAt: String(r.created_at_str || ''),
      };
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      counts,
      pending,
      eventBreakdown: eventTypeRows.map((r) => ({
        eventType: String(r.event_type),
        count: Number(r.cnt ?? 0),
        avgDwellMs: r.avg_dwell_ms != null ? Number(r.avg_dwell_ms) : null,
        weight: Number(r.weight ?? 0),
      })),
      envBreakdown: {
        clientEnv: clientEnvRows.map((r) => ({
          label: String(r.label || 'browser'),
          count: Number(r.cnt ?? 0),
        })),
        osFamily: osRows.map((r) => ({
          label: String(r.label || 'other'),
          count: Number(r.cnt ?? 0),
        })),
        geoRatePct,
      },
      hourlyDemand,
      recentEvents,
    });
  } catch (err) {
    handleAdminError(res, err, '获取推荐模型数据集统计失败');
  }
});

adminRouter.post('/ml/flush', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    await mlTelemetryService.flushAll();
    const counts = await mlTelemetryService.getDatasetCounts();
    res.json({ ok: true, counts });
  } catch (err) {
    handleAdminError(res, err, '刷写内存遥测队列失败');
  }
});

const ML_EXPORT_TABLES: Record<
  string,
  { sqlTable: string; timeColumn: string }
> = {
  sessions: { sqlTable: 'ml_visit_sessions', timeColumn: 'started_at' },
  requests: { sqlTable: 'ml_request_traces', timeColumn: 'created_at' },
  events: { sqlTable: 'ml_behavior_events', timeColumn: 'created_at' },
  supply: { sqlTable: 'ml_pile_supply_snapshots', timeColumn: 'sampled_at' },
};

adminRouter.get('/ml/export', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    if (!pool) {
      res.status(503).json({ error: '当前处于无数据库模式，无训练数据可导出' });
      return;
    }

    const tableKey = typeof req.query.table === 'string' ? req.query.table.trim() : 'events';
    const meta = ML_EXPORT_TABLES[tableKey];
    if (!meta) {
      res.status(400).json({ error: '无效的数据表标识，可选: sessions, requests, events, supply' });
      return;
    }

    const format =
      typeof req.query.format === 'string' && req.query.format.toLowerCase() === 'ndjson'
        ? 'ndjson'
        : 'csv';
    const daysRaw = typeof req.query.days === 'string' ? req.query.days.trim() : 'all';
    const daysNum = daysRaw === '7' ? 7 : daysRaw === '30' ? 30 : 0;

    await mlTelemetryService.flushAll();

    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `${meta.sqlTable}_${daysNum > 0 ? `${daysNum}d_` : ''}${dateTag}.${format}`;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader(
      'Content-Type',
      format === 'csv'
        ? 'text/csv; charset=utf-8'
        : 'application/x-ndjson; charset=utf-8'
    );

    log.info('管理员导出推荐模型训练特征数据表', {
      admin: req.adminUser?.username,
      table: meta.sqlTable,
      format,
      days: daysNum || 'all',
    });

    // 基于主键游标分块流式导出（单批 1000 行，最大 200000 行，避免大表导出占满内存）
    const chunkSize = 1000;
    const maxExportRows = 200000;
    let lastId = 0;
    let exportedRows = 0;
    let headerWritten = false;
    let columns: string[] = [];

    if (format === 'csv') {
      // UTF-8 BOM，确保 Excel / Numbers 打开中文列无乱码
      res.write('\uFEFF');
    }

    while (exportedRows < maxExportRows) {
      const timeClause =
        daysNum > 0
          ? `AND \`${meta.timeColumn}\` >= DATE_SUB(NOW(), INTERVAL ${daysNum} DAY)`
          : '';
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${meta.sqlTable}\`
         WHERE id > ? ${timeClause}
         ORDER BY id ASC
         LIMIT ?`,
        [lastId, chunkSize]
      );

      if (rows.length === 0) {
        break;
      }

      if (format === 'csv' && !headerWritten) {
        columns = Object.keys(rows[0]);
        res.write(columns.map(csvEscapeCell).join(',') + '\n');
        headerWritten = true;
      }

      let outChunk = '';
      for (const row of rows) {
        lastId = Number(row.id);
        exportedRows += 1;
        if (format === 'csv') {
          outChunk += columns.map((col) => csvEscapeCell(row[col])).join(',') + '\n';
        } else {
          outChunk += JSON.stringify(row) + '\n';
        }
        if (exportedRows >= maxExportRows) break;
      }

      const canContinue = res.write(outChunk);
      if (!canContinue) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }

      if (rows.length < chunkSize) {
        break;
      }
    }

    if (format === 'csv' && !headerWritten) {
      const [colRows] = await pool.query<RowDataPacket[]>(
        `SHOW COLUMNS FROM \`${meta.sqlTable}\``
      );
      res.write(colRows.map((c) => csvEscapeCell(c.Field)).join(',') + '\n');
    }

    res.end();
  } catch (err) {
    if (!res.headersSent) {
      handleAdminError(res, err, '导出训练数据集失败');
    } else {
      res.end();
    }
  }
});

// ============================================================================
// 6. 帮助文档（help.md）在线编辑与热更新保存 (/api/admin/help)
// ============================================================================

adminRouter.get('/help', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const filePath = resolveHelpMarkdownPath();
    let markdown = '';
    let updatedAt = Date.now();
    let sizeBytes = 0;

    if (fs.existsSync(filePath)) {
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(filePath, 'utf-8'),
        fs.promises.stat(filePath),
      ]);
      markdown = raw;
      updatedAt = Math.round(stat.mtimeMs);
      sizeBytes = stat.size;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      markdown,
      updatedAt,
      sizeBytes,
    });
  } catch (err) {
    handleAdminError(res, err, '读取帮助文档源码失败');
  }
});

adminRouter.put('/help', async (req: AdminAuthenticatedRequest, res) => {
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

    const filePath = resolveHelpMarkdownPath();
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

    // 保存前自动留存一份最近备份至日志目录，防止误删不可恢复
    if (fs.existsSync(filePath)) {
      try {
        await fs.promises.mkdir(config.logging.dir, { recursive: true });
        await fs.promises.copyFile(filePath, path.join(config.logging.dir, 'help.md.bak'));
      } catch {
        // ignore backup failure
      }
    }

    const normalized = rawMarkdown.endsWith('\n') ? rawMarkdown : `${rawMarkdown}\n`;
    const tmpPath = `${filePath}.tmp.${process.pid}`;
    await fs.promises.writeFile(tmpPath, normalized, 'utf-8');
    await fs.promises.rename(tmpPath, filePath);

    invalidateHelpDocCache();
    const stat = await fs.promises.stat(filePath);

    log.info('管理员在线更新并发布 help.md 帮助文档', {
      admin: req.adminUser?.username,
      sizeBytes: stat.size,
    });

    res.json({
      ok: true,
      updatedAt: Math.round(stat.mtimeMs),
      sizeBytes: stat.size,
    });
  } catch (err) {
    handleAdminError(res, err, '保存帮助文档失败');
  }
});

// ============================================================================
// 7. 数据库原始表结构自省 (/api/admin/database/schema)
// ============================================================================

function readFallbackSchemaSql(): string {
  const candidates = [
    path.resolve(__dirname, '../db/schema.sql'),
    path.resolve(__dirname, '../../src/db/schema.sql'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf-8');
    }
  }
  return '';
}

function normalizeRawScalar(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'number' || typeof val === 'string') return val;
  if (Buffer.isBuffer(val)) return val.toString('utf-8');
  return String(val);
}

adminRouter.get('/database/schema', async (_req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    const storageMode = database.getStorageMode();

    if (!pool) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        storageMode,
        queriedAt: new Date().toISOString(),
        serverInfo: null,
        tables: [],
        fallbackSchemaSql: readFallbackSchemaSql(),
      });
      return;
    }

    const [[metaRow]] = await pool.query<RowDataPacket[]>(
      `SELECT
         DATABASE() AS databaseName,
         VERSION() AS mysqlVersion,
         @@character_set_database AS charset,
         @@collation_database AS collation,
         @@time_zone AS timeZone,
         @@system_time_zone AS systemTimeZone,
         @@sql_mode AS sqlMode`
    );

    const [statusRows] = await pool.query<RowDataPacket[]>('SHOW TABLE STATUS');
    const [fkRows] = await pool.query<RowDataPacket[]>(
      `SELECT
         kcu.TABLE_NAME AS tableName,
         kcu.CONSTRAINT_NAME AS constraintName,
         kcu.ORDINAL_POSITION AS ordinalPosition,
         kcu.COLUMN_NAME AS columnName,
         kcu.REFERENCED_TABLE_NAME AS referencedTableName,
         kcu.REFERENCED_COLUMN_NAME AS referencedColumnName,
         rc.UPDATE_RULE AS updateRule,
         rc.DELETE_RULE AS deleteRule
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE kcu
       JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS rc
         ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
        AND rc.TABLE_NAME = kcu.TABLE_NAME
        AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
       WHERE kcu.TABLE_SCHEMA = DATABASE()
         AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION`
    );

    const fkByTable = new Map<
      string,
      Array<{
        constraintName: string;
        ordinalPosition: number;
        columnName: string;
        referencedTableName: string;
        referencedColumnName: string;
        updateRule: string;
        deleteRule: string;
      }>
    >();

    for (const r of fkRows) {
      const tName = String(r.tableName || '');
      if (!tName) continue;
      const list = fkByTable.get(tName) || [];
      list.push({
        constraintName: String(r.constraintName || ''),
        ordinalPosition: Number(r.ordinalPosition ?? 1),
        columnName: String(r.columnName || ''),
        referencedTableName: String(r.referencedTableName || ''),
        referencedColumnName: String(r.referencedColumnName || ''),
        updateRule: String(r.updateRule || ''),
        deleteRule: String(r.deleteRule || ''),
      });
      fkByTable.set(tName, list);
    }

    const validStatusRows = statusRows.filter(
      (r) => typeof r.Name === 'string' && /^[A-Za-z0-9_]+$/.test(r.Name)
    );

    const tables: Array<Record<string, unknown>> = [];
    const batchSize = 4;

    for (let i = 0; i < validStatusRows.length; i += batchSize) {
      const slice = validStatusRows.slice(i, i + batchSize);
      const chunkResults = await Promise.all(
        slice.map(async (stRow) => {
          const tableName = String(stRow.Name);
          const escapedTable = `\`${tableName}\``;

          const [[createRows], [columnRows], [indexRows]] = await Promise.all([
            pool.query<RowDataPacket[]>(`SHOW CREATE TABLE ${escapedTable}`),
            pool.query<RowDataPacket[]>(`SHOW FULL COLUMNS FROM ${escapedTable}`),
            pool.query<RowDataPacket[]>(`SHOW INDEX FROM ${escapedTable}`),
          ]);

          const createRow = createRows[0] || {};
          const createDdl = String(
            createRow['Create Table'] ?? createRow['Create View'] ?? ''
          );

          const rawStatus: Record<string, string | number | null> = {};
          for (const [k, v] of Object.entries(stRow)) {
            rawStatus[k] = normalizeRawScalar(v);
          }

          const columns = columnRows.map((c) => ({
            Field: String(c.Field ?? ''),
            Type: String(c.Type ?? ''),
            Collation: c.Collation === null || c.Collation === undefined ? null : String(c.Collation),
            Null: String(c.Null ?? ''),
            Key: String(c.Key ?? ''),
            Default: normalizeRawScalar(c.Default),
            Extra: String(c.Extra ?? ''),
            Privileges: String(c.Privileges ?? ''),
            Comment: String(c.Comment ?? ''),
          }));

          const indexes = indexRows.map((idx) => ({
            Table: String(idx.Table ?? tableName),
            Non_unique: Number(idx.Non_unique ?? 0),
            Key_name: String(idx.Key_name ?? ''),
            Seq_in_index: Number(idx.Seq_in_index ?? 1),
            Column_name:
              idx.Column_name === null || idx.Column_name === undefined
                ? null
                : String(idx.Column_name),
            Collation:
              idx.Collation === null || idx.Collation === undefined ? null : String(idx.Collation),
            Cardinality:
              idx.Cardinality === null || idx.Cardinality === undefined
                ? null
                : Number(idx.Cardinality),
            Sub_part:
              idx.Sub_part === null || idx.Sub_part === undefined ? null : Number(idx.Sub_part),
            Packed: idx.Packed === null || idx.Packed === undefined ? null : String(idx.Packed),
            Null: String(idx.Null ?? ''),
            Index_type: String(idx.Index_type ?? ''),
            Comment: String(idx.Comment ?? ''),
            Index_comment: String(idx.Index_comment ?? ''),
            Visible: idx.Visible === undefined ? 'YES' : String(idx.Visible ?? ''),
            Expression:
              idx.Expression === null || idx.Expression === undefined
                ? null
                : String(idx.Expression),
          }));

          return {
            name: tableName,
            engine: stRow.Engine ? String(stRow.Engine) : null,
            rowFormat: stRow.Row_format ? String(stRow.Row_format) : null,
            tableRows: Number(stRow.Rows ?? 0),
            avgRowLength: Number(stRow.Avg_row_length ?? 0),
            dataLength: Number(stRow.Data_length ?? 0),
            indexLength: Number(stRow.Index_length ?? 0),
            dataFree: Number(stRow.Data_free ?? 0),
            autoIncrement:
              stRow.Auto_increment === null || stRow.Auto_increment === undefined
                ? null
                : Number(stRow.Auto_increment),
            createTime: normalizeRawScalar(stRow.Create_time),
            updateTime: normalizeRawScalar(stRow.Update_time),
            collation: stRow.Collation ? String(stRow.Collation) : null,
            comment: stRow.Comment ? String(stRow.Comment) : '',
            createDdl,
            columns,
            indexes,
            foreignKeys: fkByTable.get(tableName) || [],
            rawStatus,
          };
        })
      );

      tables.push(...chunkResults);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      storageMode,
      queriedAt: new Date().toISOString(),
      serverInfo: {
        databaseName: String(metaRow?.databaseName ?? config.db.database),
        mysqlVersion: String(metaRow?.mysqlVersion ?? ''),
        charset: String(metaRow?.charset ?? ''),
        collation: String(metaRow?.collation ?? ''),
        timeZone: String(metaRow?.timeZone ?? ''),
        systemTimeZone: String(metaRow?.systemTimeZone ?? ''),
        sqlMode: String(metaRow?.sqlMode ?? ''),
      },
      tables,
      fallbackSchemaSql: null,
    });
  } catch (err) {
    handleAdminError(res, err, '读取数据库原始表结构失败');
  }
});

adminRouter.get('/database/tables/:tableName/rows', async (req: AdminAuthenticatedRequest, res) => {
  try {
    const pool = database.getPool();
    const storageMode = database.getStorageMode();
    const tableName = String(req.params.tableName || '').trim();

    if (!/^[A-Za-z0-9_]{1,64}$/.test(tableName)) {
      res.status(400).json({ error: '无效的物理表名格式' });
      return;
    }

    if (!pool) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        storageMode,
        tableName,
        total: 0,
        page: 1,
        pageSize: 50,
        sortBy: null,
        sortOrder: 'DESC',
        executedSql: `-- 当前处于本地种子降级模式 (seed_fallback)，无活跃 MySQL 实例`,
        columns: [],
        rows: [],
      });
      return;
    }

    const [tableExistsRows] = await pool.query<RowDataPacket[]>('SHOW TABLES LIKE ?', [tableName]);
    if (tableExistsRows.length === 0) {
      res.status(404).json({ error: `数据表 \`${tableName}\` 不存在` });
      return;
    }

    const escapedTable = `\`${tableName}\``;
    const [colRows] = await pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${escapedTable}`);
    const validCols = colRows.map((c) => ({
      field: String(c.Field ?? ''),
      type: String(c.Type ?? ''),
      key: String(c.Key ?? ''),
    })).filter((c) => /^[A-Za-z0-9_]+$/.test(c.field));

    if (validCols.length === 0) {
      res.status(500).json({ error: '未能解析数据表字段定义' });
      return;
    }

    const rawPage = Number(req.query.page ?? 1);
    const rawPageSize = Number(req.query.pageSize ?? 50);
    const pageSize = Number.isFinite(rawPageSize)
      ? Math.min(200, Math.max(10, Math.floor(rawPageSize)))
      : 50;
    const requestedPage = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;

    const requestedSortBy = String(req.query.sortBy ?? '').trim();
    const matchedSortCol = validCols.find((c) => c.field === requestedSortBy);
    const defaultSortCol =
      validCols.find((c) => c.field === 'id') ||
      validCols.find((c) => c.key === 'PRI') ||
      validCols[0];
    const sortBy = (matchedSortCol || defaultSortCol).field;

    const rawOrder = String(req.query.sortOrder ?? '').trim().toUpperCase();
    const sortOrder: 'ASC' | 'DESC' =
      rawOrder === 'ASC' || rawOrder === 'DESC'
        ? rawOrder
        : sortBy === 'metric_key'
          ? 'ASC'
          : 'DESC';

    const keyword = String(req.query.q ?? '').trim().slice(0, 120);
    let whereSql = '';
    const whereParams: string[] = [];

    if (keyword) {
      const escapedLike = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
      const predicates = validCols.map(
        (c) => `CAST(\`${c.field}\` AS CHAR CHARACTER SET utf8mb4) LIKE ?`
      );
      whereSql = ` WHERE (${predicates.join(' OR ')})`;
      for (let i = 0; i < validCols.length; i += 1) {
        whereParams.push(escapedLike);
      }
    }

    const [[countRow]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM ${escapedTable}${whereSql}`,
      whereParams
    );
    const total = Number(countRow?.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    const selectSql = `SELECT * FROM ${escapedTable}${whereSql} ORDER BY \`${sortBy}\` ${sortOrder} LIMIT ? OFFSET ?`;
    const [rawRows] = await pool.query<RowDataPacket[]>(
      {
        sql: selectSql,
        dateStrings: true,
      },
      [...whereParams, pageSize, offset]
    );

    const rows = rawRows.map((row) => {
      const cleanRow: Record<string, unknown> = {};
      for (const col of validCols) {
        const val = row[col.field];
        if (val === null || val === undefined) {
          cleanRow[col.field] = null;
        } else if (typeof val === 'bigint') {
          cleanRow[col.field] = val.toString();
        } else if (Buffer.isBuffer(val)) {
          cleanRow[col.field] = val.toString('utf-8');
        } else {
          cleanRow[col.field] = val;
        }
      }
      return cleanRow;
    });

    const displayWhere = keyword
      ? ` WHERE /* 全字段匹配 '${keyword.replace(/'/g, "\\'")}' */`
      : '';
    const executedSql = `SELECT * FROM ${escapedTable}${displayWhere} ORDER BY \`${sortBy}\` ${sortOrder} LIMIT ${pageSize} OFFSET ${offset};`;

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      storageMode,
      tableName,
      total,
      page,
      pageSize,
      sortBy,
      sortOrder,
      executedSql,
      columns: validCols,
      rows,
    });
  } catch (err) {
    handleAdminError(res, err, '查询数据表原始内容失败');
  }
});
