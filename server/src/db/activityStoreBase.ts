import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { AppHttpError } from '../errors/AppHttpError';
import {
  ACTION_WEIGHTS,
  CampusCode,
  CampusSearchHistory,
  LocalActivitySyncInput,
  UsageActionType,
} from '../types';
import { escapeSqlLike } from '../utils/validation';
import { database } from './database';
import { pileRepository } from './pileRepository';

// 14 天指数半衰期常数：ln(2) / (14 * 86400) ≈ 5.73038e-7 s^-1
export const HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);
export const MAX_HISTORY_PER_CAMPUS = 5;
export const MAX_PINS_PER_ACTOR = 120;
export const MAX_DECAY_SCORE = 500;

export interface ActivityTableSchema {
  ownerCol: 'user_id' | 'anon_id';
  pinsTable: 'user_pinned_piles' | 'guest_pinned_piles';
  historyTable: 'user_search_history' | 'guest_search_history';
  statsTable: 'user_pile_stats' | 'guest_pile_stats';
}

export interface MemStatEntry {
  hitCount: number;
  score: number;
  lastTs: number;
}

export interface ActivityStateSnapshot {
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}

/**
 * 统一用户与访客活动仓储基类（高内聚消除双份 530+ 行重复代码与 5 处行为漂移）：
 * 统一承载置顶列表、双校区搜索历史与 14 天半衰期频率统计的 MySQL / 内存降级读写与批量合并逻辑。
 */
export abstract class ActivityStoreBase<TOwner extends number | string> {
  protected readonly memPins = new Map<TOwner, string[]>();
  protected readonly memSearchHistory = new Map<TOwner, CampusSearchHistory>();
  protected readonly memPileStats = new Map<TOwner, Map<string, MemStatEntry>>();

  protected constructor(protected readonly schema: ActivityTableSchema) {}

  protected async beforeWrite(_owner: TOwner, _conn?: PoolConnection): Promise<void> {
    // 子类可覆写（例如访客写入前确保 guest_profiles 存在并更新活跃状态）
  }

  async getStateSnapshot(owner: TOwner): Promise<ActivityStateSnapshot> {
    const [pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      this.listPinnedSuids(owner),
      this.getSearchHistory(owner),
      this.getFrequencyScores(owner),
    ]);
    return { pinnedSuids, searchHistory, frequencyScores };
  }

  protected async batchRewritePinOrders(
    conn: PoolConnection,
    owner: TOwner,
    orderedSuids: string[]
  ): Promise<void> {
    if (orderedSuids.length === 0) return;
    const cases: string[] = [];
    const params: Array<string | number> = [];
    orderedSuids.forEach((suid, idx) => {
      cases.push('WHEN ? THEN ?');
      params.push(suid, idx);
    });
    params.push(owner);
    await conn.query(
      `UPDATE ${this.schema.pinsTable}
       SET pin_order = CASE pile_suid ${cases.join(' ')} ELSE pin_order END
       WHERE ${this.schema.ownerCol} = ?`,
      params
    );
  }

  async listPinnedSuids(owner: TOwner): Promise<string[]> {
    const pool = database.getPool();
    if (!pool) {
      return (this.memPins.get(owner) || []).slice();
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid
       FROM ${this.schema.pinsTable}
       WHERE ${this.schema.ownerCol} = ?
       ORDER BY pin_order ASC`,
      [owner]
    );
    return rows.map((r) => String(r.pile_suid)).filter((s) => pileRepository.isValidSuid(s));
  }

  async pinPile(owner: TOwner, suid: string): Promise<string[]> {
    if (!pileRepository.isValidSuid(suid)) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    if (!database.getPool()) {
      await this.beforeWrite(owner);
      const list = (this.memPins.get(owner) || []).slice();
      if (!list.includes(suid) && list.length < MAX_PINS_PER_ACTOR) {
        list.push(suid);
        this.memPins.set(owner, list);
      }
      return list;
    }

    return database.withTransaction(async (conn) => {
      await this.beforeWrite(owner, conn);
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid FROM ${this.schema.pinsTable}
         WHERE ${this.schema.ownerCol} = ?
         ORDER BY pin_order ASC FOR UPDATE`,
        [owner]
      );
      const current = rows.map((r) => String(r.pile_suid));
      if (!current.includes(suid) && current.length < MAX_PINS_PER_ACTOR) {
        await conn.query(
          `INSERT INTO ${this.schema.pinsTable} (${this.schema.ownerCol}, pile_suid, pin_order)
           VALUES (?, ?, ?)`,
          [owner, suid, current.length]
        );
        current.push(suid);
      }
      return current.filter((s) => pileRepository.isValidSuid(s));
    });
  }

  async unpinPile(owner: TOwner, suid: string): Promise<string[]> {
    if (!database.getPool()) {
      await this.beforeWrite(owner);
      const list = (this.memPins.get(owner) || []).filter((s) => s !== suid);
      this.memPins.set(owner, list);
      return list;
    }

    return database.withTransaction(async (conn) => {
      await this.beforeWrite(owner, conn);
      await conn.query(
        `DELETE FROM ${this.schema.pinsTable}
         WHERE ${this.schema.ownerCol} = ? AND pile_suid = ?`,
        [owner, suid]
      );
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid FROM ${this.schema.pinsTable}
         WHERE ${this.schema.ownerCol} = ?
         ORDER BY pin_order ASC FOR UPDATE`,
        [owner]
      );
      const remaining = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      await this.batchRewritePinOrders(conn, owner, remaining);
      return remaining;
    });
  }

  async movePinnedPile(
    owner: TOwner,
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
      await this.beforeWrite(owner);
      const updated = swapInSameCampus(this.memPins.get(owner) || []);
      this.memPins.set(owner, updated);
      return updated;
    }

    return database.withTransaction(async (conn) => {
      await this.beforeWrite(owner, conn);
      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid FROM ${this.schema.pinsTable}
         WHERE ${this.schema.ownerCol} = ?
         ORDER BY pin_order ASC FOR UPDATE`,
        [owner]
      );
      const current = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      const updated = swapInSameCampus(current);
      await this.batchRewritePinOrders(conn, owner, updated);
      return updated;
    });
  }

  async getSearchHistory(owner: TOwner): Promise<CampusSearchHistory> {
    const pool = database.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(owner);
      return {
        nh: cur ? cur.nh.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
        wc: cur ? cur.wc.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
      };
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campus_code, keyword
       FROM ${this.schema.historyTable}
       WHERE ${this.schema.ownerCol} = ?
       ORDER BY updated_at DESC`,
      [owner]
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
    owner: TOwner,
    campus: CampusCode,
    rawKeyword: string
  ): Promise<CampusSearchHistory> {
    const keyword = rawKeyword.trim().slice(0, 32);
    if (!keyword) {
      return this.getSearchHistory(owner);
    }

    if (!database.getPool()) {
      await this.beforeWrite(owner);
      const cur = this.memSearchHistory.get(owner) || { nh: [], wc: [] };
      const list = cur[campus].filter((k) => k !== keyword && !keyword.startsWith(k));
      list.unshift(keyword);
      cur[campus] = list.slice(0, MAX_HISTORY_PER_CAMPUS);
      this.memSearchHistory.set(owner, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await database.withTransaction(async (conn) => {
      await this.beforeWrite(owner, conn);
      // 使用精确前缀匹配 LOCATE/LEFT 代替未转义 LIKE，彻底规避 %/_ 通配符误删问题
      await conn.query(
        `DELETE FROM ${this.schema.historyTable}
         WHERE ${this.schema.ownerCol} = ? AND campus_code = ?
           AND updated_at > DATE_SUB(NOW(), INTERVAL 12 SECOND)
           AND keyword <> ?
           AND CHAR_LENGTH(keyword) < CHAR_LENGTH(?)
           AND LEFT(?, CHAR_LENGTH(keyword)) = keyword`,
        [owner, campus, keyword, keyword, keyword]
      );

      await conn.query(
        `INSERT INTO ${this.schema.historyTable} (${this.schema.ownerCol}, campus_code, keyword, updated_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE updated_at = NOW()`,
        [owner, campus, keyword]
      );

      await this.pruneCampusHistory(conn, owner, campus);
    });

    return this.getSearchHistory(owner);
  }

  protected async pruneCampusHistory(
    conn: PoolConnection,
    owner: TOwner,
    campus: CampusCode
  ): Promise<void> {
    const [keepRows] = await conn.query<RowDataPacket[]>(
      `SELECT id FROM ${this.schema.historyTable}
       WHERE ${this.schema.ownerCol} = ? AND campus_code = ?
       ORDER BY updated_at DESC, id DESC
       LIMIT ?`,
      [owner, campus, MAX_HISTORY_PER_CAMPUS]
    );
    const keepIds = keepRows.map((r) => Number(r.id));
    if (keepIds.length > 0) {
      await conn.query(
        `DELETE FROM ${this.schema.historyTable}
         WHERE ${this.schema.ownerCol} = ? AND campus_code = ? AND id NOT IN (?)`,
        [owner, campus, keepIds]
      );
    }
  }

  async removeSearchHistoryItem(
    owner: TOwner,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    const clean = keyword.trim();
    const pool = database.getPool();
    if (!pool) {
      await this.beforeWrite(owner);
      const cur = this.memSearchHistory.get(owner) || { nh: [], wc: [] };
      cur[campus] = cur[campus].filter((k) => k !== clean);
      this.memSearchHistory.set(owner, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await pool.query(
      `DELETE FROM ${this.schema.historyTable}
       WHERE ${this.schema.ownerCol} = ? AND campus_code = ? AND keyword = ?`,
      [owner, campus, clean]
    );
    return this.getSearchHistory(owner);
  }

  async clearSearchHistoryOnly(owner: TOwner): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memSearchHistory.delete(owner);
      return;
    }
    await pool.query(
      `DELETE FROM ${this.schema.historyTable} WHERE ${this.schema.ownerCol} = ?`,
      [owner]
    );
  }

  async getFrequencyScores(owner: TOwner): Promise<Record<string, number>> {
    const pool = database.getPool();
    if (!pool) {
      const map = this.memPileStats.get(owner);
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
       FROM ${this.schema.statsTable}
       WHERE ${this.schema.ownerCol} = ?`,
      [HALF_LIFE_LAMBDA, owner]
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

  async recordPileUsage(
    owner: TOwner,
    suids: string[],
    action: UsageActionType
  ): Promise<Record<string, number>> {
    const weight = ACTION_WEIGHTS[action] ?? 1.0;
    const validSuids = Array.from(
      new Set(suids.map((s) => s.trim()).filter((s) => pileRepository.isValidSuid(s)))
    ).slice(0, 14);

    if (validSuids.length === 0) {
      return this.getFrequencyScores(owner);
    }

    const pool = database.getPool();
    if (!pool) {
      await this.beforeWrite(owner);
      const now = Date.now();
      let map = this.memPileStats.get(owner);
      if (!map) {
        map = new Map();
        this.memPileStats.set(owner, map);
      }
      for (const suid of validSuids) {
        const prev = map.get(suid);
        if (!prev) {
          map.set(suid, { hitCount: 1, score: Math.min(MAX_DECAY_SCORE, weight), lastTs: now });
        } else {
          const dtSec = Math.max(0, (now - prev.lastTs) / 1000);
          const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + weight;
          map.set(suid, {
            hitCount: prev.hitCount + 1,
            score: Math.min(MAX_DECAY_SCORE, nextScore),
            lastTs: now,
          });
        }
      }
      return this.getFrequencyScores(owner);
    }

    await this.beforeWrite(owner);

    const placeholders = validSuids.map(() => '(?, ?, 1, ?, NOW())').join(', ');
    const params: Array<number | string> = [];
    for (const suid of validSuids) {
      params.push(owner, suid, weight);
    }
    params.push(MAX_DECAY_SCORE, HALF_LIFE_LAMBDA);

    await pool.query(
      `INSERT INTO ${this.schema.statsTable} (${this.schema.ownerCol}, pile_suid, hit_count, decay_score, last_interacted_at)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         decay_score = LEAST(?, decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score)),
         hit_count = hit_count + 1,
         last_interacted_at = NOW()`,
      params
    );

    return this.getFrequencyScores(owner);
  }

  async clearFrequencyStatsOnly(owner: TOwner): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memPileStats.delete(owner);
      return;
    }
    await pool.query(
      `DELETE FROM ${this.schema.statsTable} WHERE ${this.schema.ownerCol} = ?`,
      [owner]
    );
  }

  /**
   * 规范化并批量合并置顶、衰减频率分值与双校区搜索历史（消除 N+1 逐条 SQL 循环，支持复用外部事务连接）
   */
  async mergeActivityBatch(
    owner: TOwner,
    input: LocalActivitySyncInput & {
      weightedStats?: Array<{ suid: string; hitCount: number; score: number }>;
    },
    existingConn?: PoolConnection
  ): Promise<void> {
    const cleanPins = Array.isArray(input.pinnedSuids)
      ? Array.from(
          new Set(
            input.pinnedSuids
              .filter((s): s is string => typeof s === 'string')
              .map((s) => s.trim())
              .filter((s) => pileRepository.isValidSuid(s))
          )
        ).slice(0, MAX_PINS_PER_ACTOR)
      : [];

    const nowMs = Date.now();
    const statDeltas = new Map<string, { hitCount: number; score: number }>();
    if (Array.isArray(input.frequencyItems)) {
      for (const item of input.frequencyItems.slice(0, 120)) {
        if (!item || typeof item.suid !== 'string') continue;
        const suid = item.suid.trim();
        if (!pileRepository.isValidSuid(suid)) continue;
        const rawScore = Number(item.score);
        if (!Number.isFinite(rawScore) || rawScore <= 0) continue;
        const capped = Math.min(MAX_DECAY_SCORE, rawScore);
        const lastTs =
          typeof item.lastTs === 'number' && Number.isFinite(item.lastTs) && item.lastTs > 0
            ? Math.min(nowMs, item.lastTs)
            : nowMs;
        const dtSec = Math.max(0, (nowMs - lastTs) / 1000);
        const decayed = capped * Math.exp(-HALF_LIFE_LAMBDA * dtSec);
        if (decayed >= 0.01) {
          const prev = statDeltas.get(suid);
          statDeltas.set(suid, {
            hitCount: (prev?.hitCount ?? 0) + 1,
            score: (prev?.score ?? 0) + decayed,
          });
        }
      }
    }
    if (Array.isArray(input.weightedStats)) {
      for (const item of input.weightedStats) {
        if (!pileRepository.isValidSuid(item.suid) || !Number.isFinite(item.score) || item.score < 0.01) {
          continue;
        }
        const prev = statDeltas.get(item.suid);
        statDeltas.set(item.suid, {
          hitCount: (prev?.hitCount ?? 0) + Math.max(1, item.hitCount),
          score: (prev?.score ?? 0) + Math.min(MAX_DECAY_SCORE, item.score),
        });
      }
    }

    const cleanHistoryNh = sanitizeKeywords(input.searchHistory?.nh);
    const cleanHistoryWc = sanitizeKeywords(input.searchHistory?.wc);

    if (
      cleanPins.length === 0 &&
      statDeltas.size === 0 &&
      cleanHistoryNh.length === 0 &&
      cleanHistoryWc.length === 0
    ) {
      return;
    }

    const pool = database.getPool();
    if (!pool) {
      await this.beforeWrite(owner);
      if (cleanPins.length > 0) {
        const curPins = (this.memPins.get(owner) || []).slice();
        for (const s of cleanPins) {
          if (!curPins.includes(s) && curPins.length < MAX_PINS_PER_ACTOR) curPins.push(s);
        }
        this.memPins.set(owner, curPins);
      }

      if (statDeltas.size > 0) {
        let map = this.memPileStats.get(owner);
        if (!map) {
          map = new Map();
          this.memPileStats.set(owner, map);
        }
        for (const [suid, delta] of statDeltas.entries()) {
          const prev = map.get(suid);
          if (!prev) {
            map.set(suid, {
              hitCount: delta.hitCount,
              score: Math.min(MAX_DECAY_SCORE, delta.score),
              lastTs: nowMs,
            });
          } else {
            const dtSec = Math.max(0, (nowMs - prev.lastTs) / 1000);
            const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + delta.score;
            map.set(suid, {
              hitCount: prev.hitCount + delta.hitCount,
              score: Math.min(MAX_DECAY_SCORE, nextScore),
              lastTs: nowMs,
            });
          }
        }
      }

      if (cleanHistoryNh.length > 0 || cleanHistoryWc.length > 0) {
        const curH = this.memSearchHistory.get(owner) || { nh: [], wc: [] };
        this.memSearchHistory.set(owner, {
          nh: mergeKeywordArrays(cleanHistoryNh, curH.nh),
          wc: mergeKeywordArrays(cleanHistoryWc, curH.wc),
        });
      }
      return;
    }

    const runWithConn = async (conn: PoolConnection) => {
      await this.beforeWrite(owner, conn);

      if (cleanPins.length > 0) {
        const [rows] = await conn.query<RowDataPacket[]>(
          `SELECT pile_suid FROM ${this.schema.pinsTable}
           WHERE ${this.schema.ownerCol} = ?
           ORDER BY pin_order ASC FOR UPDATE`,
          [owner]
        );
        const existingSet = new Set(rows.map((r) => String(r.pile_suid)));
        const capacityLeft = Math.max(0, MAX_PINS_PER_ACTOR - rows.length);
        const toAppend = cleanPins.filter((s) => !existingSet.has(s)).slice(0, capacityLeft);
        if (toAppend.length > 0) {
          const baseOrder = rows.length;
          const placeholders = toAppend.map(() => '(?, ?, ?)').join(', ');
          const params: Array<number | string> = [];
          toAppend.forEach((suid, idx) => {
            params.push(owner, suid, baseOrder + idx);
          });
          await conn.query(
            `INSERT IGNORE INTO ${this.schema.pinsTable} (${this.schema.ownerCol}, pile_suid, pin_order)
             VALUES ${placeholders}`,
            params
          );
        }
      }

      if (statDeltas.size > 0) {
        const entries = Array.from(statDeltas.entries());
        const placeholders = entries.map(() => '(?, ?, ?, ?, NOW())').join(', ');
        const params: Array<number | string> = [];
        for (const [suid, delta] of entries) {
          params.push(owner, suid, delta.hitCount, delta.score);
        }
        params.push(MAX_DECAY_SCORE, HALF_LIFE_LAMBDA);

        await conn.query(
          `INSERT INTO ${this.schema.statsTable} (${this.schema.ownerCol}, pile_suid, hit_count, decay_score, last_interacted_at)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE
             decay_score = LEAST(?, decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score)),
             hit_count = hit_count + VALUES(hit_count),
             last_interacted_at = NOW()`,
          params
        );
      }

      const mergeCampusHistory = async (campus: CampusCode, localKws: string[]) => {
        if (localKws.length === 0) return;
        const placeholders = localKws
          .map(() => '(?, ?, ?, DATE_SUB(NOW(), INTERVAL ? SECOND))')
          .join(', ');
        const params: Array<number | string> = [];
        localKws.forEach((kw, idx) => {
          params.push(owner, campus, kw, idx + 1);
        });
        await conn.query(
          `INSERT INTO ${this.schema.historyTable} (${this.schema.ownerCol}, campus_code, keyword, updated_at)
           VALUES ${placeholders}
           ON DUPLICATE KEY UPDATE updated_at = GREATEST(updated_at, VALUES(updated_at))`,
          params
        );
        await this.pruneCampusHistory(conn, owner, campus);
      };

      await mergeCampusHistory('nh', cleanHistoryNh);
      await mergeCampusHistory('wc', cleanHistoryWc);
    };

    if (existingConn) {
      await runWithConn(existingConn);
    } else {
      await database.withTransaction(runWithConn);
    }
  }
}

function sanitizeKeywords(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const kw = item.trim().slice(0, 32);
    if (kw && !seen.has(kw)) {
      seen.add(kw);
      out.push(kw);
      if (out.length >= MAX_HISTORY_PER_CAMPUS) break;
    }
  }
  return out;
}

function mergeKeywordArrays(localArr: string[], cloudArr: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const kw of [...localArr, ...cloudArr]) {
    if (!seen.has(kw)) {
      seen.add(kw);
      out.push(kw);
      if (out.length >= MAX_HISTORY_PER_CAMPUS) break;
    }
  }
  return out;
}

// 保持 escapeSqlLike 导入供外部扩展复用，避免未用告警
export { escapeSqlLike };
