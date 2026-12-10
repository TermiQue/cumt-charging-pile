import {
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  SortMode,
  StartPageMode,
  UsageActionType,
} from '../types';

const AUTH_TOKEN_KEY = 'lameichezhu_auth_token';
const LEGACY_SEARCH_HISTORY_KEY = 'lameichezhu_search_history_v1';
const LEGACY_DEFAULT_PAGE_KEY = 'lameichezhu_default_page_v1';

const GUEST_PINS_STORAGE_KEY = 'lameichezhu_guest_pins_v1';
const GUEST_FREQ_STORAGE_KEY = 'lameichezhu_guest_freq_v1';
const GUEST_HISTORY_STORAGE_KEY = 'lameichezhu_guest_history_v1';
const GUEST_DEFAULT_PAGE_STORAGE_KEY = 'lameichezhu_guest_default_page_v1';
const GUEST_DEFAULT_SORT_STORAGE_KEY = 'lameichezhu_guest_default_sort_v1';
const GUEST_DEFAULT_CAMPUS_STORAGE_KEY = 'lameichezhu_guest_default_campus_v1';

const CLOUD_SNAPSHOT_CACHE_KEY = 'lameichezhu_cloud_snapshot_v1';
const MAX_HISTORY_PER_CAMPUS = 5;

// 与后端 MySQL 完全一致的动作权重与 14 天指数半衰期常数：ln(2) / (14 * 86400)
export const LOCAL_ACTION_WEIGHTS: Record<UsageActionType, number> = {
  launch_miniprogram: 5.0,
  expand: 3.0,
  refresh_focus: 2.0,
  inspect_port: 1.5,
  map_group: 1.5,
  search_hit: 1.0,
};

export const LOCAL_HALF_LIFE_LAMBDA = Math.LN2 / (14 * 86400);

export interface LocalFreqRecord {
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

export interface CachedCloudSnapshot {
  pinnedSuids: string[];
  frequencyScores: Record<string, number>;
  searchHistory: CampusSearchHistory;
  defaultPage: StartPageMode;
  defaultSort: SortMode;
  defaultCampus: DefaultCampusMode;
}

function isPlausibleSuid(val: unknown): val is string {
  return typeof val === 'string' && /^[0-9A-Za-z_-]{6,32}$/.test(val.trim());
}

function sanitizeHistoryObject(parsed: Partial<CampusSearchHistory> | null | undefined): CampusSearchHistory {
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

export function getGuestPinnedSuids(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GUEST_PINS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter(isPlausibleSuid).map((s) => s.trim()))
    ).slice(0, 60);
  } catch {
    return [];
  }
}

export function saveGuestPinnedSuids(suids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = Array.from(
      new Set(suids.filter(isPlausibleSuid).map((s) => s.trim()))
    ).slice(0, 60);
    if (clean.length === 0) {
      window.localStorage.removeItem(GUEST_PINS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(GUEST_PINS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function toggleGuestPinnedPile(suid: string, currentlyPinned: boolean): string[] {
  const cleanSuid = suid.trim();
  const cur = getGuestPinnedSuids();
  const next = currentlyPinned
    ? cur.filter((s) => s !== cleanSuid)
    : cur.includes(cleanSuid)
    ? cur
    : [...cur, cleanSuid];
  saveGuestPinnedSuids(next);
  return next;
}

export function moveGuestPinnedPile(
  suid: string,
  direction: 'up' | 'down',
  resolveCampus: (suid: string) => CampusCode | null
): string[] {
  const cleanSuid = suid.trim();
  const cur = getGuestPinnedSuids();
  const targetCampus = resolveCampus(cleanSuid);
  if (!targetCampus) return cur;

  const next = cur.slice();
  const sameCampusIndices: number[] = [];
  next.forEach((itemSuid, index) => {
    if (resolveCampus(itemSuid) === targetCampus) {
      sameCampusIndices.push(index);
    }
  });

  const posInCampus = sameCampusIndices.findIndex((idx) => next[idx] === cleanSuid);
  if (posInCampus === -1) return cur;

  const swapPos = direction === 'up' ? posInCampus - 1 : posInCampus + 1;
  if (swapPos < 0 || swapPos >= sameCampusIndices.length) {
    return cur;
  }

  const idxA = sameCampusIndices[posInCampus];
  const idxB = sameCampusIndices[swapPos];
  const tmp = next[idxA];
  next[idxA] = next[idxB];
  next[idxB] = tmp;

  saveGuestPinnedSuids(next);
  return next;
}

export function getGuestSearchHistory(): CampusSearchHistory {
  if (typeof window === 'undefined') return { nh: [], wc: [] };
  try {
    const raw = window.localStorage.getItem(GUEST_HISTORY_STORAGE_KEY);
    if (raw) {
      return sanitizeHistoryObject(JSON.parse(raw) as Partial<CampusSearchHistory>);
    }
    // 兼容旧版未登录用户已保存在本地的搜索历史，平滑一次性迁移至访客独立键
    if (!window.localStorage.getItem(AUTH_TOKEN_KEY)) {
      const legacyRaw = window.localStorage.getItem(LEGACY_SEARCH_HISTORY_KEY);
      if (legacyRaw) {
        const migrated = sanitizeHistoryObject(
          JSON.parse(legacyRaw) as Partial<CampusSearchHistory>
        );
        window.localStorage.removeItem(LEGACY_SEARCH_HISTORY_KEY);
        if (migrated.nh.length > 0 || migrated.wc.length > 0) {
          window.localStorage.setItem(GUEST_HISTORY_STORAGE_KEY, JSON.stringify(migrated));
        }
        return migrated;
      }
    }
    return { nh: [], wc: [] };
  } catch {
    return { nh: [], wc: [] };
  }
}

export function saveGuestSearchHistory(history: CampusSearchHistory): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = sanitizeHistoryObject(history);
    if (clean.nh.length === 0 && clean.wc.length === 0) {
      window.localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(GUEST_HISTORY_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // ignore
  }
}

/**
 * 读取未登录用户显式设置过的默认起始页（未设置过返回 null，以便登录已有账号时不误覆盖其云端起始页）
 */
export function getGuestExplicitDefaultPage(): StartPageMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GUEST_DEFAULT_PAGE_STORAGE_KEY);
    if (raw === 'home' || raw === 'map') return raw;
    return null;
  } catch {
    return null;
  }
}

export function saveGuestExplicitDefaultPage(page: StartPageMode | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (page === 'home' || page === 'map') {
      window.localStorage.setItem(GUEST_DEFAULT_PAGE_STORAGE_KEY, page);
    } else {
      window.localStorage.removeItem(GUEST_DEFAULT_PAGE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * 首屏同步读取当前生效的默认入口（已登录读云端镜像，未登录读本地访客设置）
 */
export function getInitialStartPage(): StartPageMode {
  if (typeof window === 'undefined') return 'home';
  try {
    const token = window.localStorage.getItem(AUTH_TOKEN_KEY);
    if (token) {
      const snap = getCachedCloudSnapshot();
      if (snap?.defaultPage === 'map' || snap?.defaultPage === 'home') {
        return snap.defaultPage;
      }
      const legacy = window.localStorage.getItem(LEGACY_DEFAULT_PAGE_KEY);
      return legacy === 'map' ? 'map' : 'home';
    }
    return getGuestExplicitDefaultPage() ?? 'home';
  } catch {
    return 'home';
  }
}

/**
 * 读取未登录用户显式设置过的默认排序方式（未设置过返回 null，以便登录已有账号时不误覆盖其云端排序偏好）
 */
export function getGuestExplicitDefaultSort(): SortMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GUEST_DEFAULT_SORT_STORAGE_KEY);
    if (raw === 'distance' || raw === 'alphabetical' || raw === 'frequency') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveGuestExplicitDefaultSort(sort: SortMode | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (sort === 'distance' || sort === 'alphabetical' || sort === 'frequency') {
      window.localStorage.setItem(GUEST_DEFAULT_SORT_STORAGE_KEY, sort);
    } else {
      window.localStorage.removeItem(GUEST_DEFAULT_SORT_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * 首屏同步读取当前生效的默认排序偏好（已登录读云端镜像，未登录读本地访客设置，系统默认按距离并在无定位时兜底字母）
 */
export function getInitialSortPreference(): SortMode {
  if (typeof window === 'undefined') return 'distance';
  try {
    const token = window.localStorage.getItem(AUTH_TOKEN_KEY);
    if (token) {
      const snap = getCachedCloudSnapshot();
      if (
        snap?.defaultSort === 'distance' ||
        snap?.defaultSort === 'alphabetical' ||
        snap?.defaultSort === 'frequency'
      ) {
        return snap.defaultSort;
      }
      return 'distance';
    }
    return getGuestExplicitDefaultSort() ?? 'distance';
  } catch {
    return 'distance';
  }
}

/**
 * 读取未登录用户显式设置过的默认校区（未设置过返回 null，以便登录已有账号时不误覆盖其云端校区偏好）
 */
export function getGuestExplicitDefaultCampus(): DefaultCampusMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GUEST_DEFAULT_CAMPUS_STORAGE_KEY);
    if (raw === 'distance' || raw === 'nh' || raw === 'wc') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveGuestExplicitDefaultCampus(campusPref: DefaultCampusMode | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (campusPref === 'distance' || campusPref === 'nh' || campusPref === 'wc') {
      window.localStorage.setItem(GUEST_DEFAULT_CAMPUS_STORAGE_KEY, campusPref);
    } else {
      window.localStorage.removeItem(GUEST_DEFAULT_CAMPUS_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * 首屏同步读取当前生效的默认校区偏好（已登录读云端镜像，未登录读本地访客设置，系统默认按距离自动识别）
 */
export function getInitialCampusPreference(): DefaultCampusMode {
  if (typeof window === 'undefined') return 'distance';
  try {
    const token = window.localStorage.getItem(AUTH_TOKEN_KEY);
    if (token) {
      const snap = getCachedCloudSnapshot();
      if (
        snap?.defaultCampus === 'distance' ||
        snap?.defaultCampus === 'nh' ||
        snap?.defaultCampus === 'wc'
      ) {
        return snap.defaultCampus;
      }
      return 'distance';
    }
    return getGuestExplicitDefaultCampus() ?? 'distance';
  } catch {
    return 'distance';
  }
}

export function getGuestRawFreqMap(): Record<string, LocalFreqRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(GUEST_FREQ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

    const out: Record<string, LocalFreqRecord> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isPlausibleSuid(k) || !v || typeof v !== 'object') continue;
      const rec = v as Partial<LocalFreqRecord>;
      const score = Number(rec.score);
      const lastTs = Number(rec.lastTs);
      if (Number.isFinite(score) && score > 0 && Number.isFinite(lastTs) && lastTs > 0) {
        out[k.trim()] = { score: Math.min(500, score), lastTs };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveGuestRawFreqMap(map: Record<string, LocalFreqRecord>): void {
  if (typeof window === 'undefined') return;
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      window.localStorage.removeItem(GUEST_FREQ_STORAGE_KEY);
    } else {
      window.localStorage.setItem(GUEST_FREQ_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function computeEffectiveScoresFromRaw(
  rawMap: Record<string, LocalFreqRecord>,
  nowMs = Date.now()
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [suid, entry] of Object.entries(rawMap)) {
    const dtSec = Math.max(0, (nowMs - entry.lastTs) / 1000);
    const decayed = entry.score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec);
    if (Number.isFinite(decayed) && decayed >= 0.01) {
      out[suid] = Math.round(decayed * 10000) / 10000;
    }
  }
  return out;
}

export function getGuestEffectiveFreqScores(): Record<string, number> {
  return computeEffectiveScoresFromRaw(getGuestRawFreqMap());
}

export function recordGuestPileUsage(
  suids: string[],
  action: UsageActionType
): Record<string, number> {
  const weight = LOCAL_ACTION_WEIGHTS[action] ?? 1.0;
  const uniqueSuids = Array.from(
    new Set(suids.filter(isPlausibleSuid).map((s) => s.trim()))
  ).slice(0, 14);

  const rawMap = getGuestRawFreqMap();
  if (uniqueSuids.length === 0) {
    return computeEffectiveScoresFromRaw(rawMap);
  }

  const nowMs = Date.now();
  for (const suid of uniqueSuids) {
    const prev = rawMap[suid];
    if (!prev) {
      rawMap[suid] = { score: weight, lastTs: nowMs };
    } else {
      const dtSec = Math.max(0, (nowMs - prev.lastTs) / 1000);
      const nextScore = prev.score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec) + weight;
      rawMap[suid] = { score: Math.min(500, nextScore), lastTs: nowMs };
    }
  }

  // 顺带剔除已衰减至可忽略阈值以下的陈旧记录，保持 localStorage 轻量干净
  for (const [k, rec] of Object.entries(rawMap)) {
    const dtSec = Math.max(0, (nowMs - rec.lastTs) / 1000);
    if (rec.score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec) < 0.005) {
      delete rawMap[k];
    }
  }

  saveGuestRawFreqMap(rawMap);
  return computeEffectiveScoresFromRaw(rawMap, nowMs);
}

export function clearGuestFrequencyRecords(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GUEST_FREQ_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * 提取未登录期间积累的待上云数据（置顶、衰减频率分、搜索历史、显式修改过的默认起始页与默认排序）
 */
export function extractPendingGuestSyncPayload(): LocalActivitySyncPayload | null {
  const pinnedSuids = getGuestPinnedSuids();
  const rawFreq = getGuestRawFreqMap();
  const searchHistory = getGuestSearchHistory();
  const explicitDefaultPage = getGuestExplicitDefaultPage();
  const explicitDefaultSort = getGuestExplicitDefaultSort();
  const explicitDefaultCampus = getGuestExplicitDefaultCampus();
  const nowMs = Date.now();

  const frequencyItems: LocalActivitySyncPayload['frequencyItems'] = [];
  for (const [suid, rec] of Object.entries(rawFreq)) {
    const dtSec = Math.max(0, (nowMs - rec.lastTs) / 1000);
    if (rec.score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec) >= 0.01) {
      frequencyItems.push({
        suid,
        score: rec.score,
        lastTs: rec.lastTs,
      });
    }
  }

  const hasHistory = searchHistory.nh.length > 0 || searchHistory.wc.length > 0;

  if (
    pinnedSuids.length === 0 &&
    frequencyItems.length === 0 &&
    !hasHistory &&
    explicitDefaultPage === null &&
    explicitDefaultSort === null &&
    explicitDefaultCampus === null
  ) {
    return null;
  }

  return {
    pinnedSuids,
    frequencyItems,
    searchHistory,
    ...(explicitDefaultPage ? { defaultPage: explicitDefaultPage } : {}),
    ...(explicitDefaultSort ? { defaultSort: explicitDefaultSort } : {}),
    ...(explicitDefaultCampus ? { defaultCampus: explicitDefaultCampus } : {}),
  };
}

/**
 * 本地访客数据成功合并至云端账户后清空访客暂存区，防止重复叠加分值或退出登录后向他人泄露账号数据
 */
export function clearSyncedGuestActivity(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(GUEST_PINS_STORAGE_KEY);
    window.localStorage.removeItem(GUEST_FREQ_STORAGE_KEY);
    window.localStorage.removeItem(GUEST_HISTORY_STORAGE_KEY);
    window.localStorage.removeItem(GUEST_DEFAULT_PAGE_STORAGE_KEY);
    window.localStorage.removeItem(GUEST_DEFAULT_SORT_STORAGE_KEY);
    window.localStorage.removeItem(GUEST_DEFAULT_CAMPUS_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/**
 * 已登录用户的云端状态本地快启镜像（刷新页面首帧零闪烁还原，退出登录时立即清除）
 */
export function getCachedCloudSnapshot(): CachedCloudSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CLOUD_SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCloudSnapshot>;
    const pinnedSuids = Array.isArray(parsed.pinnedSuids)
      ? parsed.pinnedSuids.filter(isPlausibleSuid)
      : [];
    const frequencyScores: Record<string, number> = {};
    if (parsed.frequencyScores && typeof parsed.frequencyScores === 'object') {
      for (const [k, v] of Object.entries(parsed.frequencyScores)) {
        const num = Number(v);
        if (isPlausibleSuid(k) && Number.isFinite(num) && num >= 0.01) {
          frequencyScores[k] = num;
        }
      }
    }
    const searchHistory = sanitizeHistoryObject(parsed.searchHistory);
    const defaultPage: StartPageMode = parsed.defaultPage === 'map' ? 'map' : 'home';
    const defaultSort: SortMode =
      parsed.defaultSort === 'alphabetical' || parsed.defaultSort === 'frequency'
        ? parsed.defaultSort
        : 'distance';
    const defaultCampus: DefaultCampusMode =
      parsed.defaultCampus === 'nh' || parsed.defaultCampus === 'wc'
        ? parsed.defaultCampus
        : 'distance';
    return {
      pinnedSuids,
      frequencyScores,
      searchHistory,
      defaultPage,
      defaultSort,
      defaultCampus,
    };
  } catch {
    return null;
  }
}

export function saveCachedCloudSnapshot(snapshot: CachedCloudSnapshot | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!snapshot) {
      window.localStorage.removeItem(CLOUD_SNAPSHOT_CACHE_KEY);
    } else {
      window.localStorage.setItem(CLOUD_SNAPSHOT_CACHE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore
  }
}

/**
 * 乐观合并本地待同步数据与云端快照，保证点击登录成功瞬间 UI 无缝衔接无跳变
 */
export function mergeLocalAndCloudOptimistic(
  cloudPins: string[],
  cloudScores: Record<string, number>,
  cloudHistory: CampusSearchHistory | undefined,
  cloudDefaultPage: StartPageMode,
  cloudDefaultSort: SortMode,
  cloudDefaultCampus: DefaultCampusMode,
  pending: LocalActivitySyncPayload | null
): CachedCloudSnapshot {
  const safeCloudHistory = sanitizeHistoryObject(cloudHistory);
  if (!pending) {
    return {
      pinnedSuids: cloudPins,
      frequencyScores: cloudScores,
      searchHistory: safeCloudHistory,
      defaultPage: cloudDefaultPage,
      defaultSort: cloudDefaultSort,
      defaultCampus: cloudDefaultCampus,
    };
  }

  const mergedPins = cloudPins.slice();
  for (const s of pending.pinnedSuids) {
    if (!mergedPins.includes(s)) {
      mergedPins.push(s);
    }
  }

  const mergedScores: Record<string, number> = { ...cloudScores };
  const nowMs = Date.now();
  for (const item of pending.frequencyItems) {
    const dtSec = Math.max(0, (nowMs - item.lastTs) / 1000);
    const decayed = item.score * Math.exp(-LOCAL_HALF_LIFE_LAMBDA * dtSec);
    if (decayed >= 0.01) {
      mergedScores[item.suid] =
        Math.round(((mergedScores[item.suid] ?? 0) + decayed) * 10000) / 10000;
    }
  }

  const mergeKwList = (localArr: string[], remoteArr: string[]): string[] => {
    const out: string[] = [];
    for (const kw of [...localArr, ...remoteArr]) {
      if (!out.includes(kw)) out.push(kw);
    }
    return out.slice(0, MAX_HISTORY_PER_CAMPUS);
  };

  return {
    pinnedSuids: mergedPins,
    frequencyScores: mergedScores,
    searchHistory: {
      nh: mergeKwList(pending.searchHistory.nh, safeCloudHistory.nh),
      wc: mergeKwList(pending.searchHistory.wc, safeCloudHistory.wc),
    },
    defaultPage: pending.defaultPage ?? cloudDefaultPage,
    defaultSort: pending.defaultSort ?? cloudDefaultSort,
    defaultCampus: pending.defaultCampus ?? cloudDefaultCampus,
  };
}
