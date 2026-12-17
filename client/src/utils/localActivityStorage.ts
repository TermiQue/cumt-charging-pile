import {
  CampusSearchHistory,
  DefaultCampusMode,
  SortMode,
  StartPageMode,
} from '../types';

const AUTH_TOKEN_KEY = 'lameichezhu_auth_token';

// 以下旧版本地业务缓存键将在启动时一次性读取迁移后彻底清除，浏览器从此仅缓存区分会话的 ID / 登录令牌
const LEGACY_NON_ID_STORAGE_KEYS = [
  'lameichezhu_search_history_v1',
  'lameichezhu_default_page_v1',
  'lameichezhu_guest_pins_v1',
  'lameichezhu_guest_freq_v1',
  'lameichezhu_guest_history_v1',
  'lameichezhu_guest_default_page_v1',
  'lameichezhu_guest_default_sort_v1',
  'lameichezhu_guest_default_campus_v1',
  'lameichezhu_cloud_snapshot_v1',
] as const;

const MAX_HISTORY_PER_CAMPUS = 5;
const LOCAL_HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);

interface LegacyFreqRecord {
  score: number;
  lastTs: number;
}

export interface LocalActivitySyncPayload {
  pinnedSuids: string[];
  frequencyItems: Array<{
    suid: string;
    score: number;
    lastTs: number;
  }>;
  searchHistory: CampusSearchHistory;
  defaultPage?: StartPageMode;
  defaultSort?: SortMode;
  defaultCampus?: DefaultCampusMode;
}

function isPlausibleSuid(val: unknown): val is string {
  return typeof val === 'string' && /^[0-9A-Za-z_-]{6,32}$/.test(val.trim());
}

function sanitizeHistoryObject(
  parsed: Partial<CampusSearchHistory> | null | undefined
): CampusSearchHistory {
  const cleanList = (arr: unknown): string[] =>
    Array.isArray(arr)
      ? Array.from(
          new Set(
            arr
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              .map((x) => x.trim().slice(0, 32))
          )
        ).slice(0, MAX_HISTORY_PER_CAMPUS)
      : [];
  return {
    nh: cleanList(parsed?.nh),
    wc: cleanList(parsed?.wc),
  };
}

/**
 * 页面启动时执行一次性旧版本地业务缓存提取与彻底清理：
 * 1. 若旧版浏览器中仍残留未上云的访客数据（置顶、频率、搜索历史、默认偏好），提取为一次性迁移载荷上传至服务端；
 * 2. 立即从 localStorage 删除全部非会话标识键，确保浏览器仅保留区分会话的 ID（lameichezhu_anon_id_v1 / 登录令牌）。
 */
export function consumeAndPurgeLegacyBrowserStorage(): LocalActivitySyncPayload | null {
  if (typeof window === 'undefined') return null;

  try {
    let pinnedSuids: string[] = [];
    const rawPins = window.localStorage.getItem('lameichezhu_guest_pins_v1');
    if (rawPins) {
      try {
        const parsed = JSON.parse(rawPins) as unknown;
        if (Array.isArray(parsed)) {
          pinnedSuids = Array.from(
            new Set(parsed.filter(isPlausibleSuid).map((s) => s.trim()))
          ).slice(0, 60);
        }
      } catch {
        // ignore malformed legacy pins
      }
    }

    let searchHistory: CampusSearchHistory = { nh: [], wc: [] };
    const rawGuestHist = window.localStorage.getItem('lameichezhu_guest_history_v1');
    const rawLegacyHist = !window.localStorage.getItem(AUTH_TOKEN_KEY)
      ? window.localStorage.getItem('lameichezhu_search_history_v1')
      : null;
    const histSource = rawGuestHist || rawLegacyHist;
    if (histSource) {
      try {
        searchHistory = sanitizeHistoryObject(
          JSON.parse(histSource) as Partial<CampusSearchHistory>
        );
      } catch {
        // ignore malformed legacy history
      }
    }

    const frequencyItems: LocalActivitySyncPayload['frequencyItems'] = [];
    const rawFreq = window.localStorage.getItem('lameichezhu_guest_freq_v1');
    if (rawFreq) {
      try {
        const parsed = JSON.parse(rawFreq) as unknown;
        const nowMs = Date.now();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (!isPlausibleSuid(k) || !v || typeof v !== 'object') continue;
            const rec = v as Partial<LegacyFreqRecord>;
            const score = Number(rec.score);
            const lastTs = Number(rec.lastTs);
            if (Number.isFinite(score) && score > 0 && Number.isFinite(lastTs) && lastTs > 0) {
              const dtSec = Math.max(0, (nowMs - lastTs) / 1000);
              if (score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec) >= 0.01) {
                frequencyItems.push({
                  suid: k.trim(),
                  score: Math.min(500, score),
                  lastTs,
                });
              }
            }
          }
        }
      } catch {
        // ignore malformed legacy frequency map
      }
    }

    const rawPage = window.localStorage.getItem('lameichezhu_guest_default_page_v1');
    const explicitPage: StartPageMode | null =
      rawPage === 'home' || rawPage === 'map' ? rawPage : null;

    const rawSort = window.localStorage.getItem('lameichezhu_guest_default_sort_v1');
    const explicitSort: SortMode | null =
      rawSort === 'distance' || rawSort === 'alphabetical' || rawSort === 'frequency'
        ? rawSort
        : null;

    const rawCampus = window.localStorage.getItem('lameichezhu_guest_default_campus_v1');
    const explicitCampus: DefaultCampusMode | null =
      rawCampus === 'distance' || rawCampus === 'nh' || rawCampus === 'wc' ? rawCampus : null;

    // 彻底清空全部非会话标识 localStorage 键
    for (const key of LEGACY_NON_ID_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }

    const hasHistory = searchHistory.nh.length > 0 || searchHistory.wc.length > 0;
    if (
      pinnedSuids.length === 0 &&
      frequencyItems.length === 0 &&
      !hasHistory &&
      explicitPage === null &&
      explicitSort === null &&
      explicitCampus === null
    ) {
      return null;
    }

    return {
      pinnedSuids,
      frequencyItems,
      searchHistory,
      ...(explicitPage ? { defaultPage: explicitPage } : {}),
      ...(explicitSort ? { defaultSort: explicitSort } : {}),
      ...(explicitCampus ? { defaultCampus: explicitCampus } : {}),
    };
  } catch {
    return null;
  }
}
