import { PoolConnection, RowDataPacket } from 'mysql2/promise';
import {
  CampusPreference,
  CampusSearchHistory,
  LocalActivitySyncInput,
  SortModePreference,
  StartPageMode,
  UserPreferences,
  UserPreferencesPatch,
} from '../types';
import { BoundedTtlMap } from '../utils/lruCache';
import {
  parseCampusPreference,
  parseSortPreference,
  parseStartPage,
} from '../utils/validation';
import {
  ActivityStoreBase,
  HALF_LIFE_LAMBDA,
  MAX_HISTORY_PER_CAMPUS,
} from './activityStoreBase';
import { authRepository } from './authRepository';
import { database } from './database';
import { pileRepository } from './pileRepository';
import { userActivityRepository } from './userActivityRepository';

interface MemGuestPreferences {
  defaultPage: StartPageMode | null;
  defaultSort: SortModePreference | null;
  defaultCampus: CampusPreference | null;
  mergedUserId: number | null;
}

interface GuestSessionSnapshot extends UserPreferences {
  anonId: string;
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}

const TOUCH_THROTTLE_MS = 5 * 60 * 1000;
const MERGED_CLEAN_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * 非注册访客服务端个性化仓储（复用 ActivityStoreBase，增加偏好配置、单事务原子合并与零查库快路径）
 */
class GuestActivityRepository extends ActivityStoreBase<string> {
  private readonly memProfiles = new Map<string, MemGuestPreferences>();
  // 节流 guest_profiles.last_active_at 更新，避免每次只读拉取触发无意义写放大
  private readonly lastTouchCache = new BoundedTtlMap<string, true>(4000);
  // 记录已确认无待合并数据的 anonId，让已登录用户每次 GET /auth/me 跳过 4 次无谓 SQL 查询
  private readonly cleanMergedAnonCache = new BoundedTtlMap<string, true>(4000);

  constructor() {
    super({
      ownerCol: 'anon_id',
      pinsTable: 'guest_pinned_piles',
      historyTable: 'guest_search_history',
      statsTable: 'guest_pile_stats',
    });
  }

  protected override async beforeWrite(anonId: string, conn?: PoolConnection): Promise<void> {
    this.cleanMergedAnonCache.delete(anonId);
    await this.ensureGuestProfileRow(anonId, conn);
  }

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
    this.lastTouchCache.set(anonId, true, TOUCH_THROTTLE_MS);
  }

  private async getExplicitPreferences(anonId: string): Promise<{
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

    // 同一访客 5 分钟内最多异步刷新一次 last_active_at，消除高频只读接口写放大
    if (!this.lastTouchCache.get(anonId)) {
      this.lastTouchCache.set(anonId, true, TOUCH_THROTTLE_MS);
      void pool
        .query('UPDATE guest_profiles SET last_active_at = NOW() WHERE anon_id = ?', [anonId])
        .catch(() => {});
    }

    const r = rows[0];
    return {
      defaultPage: parseStartPage(r.default_page) ?? null,
      defaultSort: parseSortPreference(r.default_sort) ?? null,
      defaultCampus: parseCampusPreference(r.default_campus) ?? null,
    };
  }

  async getGuestSessionSnapshot(anonId: string): Promise<GuestSessionSnapshot> {
    const [explicitPrefs, state] = await Promise.all([
      this.getExplicitPreferences(anonId),
      this.getStateSnapshot(anonId),
    ]);

    return {
      anonId,
      defaultPage: explicitPrefs.defaultPage ?? 'home',
      defaultSort: explicitPrefs.defaultSort ?? 'distance',
      defaultCampus: explicitPrefs.defaultCampus ?? 'distance',
      ...state,
    };
  }

  async updateGuestPreferences(
    anonId: string,
    patch: UserPreferencesPatch
  ): Promise<UserPreferences> {
    const nextPage = parseStartPage(patch.defaultPage);
    const nextSort = parseSortPreference(patch.defaultSort);
    const nextCampus = parseCampusPreference(patch.defaultCampus);
    this.cleanMergedAnonCache.delete(anonId);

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

    // 单条 UPSERT 写入（替代原先 ensureGuestProfileRow + UPDATE + SELECT + 后台 UPDATE 的 4 次 SQL）
    const cols = ['anon_id', 'last_active_at'];
    const placeholders = ['?', 'NOW()'];
    const updates = ['last_active_at = NOW()'];
    const params: string[] = [anonId];

    if (nextPage !== undefined) {
      cols.push('default_page');
      placeholders.push('?');
      updates.push('default_page = VALUES(default_page)');
      params.push(nextPage);
    }
    if (nextSort !== undefined) {
      cols.push('default_sort');
      placeholders.push('?');
      updates.push('default_sort = VALUES(default_sort)');
      params.push(nextSort);
    }
    if (nextCampus !== undefined) {
      cols.push('default_campus');
      placeholders.push('?');
      updates.push('default_campus = VALUES(default_campus)');
      params.push(nextCampus);
    }

    await pool.query(
      `INSERT INTO guest_profiles (${cols.join(', ')})
       VALUES (${placeholders.join(', ')})
       ON DUPLICATE KEY UPDATE ${updates.join(', ')}`,
      params
    );
    this.lastTouchCache.set(anonId, true, TOUCH_THROTTLE_MS);

    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT default_page, default_sort, default_campus FROM guest_profiles WHERE anon_id = ? LIMIT 1',
      [anonId]
    );
    const r = rows[0];
    return {
      defaultPage: parseStartPage(r?.default_page) ?? 'home',
      defaultSort: parseSortPreference(r?.default_sort) ?? 'distance',
      defaultCampus: parseCampusPreference(r?.default_campus) ?? 'distance',
    };
  }

  /**
   * 一次性吸收旧版浏览器遗留的 localStorage 访客数据至服务端 guest_* 表（全批量单事务）
   */
  async syncLegacyLocalToGuest(
    anonId: string,
    input: LocalActivitySyncInput & {
      defaultPage?: unknown;
      defaultSort?: unknown;
      defaultCampus?: unknown;
    }
  ): Promise<GuestSessionSnapshot> {
    const patchPage = parseStartPage(input.defaultPage);
    const patchSort = parseSortPreference(input.defaultSort);
    const patchCampus = parseCampusPreference(input.defaultCampus);

    if (patchPage !== undefined || patchSort !== undefined || patchCampus !== undefined) {
      await this.updateGuestPreferences(anonId, {
        defaultPage: patchPage,
        defaultSort: patchSort,
        defaultCampus: patchCampus,
      });
    }

    await this.mergeActivityBatch(anonId, input);
    return this.getGuestSessionSnapshot(anonId);
  }

  /**
   * 登录 / 注册 / 重置密码 / 会话恢复时：将服务端留存的访客数据在单事务内真正原子合并至云端账户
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

    // 零查库快路径：近期已确认无待合并数据的会话直接返回，避免每次 GET /auth/me 浪费 4 次 DB 查询
    if (this.cleanMergedAnonCache.get(anonId)) {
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
        this.cleanMergedAnonCache.set(anonId, true, MERGED_CLEAN_CACHE_TTL_MS);
        return { mergedAny: false };
      }

      let updatedPrefs: UserPreferences | undefined;
      if (hasPref) {
        updatedPrefs = await authRepository.updateUserPreferences(userId, {
          defaultPage: explicit.defaultPage ?? undefined,
          defaultSort: explicit.defaultSort ?? undefined,
          defaultCampus: explicit.defaultCampus ?? undefined,
        });
      }

      if (hasActivity) {
        await userActivityRepository.mergeActivityBatch(userId, {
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
      this.cleanMergedAnonCache.set(anonId, true, MERGED_CLEAN_CACHE_TTL_MS);

      return {
        mergedAny: true,
        ...(updatedPrefs || {}),
      };
    }

    // 单次轻量探针：若 guest_profiles 无记录则必然无任何访客写入，避免盲目查询 4 张表
    const [probeRows] = await pool.query<RowDataPacket[]>(
      'SELECT default_page, default_sort, default_campus FROM guest_profiles WHERE anon_id = ? LIMIT 1',
      [anonId]
    );
    if (probeRows.length === 0) {
      this.cleanMergedAnonCache.set(anonId, true, MERGED_CLEAN_CACHE_TTL_MS);
      return { mergedAny: false };
    }

    const result = await database.withTransaction(async (conn) => {
      const [prefRows] = await conn.query<RowDataPacket[]>(
        'SELECT default_page, default_sort, default_campus FROM guest_profiles WHERE anon_id = ? LIMIT 1 FOR UPDATE',
        [anonId]
      );
      const [pinRows] = await conn.query<RowDataPacket[]>(
        'SELECT pile_suid FROM guest_pinned_piles WHERE anon_id = ? ORDER BY pin_order ASC FOR UPDATE',
        [anonId]
      );
      const [histRows] = await conn.query<RowDataPacket[]>(
        'SELECT campus_code, keyword FROM guest_search_history WHERE anon_id = ? ORDER BY updated_at DESC FOR UPDATE',
        [anonId]
      );
      const [statRows] = await conn.query<RowDataPacket[]>(
        `SELECT pile_suid,
                hit_count,
                (decay_score * EXP(-? * GREATEST(0, TIMESTAMPDIFF(SECOND, last_interacted_at, NOW())))) AS effective_score
         FROM guest_pile_stats
         WHERE anon_id = ?
         FOR UPDATE`,
        [HALF_LIFE_LAMBDA, anonId]
      );

      const rawPref = prefRows[0];
      const patchPage = parseStartPage(rawPref?.default_page);
      const patchSort = parseSortPreference(rawPref?.default_sort);
      const patchCampus = parseCampusPreference(rawPref?.default_campus);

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

      let updatedPrefs: UserPreferences | undefined;
      if (hasPref) {
        updatedPrefs = await authRepository.updateUserPreferencesInTx(conn, userId, {
          defaultPage: patchPage,
          defaultSort: patchSort,
          defaultCampus: patchCampus,
        });
      }

      if (hasActivity) {
        await userActivityRepository.mergeActivityBatch(
          userId,
          {
            pinnedSuids: guestPins,
            searchHistory: { nh: nhHistory, wc: wcHistory },
            weightedStats: validStats,
          },
          conn
        );
      }

      await conn.query('DELETE FROM guest_pinned_piles WHERE anon_id = ?', [anonId]);
      await conn.query('DELETE FROM guest_search_history WHERE anon_id = ?', [anonId]);
      await conn.query('DELETE FROM guest_pile_stats WHERE anon_id = ?', [anonId]);
      await conn.query(
        `UPDATE guest_profiles
         SET default_page = NULL,
             default_sort = NULL,
             default_campus = NULL,
             merged_user_id = ?,
             last_active_at = NOW()
         WHERE anon_id = ?`,
        [userId, anonId]
      );

      return {
        mergedAny: true,
        ...(updatedPrefs || {}),
      };
    });

    if (result.mergedAny) {
      authRepository.invalidateUserSessionCache(userId);
    }
    this.cleanMergedAnonCache.set(anonId, true, MERGED_CLEAN_CACHE_TTL_MS);
    return result;
  }
}

export const guestActivityRepository = new GuestActivityRepository();
