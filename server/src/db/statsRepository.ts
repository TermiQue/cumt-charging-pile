import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { database } from './database';

export interface DailyStatEntry {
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

function formatLocalDateKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 站点级使用人次与累计注册用户统计仓储
 */
class StatsRepository {
  private recentVisitGuard = new Map<string, number>();
  private memTotalVisits = 0;
  private memCumulativeRegs = 0;
  private memDaily = new Map<string, { visits: number; regs: number }>();

  /**
   * 记录一次前端页面访问人次（针对同一客户端 2 秒内的瞬时重复上报自动去重）
   */
  async recordSiteVisit(clientFingerprint: string): Promise<boolean> {
    const now = Date.now();
    if (this.recentVisitGuard.size > 4000) {
      for (const [k, ts] of this.recentVisitGuard.entries()) {
        if (now - ts > 10000) this.recentVisitGuard.delete(k);
      }
    }

    const lastTs = this.recentVisitGuard.get(clientFingerprint) ?? 0;
    if (now - lastTs < 2000) {
      return false;
    }
    this.recentVisitGuard.set(clientFingerprint, now);

    const pool = database.getPool();
    if (!pool) {
      this.memTotalVisits += 1;
      const dayKey = formatLocalDateKey();
      const cur = this.memDaily.get(dayKey) || { visits: 0, regs: 0 };
      cur.visits += 1;
      this.memDaily.set(dayKey, cur);
      return true;
    }

    await Promise.all([
      pool.query(
        `INSERT INTO site_statistics (metric_key, metric_value)
         VALUES ('total_visits', 1)
         ON DUPLICATE KEY UPDATE metric_value = metric_value + 1`
      ),
      pool.query(
        `INSERT INTO site_daily_stats (stat_date, visit_count, register_count)
         VALUES (CURDATE(), 1, 0)
         ON DUPLICATE KEY UPDATE visit_count = visit_count + 1`
      ),
    ]);

    return true;
  }

  /**
   * 记录新用户注册（可嵌入注册事务内执行，保证累计注册数与用户创建严格原子一致）
   */
  async recordNewUserRegistration(conn?: PoolConnection): Promise<void> {
    const executor = conn ?? database.getPool();
    if (!executor) {
      this.memCumulativeRegs += 1;
      const dayKey = formatLocalDateKey();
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
       VALUES (CURDATE(), 0, 1)
       ON DUPLICATE KEY UPDATE register_count = register_count + 1`
    );
  }

  async getAdminStatistics(limitDays = 30): Promise<AdminStatisticsSnapshot> {
    const safeLimit = Math.min(90, Math.max(7, Math.floor(limitDays)));
    const todayKey = formatLocalDateKey();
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

    const [metricRows, activeUserRows, dailyRows] = await Promise.all([
      pool.query<RowDataPacket[]>(
        "SELECT metric_key, metric_value FROM site_statistics WHERE metric_key IN ('total_visits', 'cumulative_registered_users')"
      ),
      pool.query<RowDataPacket[]>(
        'SELECT COUNT(*) AS active_cnt, (SELECT COUNT(*) FROM users) AS total_cnt FROM users WHERE status = 1'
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

    const currentActiveUsers = Number(activeUserRows[0][0]?.active_cnt ?? 0);
    const totalUsersInTable = Number(activeUserRows[0][0]?.total_cnt ?? 0);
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
