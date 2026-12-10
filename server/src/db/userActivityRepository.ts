import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { CampusCode } from '../types';
import { database } from './database';
import { AppHttpError } from './errors';
import { pileRepository } from './pileRepository';

export interface CampusSearchHistory {
  nh: string[];
  wc: string[];
}

export interface LocalFrequencySyncItem {
  suid: string;
  score: number;
  lastTs?: number;
}

export interface LocalActivitySyncInput {
  pinnedSuids?: string[];
  frequencyItems?: LocalFrequencySyncItem[];
  searchHistory?: {
    nh?: string[];
    wc?: string[];
  };
}

export type UsageActionType =
  | 'launch_miniprogram'
  | 'expand'
  | 'inspect_port'
  | 'search_hit'
  | 'refresh_focus'
  | 'map_group';

export const ACTION_WEIGHTS: Record<UsageActionType, number> = {
  launch_miniprogram: 5.0,
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
};

// 14 天指数半衰期常数：ln(2) / (14 * 86400) ≈ 5.73038e-7 s^-1
const HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);
const MAX_HISTORY_PER_CAMPUS = 5;

/**
 * 用户个性化状态仓储（高内聚：专注置顶列表、双校区搜索历史与时间衰减频率统计）
 */
class UserActivityRepository {
  private memPins = new Map<number, string[]>();
  private memSearchHistory = new Map<number, CampusSearchHistory>();
  private memPileStats = new Map<number, Map<string, { score: number; lastTs: number }>>();

  async getUserStateSnapshot(userId: number): Promise<{
    pinnedSuids: string[];
    searchHistory: CampusSearchHistory;
    frequencyScores: Record<string, number>;
  }> {
    const [pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      this.listPinnedSuids(userId),
      this.getSearchHistory(userId),
      this.getFrequencyScores(userId),
    ]);
    return { pinnedSuids, searchHistory, frequencyScores };
  }

  private async batchRewritePinOrders(
    conn: PoolConnection,
    userId: number,
    orderedSuids: string[]
  ): Promise<void> {
    if (orderedSuids.length === 0) return;
    const cases: string[] = [];
    const params: Array<string | number> = [];
    orderedSuids.forEach((suid, idx) => {
      cases.push('WHEN ? THEN ?');
      params.push(suid, idx);
    });
    params.push(userId);
    await conn.query(
      `UPDATE user_pinned_piles
       SET pin_order = CASE pile_suid ${cases.join(' ')} ELSE pin_order END
       WHERE user_id = ?`,
      params
    );
  }

  async listPinnedSuids(userId: number): Promise<string[]> {
    const pool = database.getPool();
    if (!pool) {
      return (this.memPins.get(userId) || []).slice();
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid
       FROM user_pinned_piles
       WHERE user_id = ?
       ORDER BY pin_order ASC`,
      [userId]
    );
    return rows.map((r) => String(r.pile_suid)).filter((s) => pileRepository.isValidSuid(s));
  }

  async pinPile(userId: number, suid: string): Promise<string[]> {
    if (!pileRepository.isValidSuid(suid)) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    if (!database.getPool()) {
      const list = (this.memPins.get(userId) || []).slice();
      if (!list.includes(suid)) {
        list.push(suid);
        this.memPins.set(userId, list);
      }
      return list;
    }

    return database.withTransaction(async (conn) => {
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [userId]
      );
      const current = rows.map((r) => String(r.pile_suid));
      if (!current.includes(suid)) {
        await conn.query(
          'INSERT INTO user_pinned_piles (user_id, pile_suid, pin_order) VALUES (?, ?, ?)',
          [userId, suid, current.length]
        );
        current.push(suid);
      }
      return current.filter((s) => pileRepository.isValidSuid(s));
    });
  }

  async unpinPile(userId: number, suid: string): Promise<string[]> {
    if (!database.getPool()) {
      const list = (this.memPins.get(userId) || []).filter((s) => s !== suid);
      this.memPins.set(userId, list);
      return list;
    }

    return database.withTransaction(async (conn) => {
      await conn.query(
        'DELETE FROM user_pinned_piles WHERE user_id = ? AND pile_suid = ?',
        [userId, suid]
      );
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [userId]
      );
      const remaining = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      await this.batchRewritePinOrders(conn, userId, remaining);
      return remaining;
    });
  }

  async movePinnedPile(
    userId: number,
    suid: string,
    direction: 'up' | 'down'
  ): Promise<string[]> {
    const targetCampus = pileRepository.getCampusBySuid(suid);
    if (!targetCampus) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    const swapInSameCampus = (list: string[]): string[] => {
      const next = list.slice();
      const sameCampusIndices: number[] = [];
      next.forEach((itemSuid, index) => {
        if (pileRepository.getCampusBySuid(itemSuid) === targetCampus) {
          sameCampusIndices.push(index);
        }
      });

      const posInCampus = sameCampusIndices.findIndex((idx) => next[idx] === suid);
      if (posInCampus === -1) return next;

      const swapPos = direction === 'up' ? posInCampus - 1 : posInCampus + 1;
      if (swapPos < 0 || swapPos >= sameCampusIndices.length) {
        return next;
      }

      const idxA = sameCampusIndices[posInCampus];
      const idxB = sameCampusIndices[swapPos];
      const tmp = next[idxA];
      next[idxA] = next[idxB];
      next[idxB] = tmp;
      return next;
    };

    if (!database.getPool()) {
      const updated = swapInSameCampus(this.memPins.get(userId) || []);
      this.memPins.set(userId, updated);
      return updated;
    }

    return database.withTransaction(async (conn) => {
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [userId]
      );
      const current = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      const updated = swapInSameCampus(current);
      await this.batchRewritePinOrders(conn, userId, updated);
      return updated;
    });
  }

  async getSearchHistory(userId: number): Promise<CampusSearchHistory> {
    const pool = database.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(userId);
      return {
        nh: cur ? cur.nh.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
        wc: cur ? cur.wc.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
      };
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campus_code, keyword
       FROM user_search_history
       WHERE user_id = ?
       ORDER BY updated_at DESC`,
      [userId]
    );

    const nh: string[] = [];
    const wc: string[] = [];
    for (const r of rows) {
      const code = String(r.campus_code) as CampusCode;
      const kw = String(r.keyword);
      if (code === 'nh' && nh.length < MAX_HISTORY_PER_CAMPUS) nh.push(kw);
      else if (code === 'wc' && wc.length < MAX_HISTORY_PER_CAMPUS) wc.push(kw);
    }
    return { nh, wc };
  }

  async addSearchHistory(
    userId: number,
    campus: CampusCode,
    rawKeyword: string
  ): Promise<CampusSearchHistory> {
    const keyword = rawKeyword.trim().slice(0, 32);
    if (!keyword) {
      return this.getSearchHistory(userId);
    }

    if (!database.getPool()) {
      const cur = this.memSearchHistory.get(userId) || { nh: [], wc: [] };
      const list = cur[campus].filter((k) => k !== keyword && !keyword.startsWith(k));
      list.unshift(keyword);
      cur[campus] = list.slice(0, MAX_HISTORY_PER_CAMPUS);
      this.memSearchHistory.set(userId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await database.withTransaction(async (conn) => {
      await conn.query(
        `DELETE FROM user_search_history
         WHERE user_id = ? AND campus_code = ? AND updated_at > DATE_SUB(NOW(), INTERVAL 12 SECOND)
           AND ? LIKE CONCAT(keyword, '%') AND keyword <> ?`,
        [userId, campus, keyword, keyword]
      );

      await conn.query(
        `INSERT INTO user_search_history (user_id, campus_code, keyword, updated_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE updated_at = NOW()`,
        [userId, campus, keyword]
      );

      const [keepRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM user_search_history
         WHERE user_id = ? AND campus_code = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
        [userId, campus, MAX_HISTORY_PER_CAMPUS]
      );
      const keepIds = keepRows.map((r) => Number(r.id));
      if (keepIds.length > 0) {
        await conn.query(
          `DELETE FROM user_search_history
           WHERE user_id = ? AND campus_code = ? AND id NOT IN (?)`,
          [userId, campus, keepIds]
        );
      }
    });

    return this.getSearchHistory(userId);
  }

  async removeSearchHistoryItem(
    userId: number,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    const clean = keyword.trim();
    const pool = database.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(userId) || { nh: [], wc: [] };
      cur[campus] = cur[campus].filter((k) => k !== clean);
      this.memSearchHistory.set(userId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await pool.query(
      'DELETE FROM user_search_history WHERE user_id = ? AND campus_code = ? AND keyword = ?',
      [userId, campus, clean]
    );
    return this.getSearchHistory(userId);
  }

  async clearSearchHistoryOnly(userId: number): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memSearchHistory.delete(userId);
      return;
    }
    await pool.query('DELETE FROM user_search_history WHERE user_id = ?', [userId]);
  }

  async getFrequencyScores(userId: number): Promise<Record<string, number>> {
    const pool = database.getPool();
    if (!pool) {
      const map = this.memPileStats.get(userId);
      if (!map) return {};
      const now = Date.now();
      const out: Record<string, number> = {};
      for (const [suid, entry] of map.entries()) {
        const dtSec = Math.max(0, (now - entry.lastTs) / 1000);
        const decayed = entry.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec);
        if (decayed >= 0.01) {
          out[suid] = Math.round(decayed * 10000) / 10000;
        }
      }
      return out;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid,
              (decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW())))) AS effective_score
       FROM user_pile_stats
       WHERE user_id = ?`,
      [HALF_LIFE_LAMBDA, userId]
    );

    const out: Record<string, number> = {};
    for (const r of rows) {
      const suid = String(r.pile_suid);
      const val = Number(r.effective_score ?? 0);
      if (pileRepository.isValidSuid(suid) && Number.isFinite(val) && val >= 0.01) {
        out[suid] = Math.round(val * 10000) / 10000;
      }
    }
    return out;
  }

  /**
   * 单条批量 SQL 原子写入多台充电桩频率统计（消除旧版逐桩串行 14 次 SQL 往返）
   */
  async recordPileUsage(
    userId: number,
    suids: string[],
    action: UsageActionType
  ): Promise<Record<string, number>> {
    const weight = ACTION_WEIGHTS[action] ?? 1.0;
    const validSuids = Array.from(
      new Set(suids.map((s) => s.trim()).filter((s) => pileRepository.isValidSuid(s)))
    ).slice(0, 14);

    if (validSuids.length === 0) {
      return this.getFrequencyScores(userId);
    }

    const pool = database.getPool();
    if (!pool) {
      const now = Date.now();
      let map = this.memPileStats.get(userId);
      if (!map) {
        map = new Map();
        this.memPileStats.set(userId, map);
      }
      for (const suid of validSuids) {
        const prev = map.get(suid);
        if (!prev) {
          map.set(suid, { score: weight, lastTs: now });
        } else {
          const dtSec = Math.max(0, (now - prev.lastTs) / 1000);
          const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + weight;
          map.set(suid, { score: nextScore, lastTs: now });
        }
      }
      return this.getFrequencyScores(userId);
    }

    const nowPlaceholders = validSuids.map(() => '(?, ?, 1, ?, NOW())').join(', ');
    const params: Array<number | string> = [];
    for (const suid of validSuids) {
      params.push(userId, suid, weight);
    }
    params.push(HALF_LIFE_LAMBDA);

    await pool.query(
      `INSERT INTO user_pile_stats (user_id, pile_suid, hit_count, decay_score, last_interacted_at)
       VALUES ${nowPlaceholders}
       ON DUPLICATE KEY UPDATE
         decay_score = decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score),
         hit_count = hit_count + 1,
         last_interacted_at = NOW()`,
      params
    );

    return this.getFrequencyScores(userId);
  }

  async clearFrequencyStatsOnly(userId: number): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memPileStats.delete(userId);
      return;
    }
    await pool.query('DELETE FROM user_pile_stats WHERE user_id = ?', [userId]);
  }

  /**
   * 将未登录状态下浏览器本地持久化的置顶列表、时间衰减频率分与搜索历史幂等合并至云端账户：
   * 1. 置顶合并：保留云端已有置顶相对顺序，将本地新增置顶按原本地顺序追加；若新注册账号云端为空则完整继承本地置顶顺序；
   * 2. 频率合并：将本地每台桩的 { score, lastTs } 先按同一 14 天半衰期衰减至当前时刻，再叠加至云端衰减分；
   * 3. 搜索历史合并：补齐本地搜索词并维持每校区最多 5 条。
   */
  async syncLocalActivityToCloud(
    userId: number,
    input: LocalActivitySyncInput
  ): Promise<{
    pinnedSuids: string[];
    searchHistory: CampusSearchHistory;
    frequencyScores: Record<string, number>;
  }> {
    const cleanLocalPins = Array.isArray(input.pinnedSuids)
      ? Array.from(
          new Set(
            input.pinnedSuids
              .filter((s): s is string => typeof s === 'string')
              .map((s) => s.trim())
              .filter((s) => pileRepository.isValidSuid(s))
          )
        ).slice(0, 60)
      : [];

    const nowMs = Date.now();
    const mergedFreqDeltas = new Map<string, number>();
    if (Array.isArray(input.frequencyItems)) {
      for (const item of input.frequencyItems.slice(0, 120)) {
        if (!item || typeof item.suid !== 'string') continue;
        const suid = item.suid.trim();
        if (!pileRepository.isValidSuid(suid)) continue;
        const rawScore = Number(item.score);
        if (!Number.isFinite(rawScore) || rawScore <= 0) continue;
        const cappedScore = Math.min(500, rawScore);
        const lastTs =
          typeof item.lastTs === 'number' && Number.isFinite(item.lastTs) && item.lastTs > 0
            ? Math.min(nowMs, item.lastTs)
            : nowMs;
        const dtSec = Math.max(0, (nowMs - lastTs) / 1000);
        const decayed = cappedScore * Math.exp(-HALF_LIFE_LAMBDA * dtSec);
        if (decayed >= 0.01) {
          mergedFreqDeltas.set(suid, (mergedFreqDeltas.get(suid) ?? 0) + decayed);
        }
      }
    }

    const cleanHistoryNh = Array.isArray(input.searchHistory?.nh)
      ? input.searchHistory!.nh
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .map((k) => k.trim().slice(0, 32))
          .slice(0, MAX_HISTORY_PER_CAMPUS)
      : [];
    const cleanHistoryWc = Array.isArray(input.searchHistory?.wc)
      ? input.searchHistory!.wc
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .map((k) => k.trim().slice(0, 32))
          .slice(0, MAX_HISTORY_PER_CAMPUS)
      : [];

    const pool = database.getPool();
    if (!pool) {
      if (cleanLocalPins.length > 0) {
        const curPins = (this.memPins.get(userId) || []).slice();
        for (const s of cleanLocalPins) {
          if (!curPins.includes(s)) curPins.push(s);
        }
        this.memPins.set(userId, curPins);
      }

      if (mergedFreqDeltas.size > 0) {
        let map = this.memPileStats.get(userId);
        if (!map) {
          map = new Map();
          this.memPileStats.set(userId, map);
        }
        for (const [suid, delta] of mergedFreqDeltas.entries()) {
          const prev = map.get(suid);
          if (!prev) {
            map.set(suid, { score: delta, lastTs: nowMs });
          } else {
            const dtSec = Math.max(0, (nowMs - prev.lastTs) / 1000);
            const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + delta;
            map.set(suid, { score: nextScore, lastTs: nowMs });
          }
        }
      }

      if (cleanHistoryNh.length > 0 || cleanHistoryWc.length > 0) {
        const curH = this.memSearchHistory.get(userId) || { nh: [], wc: [] };
        const mergeKw = (cloudArr: string[], localArr: string[]) => {
          const out: string[] = [];
          for (const kw of [...localArr, ...cloudArr]) {
            if (!out.includes(kw)) out.push(kw);
          }
          return out.slice(0, MAX_HISTORY_PER_CAMPUS);
        };
        this.memSearchHistory.set(userId, {
          nh: mergeKw(curH.nh, cleanHistoryNh),
          wc: mergeKw(curH.wc, cleanHistoryWc),
        });
      }

      return this.getUserStateSnapshot(userId);
    }

    // 1. 合并本地新增置顶（事务保证顺序一致）
    if (cleanLocalPins.length > 0) {
      await database.withTransaction(async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(
          'SELECT pile_suid FROM user_pinned_piles WHERE user_id = ? ORDER BY pin_order ASC FOR UPDATE',
          [userId]
        );
        const existingSet = new Set(rows.map((r) => String(r.pile_suid)));
        const toAppend = cleanLocalPins.filter((s) => !existingSet.has(s));
        if (toAppend.length > 0) {
          const baseOrder = rows.length;
          const placeholders = toAppend.map(() => '(?, ?, ?)').join(', ');
          const params: Array<number | string> = [];
          toAppend.forEach((suid, idx) => {
            params.push(userId, suid, baseOrder + idx);
          });
          await conn.query(
            `INSERT IGNORE INTO user_pinned_piles (user_id, pile_suid, pin_order) VALUES ${placeholders}`,
            params
          );
        }
      });
    }

    // 2. 单条批量 SQL 叠加本地衰减频率分值
    if (mergedFreqDeltas.size > 0) {
      const entries = Array.from(mergedFreqDeltas.entries());
      const placeholders = entries.map(() => '(?, ?, 1, ?, NOW())').join(', ');
      const params: Array<number | string> = [];
      for (const [suid, delta] of entries) {
        params.push(userId, suid, delta);
      }
      params.push(HALF_LIFE_LAMBDA);

      await pool.query(
        `INSERT INTO user_pile_stats (user_id, pile_suid, hit_count, decay_score, last_interacted_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           decay_score = decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score),
           hit_count = hit_count + 1,
           last_interacted_at = NOW()`,
        params
      );
    }

    // 3. 合并本地搜索历史并维持每校区最新 5 条
    const syncCampusHistory = async (campus: CampusCode, localKws: string[]) => {
      if (localKws.length === 0) return;
      for (let i = localKws.length - 1; i >= 0; i--) {
        await pool.query(
          `INSERT INTO user_search_history (user_id, campus_code, keyword, updated_at)
           VALUES (?, ?, ?, DATE_SUB(NOW(), INTERVAL ? SECOND))
           ON DUPLICATE KEY UPDATE updated_at = GREATEST(updated_at, VALUES(updated_at))`,
          [userId, campus, localKws[i], i + 1]
        );
      }
      const [keepRows] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM user_search_history
         WHERE user_id = ? AND campus_code = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
        [userId, campus, MAX_HISTORY_PER_CAMPUS]
      );
      const keepIds = keepRows.map((r) => Number(r.id));
      if (keepIds.length > 0) {
        await pool.query(
          `DELETE FROM user_search_history
           WHERE user_id = ? AND campus_code = ? AND id NOT IN (?)`,
          [userId, campus, keepIds]
        );
      }
    };

    await Promise.all([
      syncCampusHistory('nh', cleanHistoryNh),
      syncCampusHistory('wc', cleanHistoryWc),
    ]);

    return this.getUserStateSnapshot(userId);
  }
}

export const userActivityRepository = new UserActivityRepository();
