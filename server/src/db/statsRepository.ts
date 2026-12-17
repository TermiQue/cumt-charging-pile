import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { BoundedTtlMap } from '../utils/lruCache';
import { getBeijingDateKey } from '../utils/time';
import { database } from './database';

interface DailyStatEntry {
  date: string;
  visits: number;
  registeredUsers: number;
}

export interface AdminStatisticsSnapshot {
  totalVisits: number;
  cumulativeRegisteredUsers: number;
  currentActiveUsers: number;
  today: DailyStatEntry;
  recentDays: DailyStatEntry[];
  queriedAt: string;
}

const VISIT_DEDUP_MS = 2000;
const VISIT_FLUSH_INTERVAL_MS = 3000;

/**
 * 站点级使用人次与累计注册用户统计仓储：
 * 采用内存微批合并写库消除高并发下 site_statistics / site_daily_stats 单行锁争用。
 */
class StatsRepository {
  private readonly recentVisitGuard = new BoundedTtlMap<string, true>(4000);
  private pendingVisitsByDate = new Map<string, number>();
  private flushTimer: NodeJS.Timeout | null = null;
  private flushPromise: Promise<void> | null = null;

  private memTotalVisits = 0;
  private memCumulativeRegs = 0;
  private memDaily = new Map<string, { visits: number; regs: number }>();

  constructor() {
    this.flushTimer = setInterval(() => {
      void this.flushPendingVisits();
    }, VISIT_FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  /**
   * 记录一次前端页面访问人次（同一客户端 2 秒内自动去重，写库通过微批合并消除热点行锁竞争）
   */
  async recordSiteVisit(clientFingerprint: string): Promise<boolean> {
    const now = Date.now();
    if (this.recentVisitGuard.get(clientFingerprint, now)) {
      return false;
    }
    this.recentVisitGuard.set(clientFingerprint, true, VISIT_DEDUP_MS, now);

    const dayKey = getBeijingDateKey();
    const pool = database.getPool();
    if (!pool) {
      this.memTotalVisits += 1;
      const cur = this.memDaily.get(dayKey) || { visits: 0, regs: 0 };
      cur.visits += 1;
      this.memDaily.set(dayKey, cur);
      return true;
    }

    this.pendingVisitsByDate.set(dayKey, (this.pendingVisitsByDate.get(dayKey) ?? 0) + 1);
    return true;
  }

  async flushPendingVisits(): Promise<void> {
    if (this.flushPromise) {
      return this.flushPromise;
    }
    const pool = database.getPool();
    if (!pool || this.pendingVisitsByDate.size === 0) {
      return;
    }

    const batch = this.pendingVisitsByDate;
    this.pendingVisitsByDate = new Map<string, number>();

    let totalDelta = 0;
    const entries = Array.from(batch.entries());
    for (const [, count] of entries) {
      totalDelta += count;
    }

    const task = (async () => {
      try {
        const placeholders = entries.map(() => '(?, ?, 0)').join(', ');
        const params: Array<string | number> = [];
        for (const [dateStr, count] of entries) {
          params.push(dateStr, count);
        }

        await Promise.all([
          pool.query(
            `INSERT INTO site_statistics (metric_key, metric_value)
             VALUES ('total_visits', ?)
             ON DUPLICATE KEY UPDATE metric_value = metric_value + VALUES(metric_value)`,
            [totalDelta]
          ),
          pool.query(
            `INSERT INTO site_daily_stats (stat_date, visit_count, register_count)
             VALUES ${placeholders}
             ON DUPLICATE KEY UPDATE visit_count = visit_count + VALUES(visit_count)`,
            params
          ),
        ]);
      } catch {
        // DB 瞬时抖动时归还计数待下次重试，不丢访问量
        for (const [dateStr, count] of entries) {
          this.pendingVisitsByDate.set(
            dateStr,
            (this.pendingVisitsByDate.get(dateStr) ?? 0) + count
          );
        }
      } finally {
        this.flushPromise = null;
      }
    })();

    this.flushPromise = task;
    return task;
  }

  async flushAndStop(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flushPendingVisits();
  }

  /**
   * 记录新用户注册（可嵌入注册事务内执行，保证累计注册数与用户创建严格原子一致）
   */
  async recordNewUserRegistration(conn?: PoolConnection): Promise<void> {
    const dayKey = getBeijingDateKey();
    const executor = conn ?? database.getPool();
    if (!executor) {
      this.memCumulativeRegs += 1;
      const cur = this.memDaily.get(dayKey) || { visits: 0, regs: 0 };
      cur.regs += 1;
      this.memDaily.set(dayKey, cur);
      return;
    }

    await executor.query(
      `INSERT INTO site_statistics (metric_key, metric_value)
       VALUES ('cumulative_registered_users', 1)
       ON DUPLICATE KEY UPDATE metric_value = metric_value + 1`
    );
    await executor.query(
      `INSERT INTO site_daily_stats (stat_date, visit_count, register_count)
       VALUES (?, 0, 1)
       ON DUPLICATE KEY UPDATE register_count = register_count + 1`,
      [dayKey]
    );
  }

  async getAdminStatistics(limitDays = 30): Promise<AdminStatisticsSnapshot> {
    await this.flushPendingVisits();
    const safeLimit = Math.min(90, Math.max(7, Math.floor(limitDays)));
    const todayKey = getBeijingDateKey();
    const pool = database.getPool();

    if (!pool) {
      const todayRec = this.memDaily.get(todayKey) || { visits: 0, regs: 0 };
      const recentDays: DailyStatEntry[] = Array.from(this.memDaily.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, safeLimit)
        .map(([date, val]) => ({
          date,
          visits: val.visits,
          registeredUsers: val.regs,
        }));

      return {
        totalVisits: this.memTotalVisits,
        cumulativeRegisteredUsers: this.memCumulativeRegs,
        currentActiveUsers: this.memCumulativeRegs,
        today: {
          date: todayKey,
          visits: todayRec.visits,
          registeredUsers: todayRec.regs,
        },
        recentDays,
        queriedAt: new Date().toISOString(),
      };
    }

    const [metricRows, userCountRows, dailyRows] = await Promise.all([
      pool.query<RowDataPacket[]>(
        "SELECT metric_key, metric_value FROM site_statistics WHERE metric_key IN ('total_visits', 'cumulative_registered_users')"
      ),
      // 单次扫描同时获取总用户数与活跃用户数（替代旧版二次扫描子查询）
      pool.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS total_cnt, COALESCE(SUM(status = 1), 0) AS active_cnt FROM users'
      ),
      pool.query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(stat_date, '%Y-%m-%d') AS date_str, visit_count, register_count
         FROM site_daily_stats
         ORDER BY stat_date DESC
         LIMIT ?`,
        [safeLimit]
      ),
    ]);

    let totalVisits = 0;
    let cumulativeRegisteredUsers = 0;
    for (const r of metricRows[0]) {
      const key = String(r.metric_key);
      const val = Number(r.metric_value ?? 0);
      if (key === 'total_visits') totalVisits = val;
      else if (key === 'cumulative_registered_users') cumulativeRegisteredUsers = val;
    }

    const currentActiveUsers = Number(userCountRows[0][0]?.active_cnt ?? 0);
    const totalUsersInTable = Number(userCountRows[0][0]?.total_cnt ?? 0);
    if (totalUsersInTable > cumulativeRegisteredUsers) {
      cumulativeRegisteredUsers = totalUsersInTable;
    }

    const recentDays: DailyStatEntry[] = dailyRows[0].map((r) => ({
      date: String(r.date_str),
      visits: Number(r.visit_count ?? 0),
      registeredUsers: Number(r.register_count ?? 0),
    }));

    const todayMatch = recentDays.find((d) => d.date === todayKey) || {
      date: todayKey,
      visits: 0,
      registeredUsers: 0,
    };

    return {
      totalVisits,
      cumulativeRegisteredUsers,
      currentActiveUsers,
      today: todayMatch,
      recentDays,
      queriedAt: new Date().toISOString(),
    };
  }
}

export const statsRepository = new StatsRepository();
