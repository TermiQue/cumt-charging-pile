import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { CampusCode } from '../types';
import {
  authRepository,
  CampusPreference,
  SortModePreference,
  StartPageMode,
} from './authRepository';
import { database } from './database';
import { AppHttpError } from './errors';
import { pileRepository } from './pileRepository';
import {
  ACTION_WEIGHTS,
  CampusSearchHistory,
  LocalActivitySyncInput,
  UsageActionType,
  userActivityRepository,
} from './userActivityRepository';

// 14 天指数半衰期常数：ln(2) / (14 * 86400) ≈ 5.73038e-7 s^-1
const HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);
const MAX_HISTORY_PER_CAMPUS = 5;

interface MemGuestPreferences {
  defaultPage: StartPageMode | null;
  defaultSort: SortModePreference | null;
  defaultCampus: CampusPreference | null;
  mergedUserId: number | null;
}

export interface GuestSessionSnapshot {
  anonId: string;
  defaultPage: StartPageMode;
  defaultSort: SortModePreference;
  defaultCampus: CampusPreference;
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}

/**
 * 非注册访客服务端个性化仓储（以浏览器会话标识 anon_id 在服务端持久留存偏好、置顶、搜索历史与衰减频率，并在登录/注册时无损合并至账户）
 */
class GuestActivityRepository {
  private memProfiles = new Map<string, MemGuestPreferences>();
  private memPins = new Map<string, string[]>();
  private memSearchHistory = new Map<string, CampusSearchHistory>();
  private memPileStats = new Map<
    string,
    Map<string, { hitCount: number; score: number; lastTs: number }>
  >();

  private async ensureGuestProfileRow(anonId: string, conn?: PoolConnection): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      if (!this.memProfiles.has(anonId)) {
        this.memProfiles.set(anonId, {
          defaultPage: null,
          defaultSort: null,
          defaultCampus: null,
          mergedUserId: null,
        });
      }
      return;
    }

    const sql = `
      INSERT INTO guest_profiles (anon_id, last_active_at)
      VALUES (?, NOW())
      ON DUPLICATE KEY UPDATE last_active_at = NOW()
    `;
    if (conn) {
      await conn.query(sql, [anonId]);
    } else {
      await pool.query(sql, [anonId]);
    }
  }

  async getExplicitPreferences(anonId: string): Promise<{
    defaultPage: StartPageMode | null;
    defaultSort: SortModePreference | null;
    defaultCampus: CampusPreference | null;
  }> {
    const pool = database.getPool();
    if (!pool) {
      const mem = this.memProfiles.get(anonId);
      return {
        defaultPage: mem?.defaultPage ?? null,
        defaultSort: mem?.defaultSort ?? null,
        defaultCampus: mem?.defaultCampus ?? null,
      };
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT default_page, default_sort, default_campus
       FROM guest_profiles
       WHERE anon_id = ?
       LIMIT 1`,
      [anonId]
    );
    if (rows.length === 0) {
      return { defaultPage: null, defaultSort: null, defaultCampus: null };
    }

    // 异步刷新已存在访客记录的最近活跃时间
    void pool
      .query('UPDATE guest_profiles SET last_active_at = NOW() WHERE anon_id = ?', [anonId])
      .catch(() => {});

    const r = rows[0];
    return {
      defaultPage: r.default_page === 'home' || r.default_page === 'map' ? r.default_page : null,
      defaultSort:
        r.default_sort === 'distance' ||
        r.default_sort === 'alphabetical' ||
        r.default_sort === 'frequency'
          ? r.default_sort
          : null,
      defaultCampus:
        r.default_campus === 'distance' || r.default_campus === 'nh' || r.default_campus === 'wc'
          ? r.default_campus
          : null,
    };
  }

  async getGuestSessionSnapshot(anonId: string): Promise<GuestSessionSnapshot> {
    const [explicitPrefs, pinnedSuids, searchHistory, frequencyScores] = await Promise.all([
      this.getExplicitPreferences(anonId),
      this.listPinnedSuids(anonId),
      this.getSearchHistory(anonId),
      this.getFrequencyScores(anonId),
    ]);

    return {
      anonId,
      defaultPage: explicitPrefs.defaultPage ?? 'home',
      defaultSort: explicitPrefs.defaultSort ?? 'distance',
      defaultCampus: explicitPrefs.defaultCampus ?? 'distance',
      pinnedSuids,
      searchHistory,
      frequencyScores,
    };
  }

  async updateGuestPreferences(
    anonId: string,
    patch: {
      defaultPage?: StartPageMode;
      defaultSort?: SortModePreference;
      defaultCampus?: CampusPreference;
    }
  ): Promise<{
    defaultPage: StartPageMode;
    defaultSort: SortModePreference;
    defaultCampus: CampusPreference;
  }> {
    const nextPage: StartPageMode | undefined =
      patch.defaultPage === 'home' || patch.defaultPage === 'map'
        ? patch.defaultPage
        : undefined;
    const nextSort: SortModePreference | undefined =
      patch.defaultSort === 'distance' ||
      patch.defaultSort === 'alphabetical' ||
      patch.defaultSort === 'frequency'
        ? patch.defaultSort
        : undefined;
    const nextCampus: CampusPreference | undefined =
      patch.defaultCampus === 'distance' ||
      patch.defaultCampus === 'nh' ||
      patch.defaultCampus === 'wc'
        ? patch.defaultCampus
        : undefined;

    const pool = database.getPool();
    if (!pool) {
      const cur = this.memProfiles.get(anonId) || {
        defaultPage: null,
        defaultSort: null,
        defaultCampus: null,
        mergedUserId: null,
      };
      if (nextPage !== undefined) cur.defaultPage = nextPage;
      if (nextSort !== undefined) cur.defaultSort = nextSort;
      if (nextCampus !== undefined) cur.defaultCampus = nextCampus;
      this.memProfiles.set(anonId, cur);
      return {
        defaultPage: cur.defaultPage ?? 'home',
        defaultSort: cur.defaultSort ?? 'distance',
        defaultCampus: cur.defaultCampus ?? 'distance',
      };
    }

    await this.ensureGuestProfileRow(anonId);
    const sets: string[] = ['last_active_at = NOW()'];
    const params: string[] = [];

    if (nextPage !== undefined) {
      sets.push('default_page = ?');
      params.push(nextPage);
    }
    if (nextSort !== undefined) {
      sets.push('default_sort = ?');
      params.push(nextSort);
    }
    if (nextCampus !== undefined) {
      sets.push('default_campus = ?');
      params.push(nextCampus);
    }

    if (params.length > 0) {
      params.push(anonId);
      await pool.query(
        `UPDATE guest_profiles SET ${sets.join(', ')} WHERE anon_id = ?`,
        params
      );
    }

    const updated = await this.getExplicitPreferences(anonId);
    return {
      defaultPage: updated.defaultPage ?? 'home',
      defaultSort: updated.defaultSort ?? 'distance',
      defaultCampus: updated.defaultCampus ?? 'distance',
    };
  }

  private async batchRewritePinOrders(
    conn: PoolConnection,
    anonId: string,
    orderedSuids: string[]
  ): Promise<void> {
    if (orderedSuids.length === 0) return;
    const cases: string[] = [];
    const params: Array<string | number> = [];
    orderedSuids.forEach((suid, idx) => {
      cases.push('WHEN ? THEN ?');
      params.push(suid, idx);
    });
    params.push(anonId);
    await conn.query(
      `UPDATE guest_pinned_piles
       SET pin_order = CASE pile_suid ${cases.join(' ')} ELSE pin_order END
       WHERE anon_id = ?`,
      params
    );
  }

  async listPinnedSuids(anonId: string): Promise<string[]> {
    const pool = database.getPool();
    if (!pool) {
      return (this.memPins.get(anonId) || []).slice();
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT pile_suid
       FROM guest_pinned_piles
       WHERE anon_id = ?
       ORDER BY pin_order ASC`,
      [anonId]
    );
    return rows.map((r) => String(r.pile_suid)).filter((s) => pileRepository.isValidSuid(s));
  }

  async pinPile(anonId: string, suid: string): Promise<string[]> {
    if (!pileRepository.isValidSuid(suid)) {
      throw new AppHttpError(400, '无效的充电桩编号');
    }

    if (!database.getPool()) {
      await this.ensureGuestProfileRow(anonId);
      const list = (this.memPins.get(anonId) || []).slice();
      if (!list.includes(suid)) {
        list.push(suid);
        this.memPins.set(anonId, list);
      }
      return list;
    }

    return database.withTransaction(async (conn) => {
      await this.ensureGuestProfileRow(anonId, conn);
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [anonId]
      );
      const current = rows.map((r) => String(r.pile_suid));
      if (!current.includes(suid) && current.length < 120) {
        await conn.query(
          'INSERT INTO guest_pinned_piles (anon_id, pile_suid, pin_order) VALUES (?, ?, ?)',
          [anonId, suid, current.length]
        );
        current.push(suid);
      }
      return current.filter((s) => pileRepository.isValidSuid(s));
    });
  }

  async unpinPile(anonId: string, suid: string): Promise<string[]> {
    if (!database.getPool()) {
      const list = (this.memPins.get(anonId) || []).filter((s) => s !== suid);
      this.memPins.set(anonId, list);
      return list;
    }

    return database.withTransaction(async (conn) => {
      await this.ensureGuestProfileRow(anonId, conn);
      await conn.query(
        'DELETE FROM guest_pinned_piles WHERE anon_id = ? AND pile_suid = ?',
        [anonId, suid]
      );
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [anonId]
      );
      const remaining = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      await this.batchRewritePinOrders(conn, anonId, remaining);
      return remaining;
    });
  }

  async movePinnedPile(
    anonId: string,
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
      const updated = swapInSameCampus(this.memPins.get(anonId) || []);
      this.memPins.set(anonId, updated);
      return updated;
    }

    return database.withTransaction(async (conn) => {
      await this.ensureGuestProfileRow(anonId, conn);
      const [rows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [anonId]
      );
      const current = rows
        .map((r) => String(r.pile_suid))
        .filter((s) => pileRepository.isValidSuid(s));
      const updated = swapInSameCampus(current);
      await this.batchRewritePinOrders(conn, anonId, updated);
      return updated;
    });
  }

  async getSearchHistory(anonId: string): Promise<CampusSearchHistory> {
    const pool = database.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(anonId);
      return {
        nh: cur ? cur.nh.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
        wc: cur ? cur.wc.slice(0, MAX_HISTORY_PER_CAMPUS) : [],
      };
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campus_code, keyword
       FROM guest_search_history
       WHERE anon_id = ?
       ORDER BY updated_at DESC`,
      [anonId]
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
    anonId: string,
    campus: CampusCode,
    rawKeyword: string
  ): Promise<CampusSearchHistory> {
    const keyword = rawKeyword.trim().slice(0, 32);
    if (!keyword) {
      return this.getSearchHistory(anonId);
    }

    if (!database.getPool()) {
      await this.ensureGuestProfileRow(anonId);
      const cur = this.memSearchHistory.get(anonId) || { nh: [], wc: [] };
      const list = cur[campus].filter((k) => k !== keyword && !keyword.startsWith(k));
      list.unshift(keyword);
      cur[campus] = list.slice(0, MAX_HISTORY_PER_CAMPUS);
      this.memSearchHistory.set(anonId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await database.withTransaction(async (conn) => {
      await this.ensureGuestProfileRow(anonId, conn);
      await conn.query(
        `DELETE FROM guest_search_history
         WHERE anon_id = ? AND campus_code = ? AND updated_at > DATE_SUB(NOW(), INTERVAL 12 SECOND)
           AND ? LIKE CONCAT(keyword, '%') AND keyword <> ?`,
        [anonId, campus, keyword, keyword]
      );

      await conn.query(
        `INSERT INTO guest_search_history (anon_id, campus_code, keyword, updated_at)
         VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE updated_at = NOW()`,
        [anonId, campus, keyword]
      );

      const [keepRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM guest_search_history
         WHERE anon_id = ? AND campus_code = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT ?`,
        [anonId, campus, MAX_HISTORY_PER_CAMPUS]
      );
      const keepIds = keepRows.map((r) => Number(r.id));
      if (keepIds.length > 0) {
        await conn.query(
          `DELETE FROM guest_search_history
           WHERE anon_id = ? AND campus_code = ? AND id NOT IN (?)`,
          [anonId, campus, keepIds]
        );
      }
    });

    return this.getSearchHistory(anonId);
  }

  async removeSearchHistoryItem(
    anonId: string,
    campus: CampusCode,
    keyword: string
  ): Promise<CampusSearchHistory> {
    const clean = keyword.trim();
    const pool = database.getPool();
    if (!pool) {
      const cur = this.memSearchHistory.get(anonId) || { nh: [], wc: [] };
      cur[campus] = cur[campus].filter((k) => k !== clean);
      this.memSearchHistory.set(anonId, cur);
      return { nh: cur.nh.slice(), wc: cur.wc.slice() };
    }

    await pool.query(
      'DELETE FROM guest_search_history WHERE anon_id = ? AND campus_code = ? AND keyword = ?',
      [anonId, campus, clean]
    );
    return this.getSearchHistory(anonId);
  }

  async clearSearchHistoryOnly(anonId: string): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memSearchHistory.delete(anonId);
      return;
    }
    await pool.query('DELETE FROM guest_search_history WHERE anon_id = ?', [anonId]);
  }

  async getFrequencyScores(anonId: string): Promise<Record<string, number>> {
    const pool = database.getPool();
    if (!pool) {
      const map = this.memPileStats.get(anonId);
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
       FROM guest_pile_stats
       WHERE anon_id = ?`,
      [HALF_LIFE_LAMBDA, anonId]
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
    anonId: string,
    suids: string[],
    action: UsageActionType
  ): Promise<Record<string, number>> {
    const weight = ACTION_WEIGHTS[action] ?? 1.0;
    const validSuids = Array.from(
      new Set(suids.map((s) => s.trim()).filter((s) => pileRepository.isValidSuid(s)))
    ).slice(0, 14);

    if (validSuids.length === 0) {
      return this.getFrequencyScores(anonId);
    }

    const pool = database.getPool();
    if (!pool) {
      await this.ensureGuestProfileRow(anonId);
      const now = Date.now();
      let map = this.memPileStats.get(anonId);
      if (!map) {
        map = new Map();
        this.memPileStats.set(anonId, map);
      }
      for (const suid of validSuids) {
        const prev = map.get(suid);
        if (!prev) {
          map.set(suid, { hitCount: 1, score: weight, lastTs: now });
        } else {
          const dtSec = Math.max(0, (now - prev.lastTs) / 1000);
          const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + weight;
          map.set(suid, {
            hitCount: prev.hitCount + 1,
            score: Math.min(500, nextScore),
            lastTs: now,
          });
        }
      }
      return this.getFrequencyScores(anonId);
    }

    await this.ensureGuestProfileRow(anonId);

    const nowPlaceholders = validSuids.map(() => '(?, ?, 1, ?, NOW())').join(', ');
    const params: Array<number | string> = [];
    for (const suid of validSuids) {
      params.push(anonId, suid, weight);
    }
    params.push(HALF_LIFE_LAMBDA);

    await pool.query(
      `INSERT INTO guest_pile_stats (anon_id, pile_suid, hit_count, decay_score, last_interacted_at)
       VALUES ${nowPlaceholders}
       ON DUPLICATE KEY UPDATE
         decay_score = LEAST(500, decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score)),
         hit_count = hit_count + 1,
         last_interacted_at = NOW()`,
      params
    );

    return this.getFrequencyScores(anonId);
  }

  async clearFrequencyStatsOnly(anonId: string): Promise<void> {
    const pool = database.getPool();
    if (!pool) {
      this.memPileStats.delete(anonId);
      return;
    }
    await pool.query('DELETE FROM guest_pile_stats WHERE anon_id = ?', [anonId]);
  }

  /**
   * 一次性吸收旧版浏览器遗留的 localStorage 访客数据至服务端 guest_* 表（升级平滑过渡）
   */
  async syncLegacyLocalToGuest(
    anonId: string,
    input: LocalActivitySyncInput & {
      defaultPage?: unknown;
      defaultSort?: unknown;
      defaultCampus?: unknown;
    }
  ): Promise<GuestSessionSnapshot> {
    const patchPage =
      input.defaultPage === 'home' || input.defaultPage === 'map'
        ? input.defaultPage
        : undefined;
    const patchSort =
      input.defaultSort === 'distance' ||
      input.defaultSort === 'alphabetical' ||
      input.defaultSort === 'frequency'
        ? input.defaultSort
        : undefined;
    const patchCampus =
      input.defaultCampus === 'distance' ||
      input.defaultCampus === 'nh' ||
      input.defaultCampus === 'wc'
        ? input.defaultCampus
        : undefined;

    if (patchPage !== undefined || patchSort !== undefined || patchCampus !== undefined) {
      await this.updateGuestPreferences(anonId, {
        defaultPage: patchPage,
        defaultSort: patchSort,
        defaultCampus: patchCampus,
      });
    }

    const cleanPins = Array.isArray(input.pinnedSuids)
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
    const freqDeltas = new Map<string, number>();
    if (Array.isArray(input.frequencyItems)) {
      for (const item of input.frequencyItems.slice(0, 120)) {
        if (!item || typeof item.suid !== 'string') continue;
        const suid = item.suid.trim();
        if (!pileRepository.isValidSuid(suid)) continue;
        const rawScore = Number(item.score);
        if (!Number.isFinite(rawScore) || rawScore <= 0) continue;
        const capped = Math.min(500, rawScore);
        const lastTs =
          typeof item.lastTs === 'number' && Number.isFinite(item.lastTs) && item.lastTs > 0
            ? Math.min(nowMs, item.lastTs)
            : nowMs;
        const dtSec = Math.max(0, (nowMs - lastTs) / 1000);
        const decayed = capped * Math.exp(-HALF_LIFE_LAMBDA * dtSec);
        if (decayed >= 0.01) {
          freqDeltas.set(suid, (freqDeltas.get(suid) ?? 0) + decayed);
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
      await this.ensureGuestProfileRow(anonId);
      for (const s of cleanPins) {
        await this.pinPile(anonId, s);
      }
      if (freqDeltas.size > 0) {
        let map = this.memPileStats.get(anonId);
        if (!map) {
          map = new Map();
          this.memPileStats.set(anonId, map);
        }
        for (const [suid, delta] of freqDeltas.entries()) {
          const prev = map.get(suid);
          if (!prev) {
            map.set(suid, { hitCount: 1, score: delta, lastTs: nowMs });
          } else {
            const dtSec = Math.max(0, (nowMs - prev.lastTs) / 1000);
            const nextScore = prev.score * Math.exp(-HALF_LIFE_LAMBDA * dtSec) + delta;
            map.set(suid, {
              hitCount: prev.hitCount + 1,
              score: Math.min(500, nextScore),
              lastTs: nowMs,
            });
          }
        }
      }
      for (let i = cleanHistoryNh.length - 1; i >= 0; i--) {
        await this.addSearchHistory(anonId, 'nh', cleanHistoryNh[i]);
      }
      for (let i = cleanHistoryWc.length - 1; i >= 0; i--) {
        await this.addSearchHistory(anonId, 'wc', cleanHistoryWc[i]);
      }
      return this.getGuestSessionSnapshot(anonId);
    }

    if (
      cleanPins.length > 0 ||
      freqDeltas.size > 0 ||
      cleanHistoryNh.length > 0 ||
      cleanHistoryWc.length > 0
    ) {
      await this.ensureGuestProfileRow(anonId);
    }

    if (cleanPins.length > 0) {
      await database.withTransaction(async (conn) => {
        const [rows] = await conn.query<RowDataPacket[]>(
          'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC FOR UPDATE',
          [anonId]
        );
        const existingSet = new Set(rows.map((r) => String(r.pile_suid)));
        const toAppend = cleanPins.filter((s) => !existingSet.has(s));
        if (toAppend.length > 0) {
          const baseOrder = rows.length;
          const placeholders = toAppend.map(() => '(?, ?, ?)').join(', ');
          const params: Array<number | string> = [];
          toAppend.forEach((suid, idx) => {
            params.push(anonId, suid, baseOrder + idx);
          });
          await conn.query(
            `INSERT IGNORE INTO guest_pinned_piles (anon_id, pile_suid, pin_order) VALUES ${placeholders}`,
            params
          );
        }
      });
    }

    if (freqDeltas.size > 0) {
      const entries = Array.from(freqDeltas.entries());
      const placeholders = entries.map(() => '(?, ?, 1, ?, NOW())').join(', ');
      const params: Array<number | string> = [];
      for (const [suid, delta] of entries) {
        params.push(anonId, suid, delta);
      }
      params.push(HALF_LIFE_LAMBDA);

      await pool.query(
        `INSERT INTO guest_pile_stats (anon_id, pile_suid, hit_count, decay_score, last_interacted_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           decay_score = LEAST(500, decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score)),
           hit_count = hit_count + 1,
           last_interacted_at = NOW()`,
        params
      );
    }

    for (let i = cleanHistoryNh.length - 1; i >= 0; i--) {
      await this.addSearchHistory(anonId, 'nh', cleanHistoryNh[i]);
    }
    for (let i = cleanHistoryWc.length - 1; i >= 0; i--) {
      await this.addSearchHistory(anonId, 'wc', cleanHistoryWc[i]);
    }

    return this.getGuestSessionSnapshot(anonId);
  }

  /**
   * 登录 / 注册 / 重置密码时：将服务端留存的该浏览器会话（anon_id）访客配置与行为记录原子合并至云端账户，
   * 并重置该 anon_id 下待合并暂存项，避免重复叠加或退出登录后泄露账号数据。
   */
  async mergeServerGuestDataToUser(
    anonId: string | null,
    userId: number
  ): Promise<{
    mergedAny: boolean;
    defaultPage?: StartPageMode;
    defaultSort?: SortModePreference;
    defaultCampus?: CampusPreference;
  }> {
    if (!anonId) {
      return { mergedAny: false };
    }

    const pool = database.getPool();
    if (!pool) {
      const explicit = await this.getExplicitPreferences(anonId);
      const pins = await this.listPinnedSuids(anonId);
      const history = await this.getSearchHistory(anonId);
      const statsMap = this.memPileStats.get(anonId);
      const frequencyItems = statsMap
        ? Array.from(statsMap.entries()).map(([suid, item]) => ({
            suid,
            score: item.score,
            lastTs: item.lastTs,
          }))
        : [];

      const hasPref =
        explicit.defaultPage !== null ||
        explicit.defaultSort !== null ||
        explicit.defaultCampus !== null;
      const hasActivity =
        pins.length > 0 ||
        frequencyItems.length > 0 ||
        history.nh.length > 0 ||
        history.wc.length > 0;

      if (!hasPref && !hasActivity) {
        return { mergedAny: false };
      }

      let updatedPrefs:
        | {
            defaultPage: StartPageMode;
            defaultSort: SortModePreference;
            defaultCampus: CampusPreference;
          }
        | undefined;

      if (hasPref) {
        updatedPrefs = await authRepository.updateUserPreferences(userId, {
          defaultPage: explicit.defaultPage ?? undefined,
          defaultSort: explicit.defaultSort ?? undefined,
          defaultCampus: explicit.defaultCampus ?? undefined,
        });
      }

      if (hasActivity) {
        await userActivityRepository.syncLocalActivityToCloud(userId, {
          pinnedSuids: pins,
          frequencyItems,
          searchHistory: history,
        });
      }

      this.memPins.delete(anonId);
      this.memSearchHistory.delete(anonId);
      this.memPileStats.delete(anonId);
      this.memProfiles.set(anonId, {
        defaultPage: null,
        defaultSort: null,
        defaultCampus: null,
        mergedUserId: userId,
      });

      return {
        mergedAny: true,
        ...(updatedPrefs || {}),
      };
    }

    const [[prefRows], [pinRows], [histRows], [statRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        'SELECT default_page, default_sort, default_campus FROM guest_profiles WHERE anon_id = ? LIMIT 1',
        [anonId]
      ),
      pool.query<RowDataPacket[]>(
        'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC',
        [anonId]
      ),
      pool.query<RowDataPacket[]>(
        'SELECT campus_code, keyword FROM guest_search_history WHERE anon_id = ? ORDER BY updated_at DESC',
        [anonId]
      ),
      pool.query<RowDataPacket[]>(
        `SELECT pile_suid,
                hit_count,
                (decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW())))) AS effective_score
         FROM guest_pile_stats
         WHERE anon_id = ?`,
        [HALF_LIFE_LAMBDA, anonId]
      ),
    ]);

    const rawPref = prefRows[0];
    const patchPage: StartPageMode | undefined =
      rawPref?.default_page === 'home' || rawPref?.default_page === 'map'
        ? rawPref.default_page
        : undefined;
    const patchSort: SortModePreference | undefined =
      rawPref?.default_sort === 'distance' ||
      rawPref?.default_sort === 'alphabetical' ||
      rawPref?.default_sort === 'frequency'
        ? rawPref.default_sort
        : undefined;
    const patchCampus: CampusPreference | undefined =
      rawPref?.default_campus === 'distance' ||
      rawPref?.default_campus === 'nh' ||
      rawPref?.default_campus === 'wc'
        ? rawPref.default_campus
        : undefined;

    const guestPins = pinRows
      .map((r) => String(r.pile_suid))
      .filter((s) => pileRepository.isValidSuid(s));

    const nhHistory: string[] = [];
    const wcHistory: string[] = [];
    for (const r of histRows) {
      const code = String(r.campus_code);
      const kw = String(r.keyword);
      if (code === 'nh' && nhHistory.length < MAX_HISTORY_PER_CAMPUS) nhHistory.push(kw);
      else if (code === 'wc' && wcHistory.length < MAX_HISTORY_PER_CAMPUS) wcHistory.push(kw);
    }

    const validStats = statRows
      .map((r) => ({
        suid: String(r.pile_suid),
        hitCount: Math.max(1, Number(r.hit_count ?? 1)),
        score: Number(r.effective_score ?? 0),
      }))
      .filter(
        (item) =>
          pileRepository.isValidSuid(item.suid) &&
          Number.isFinite(item.score) &&
          item.score >= 0.01
      );

    const hasPref =
      patchPage !== undefined || patchSort !== undefined || patchCampus !== undefined;
    const hasActivity =
      guestPins.length > 0 ||
      nhHistory.length > 0 ||
      wcHistory.length > 0 ||
      validStats.length > 0;

    if (!hasPref && !hasActivity) {
      return { mergedAny: false };
    }

    let updatedPrefs:
      | {
          defaultPage: StartPageMode;
          defaultSort: SortModePreference;
          defaultCampus: CampusPreference;
        }
      | undefined;

    if (hasPref) {
      updatedPrefs = await authRepository.updateUserPreferences(userId, {
        defaultPage: patchPage,
        defaultSort: patchSort,
        defaultCampus: patchCampus,
      });
    }

    if (guestPins.length > 0 || nhHistory.length > 0 || wcHistory.length > 0) {
      await userActivityRepository.syncLocalActivityToCloud(userId, {
        pinnedSuids: guestPins,
        searchHistory: { nh: nhHistory, wc: wcHistory },
      });
    }

    if (validStats.length > 0) {
      const placeholders = validStats.map(() => '(?, ?, ?, ?, NOW())').join(', ');
      const params: Array<number | string> = [];
      for (const item of validStats) {
        params.push(userId, item.suid, item.hitCount, item.score);
      }
      params.push(HALF_LIFE_LAMBDA);

      await pool.query(
        `INSERT INTO user_pile_stats (user_id, pile_suid, hit_count, decay_score, last_interacted_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           decay_score = decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW()))) + VALUES(decay_score),
           hit_count = hit_count + VALUES(hit_count),
           last_interacted_at = NOW()`,
        params
      );
    }

    // 清理该会话 anon_id 已合并至账户的临时条目，并标记合并归属账号（供后续分析追溯）
    await Promise.all([
      pool.query('DELETE FROM guest_pinned_piles WHERE anon_id = ?', [anonId]),
      pool.query('DELETE FROM guest_search_history WHERE anon_id = ?', [anonId]),
      pool.query('DELETE FROM guest_pile_stats WHERE anon_id = ?', [anonId]),
      pool.query(
        `INSERT INTO guest_profiles (anon_id, default_page, default_sort, default_campus, merged_user_id, last_active_at)
         VALUES (?, NULL, NULL, NULL, ?, NOW())
         ON DUPLICATE KEY UPDATE
           default_page = NULL,
           default_sort = NULL,
           default_campus = NULL,
           merged_user_id = VALUES(merged_user_id),
           last_active_at = NOW()`,
        [anonId, userId]
      ),
    ]);

    return {
      mergedAny: true,
      ...(updatedPrefs || {}),
    };
  }
}

export const guestActivityRepository = new GuestActivityRepository();
