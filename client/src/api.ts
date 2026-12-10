import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  PileCatalogBrief,
  PileLiveStatus,
  PilesListResponse,
  SortMode,
  StartPageMode,
  UsageActionType,
} from './types';
import {
  getInitialStartPage,
  LocalActivitySyncPayload,
} from './utils/localActivityStorage';
import { getTelemetryRequestHeaders } from './utils/telemetry';

function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const telemetryHeaders = getTelemetryRequestHeaders();
  const mergedHeaders: Record<string, string> = {
    ...telemetryHeaders,
    ...((init.headers as Record<string, string> | undefined) || {}),
  };
  return fetch(input, {
    ...init,
    headers: mergedHeaders,
  });
}

export interface UserCoordinates {
  latitude: number;
  longitude: number;
  accuracy?: number | null;
  heading?: number | null;
}

const AUTH_TOKEN_STORAGE_KEY = 'lameichezhu_auth_token';
const SEARCH_HISTORY_STORAGE_KEY = 'lameichezhu_search_history_v1';
const DEFAULT_START_PAGE_STORAGE_KEY = 'lameichezhu_default_page_v1';
const MAX_HISTORY_PER_CAMPUS = 5;

export class ApiRequestError extends Error {
  readonly status: number;
  readonly cooldownSeconds?: number;

  constructor(message: string, status: number, cooldownSeconds?: number) {
    super(message);
    this.status = status;
    this.cooldownSeconds = cooldownSeconds;
  }
}

export function getStoredAuthToken(): string | null {
  try {
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAuthToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function getStoredDefaultStartPage(): StartPageMode {
  return getInitialStartPage();
}

export function setStoredDefaultStartPage(page: StartPageMode | null): void {
  try {
    if (page) {
      window.localStorage.setItem(DEFAULT_START_PAGE_STORAGE_KEY, page);
    } else {
      window.localStorage.removeItem(DEFAULT_START_PAGE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export function clearLegacyLocalSearchHistory(): void {
  try {
    window.localStorage.removeItem(SEARCH_HISTORY_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function getLocalSearchHistory(): CampusSearchHistory {
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY);
    if (!raw) return { nh: [], wc: [] };
    const parsed = JSON.parse(raw) as Partial<CampusSearchHistory>;
    const cleanList = (arr: unknown): string[] =>
      Array.isArray(arr)
        ? arr
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim().slice(0, 32))
            .slice(0, MAX_HISTORY_PER_CAMPUS)
        : [];
    return {
      nh: cleanList(parsed.nh),
      wc: cleanList(parsed.wc),
    };
  } catch {
    return { nh: [], wc: [] };
  }
}

export function saveLocalSearchHistory(history: CampusSearchHistory): void {
  try {
    const payload: CampusSearchHistory = {
      nh: history.nh.slice(0, MAX_HISTORY_PER_CAMPUS),
      wc: history.wc.slice(0, MAX_HISTORY_PER_CAMPUS),
    };
    window.localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }
  if (!res.ok) {
    const msg = typeof payload.error === 'string' && payload.error ? payload.error : fallbackMsg;
    const cooldown =
      typeof payload.cooldownSeconds === 'number' ? payload.cooldownSeconds : undefined;
    throw new ApiRequestError(msg, res.status, cooldown);
  }
  return payload as T;
}

function acquireBrowserCoordinates(): Promise<UserCoordinates | null> {
  return new Promise((resolve) => {
    if (
      typeof navigator === 'undefined' ||
      !('geolocation' in navigator) ||
      (typeof window !== 'undefined' && !window.isSecureContext)
    ) {
      resolve(null);
      return;
    }

    const toCoords = (pos: GeolocationPosition): UserCoordinates => ({
      latitude: pos.coords.latitude,
      longitude: pos.coords.longitude,
      accuracy:
        typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
          ? pos.coords.accuracy
          : null,
      heading:
        typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)
          ? pos.coords.heading
          : null,
    });

    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(toCoords(pos)),
      (err) => {
        if (err.code === 1) {
          resolve(null);
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve(toCoords(pos)),
          () => resolve(null),
          {
            enableHighAccuracy: false,
            timeout: 6000,
            maximumAge: 120000,
          }
        );
      },
      {
        enableHighAccuracy: true,
        timeout: 6000,
        maximumAge: 30000,
      }
    );
  });
}

export function requestUserLocationOnce(options?: {
  onLateUpdate?: (coords: UserCoordinates) => void;
  fastRenderBudgetMs?: number;
}): Promise<UserCoordinates | null> {
  const budgetMs = options?.fastRenderBudgetMs ?? 4500;

  return new Promise((resolve) => {
    let settledEarly = false;

    const budgetTimer = window.setTimeout(() => {
      if (!settledEarly) {
        settledEarly = true;
        resolve(null);
      }
    }, budgetMs);

    void acquireBrowserCoordinates().then((coords) => {
      window.clearTimeout(budgetTimer);
      if (!settledEarly) {
        settledEarly = true;
        resolve(coords);
      } else if (coords && options?.onLateUpdate) {
        options.onLateUpdate(coords);
      }
    });
  });
}

export function subscribeUserLocation(
  onUpdate: (coords: UserCoordinates) => void
): () => void {
  if (
    typeof navigator === 'undefined' ||
    !('geolocation' in navigator) ||
    (typeof window !== 'undefined' && !window.isSecureContext)
  ) {
    return () => {};
  }

  let watchId: number | null = null;
  let disposed = false;
  let degradedToLowAccuracy = false;

  const toCoords = (pos: GeolocationPosition): UserCoordinates => ({
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    accuracy:
      typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
        ? pos.coords.accuracy
        : null,
    heading:
      typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading)
        ? pos.coords.heading
        : null,
  });

  const clearActiveWatch = () => {
    if (watchId !== null) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        // ignore
      }
      watchId = null;
    }
  };

  const startWatch = (highAccuracy: boolean) => {
    if (disposed) return;
    clearActiveWatch();
    try {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (!disposed) {
            onUpdate(toCoords(pos));
          }
        },
        (err) => {
          if (disposed) return;
          // 权限被拒绝时静默停止，不弹窗不报错
          if (err.code === 1) {
            clearActiveWatch();
            return;
          }
          // 室内或桌面端高精度 GPS 超时时自动降级至 Wi-Fi/基站定位监听
          if (highAccuracy && !degradedToLowAccuracy) {
            degradedToLowAccuracy = true;
            startWatch(false);
          }
        },
        {
          enableHighAccuracy: highAccuracy,
          timeout: highAccuracy ? 8000 : 12000,
          maximumAge: highAccuracy ? 8000 : 45000,
        }
      );
    } catch {
      // ignore
    }
  };

  startWatch(true);

  return () => {
    disposed = true;
    clearActiveWatch();
  };
}

export async function fetchHelpMarkdown(): Promise<{
  markdown: string;
  updatedAt: number;
}> {
  const res = await apiFetch('/api/help');
  return parseJsonOrThrow(res, '加载帮助文档失败');
}

export async function reportSiteVisit(): Promise<void> {
  try {
    await apiFetch('/api/stats/visit', {
      method: 'POST',
      keepalive: true,
    });
  } catch {
    // 统计上报失败静默忽略，绝不影响前台正常业务
  }
}

export async function fetchPileCatalog(): Promise<PileCatalogBrief[]> {
  const res = await apiFetch('/api/piles/catalog');
  const data = await parseJsonOrThrow<{ items?: PileCatalogBrief[] }>(res, `HTTP ${res.status}`);
  return data.items || [];
}

export async function fetchPileNodes(
  campus: CampusCode | 'auto',
  coords: UserCoordinates | null
): Promise<PilesListResponse> {
  const params = new URLSearchParams({ campus });
  if (coords) {
    params.set('lat', String(coords.latitude));
    params.set('lng', String(coords.longitude));
    if (coords.accuracy !== undefined && coords.accuracy !== null) {
      params.set('acc', String(Math.round(coords.accuracy)));
    }
  }
  const res = await apiFetch(`/api/piles?${params.toString()}`);
  return parseJsonOrThrow<PilesListResponse>(res, `HTTP ${res.status}`);
}

export async function fetchLazyPileStatuses(
  suids: string[],
  options: { force?: boolean; trigger?: 'lazy' | 'heartbeat' | 'manual' } = {}
): Promise<Record<string, PileLiveStatus>> {
  if (suids.length === 0) return {};
  const res = await apiFetch('/api/piles/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      suids,
      force: Boolean(options.force),
      trigger: options.trigger || 'lazy',
    }),
  });
  const data = await parseJsonOrThrow<{ statuses?: Record<string, PileLiveStatus> }>(
    res,
    `HTTP ${res.status}`
  );
  return data.statuses || {};
}

export async function sendRegisterCode(
  email: string
): Promise<{ ok: boolean; cooldownSeconds: number; expireMinutes: number }> {
  const res = await apiFetch('/api/auth/send-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return parseJsonOrThrow(res, '验证码发送失败');
}

export async function registerAccount(
  email: string,
  code: string,
  password: string
): Promise<AuthSessionResponse> {
  const res = await apiFetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, password }),
  });
  return parseJsonOrThrow<AuthSessionResponse>(res, '注册失败');
}

export async function sendPasswordResetCode(
  email: string
): Promise<{ ok: boolean; cooldownSeconds: number; expireMinutes: number }> {
  const res = await apiFetch('/api/auth/send-reset-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return parseJsonOrThrow(res, '验证码发送失败');
}

export async function resetAccountPassword(
  email: string,
  code: string,
  newPassword: string
): Promise<AuthSessionResponse> {
  const res = await apiFetch('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, newPassword }),
  });
  return parseJsonOrThrow<AuthSessionResponse>(res, '重置密码失败');
}

export async function loginAccount(
  email: string,
  password: string
): Promise<AuthSessionResponse> {
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseJsonOrThrow<AuthSessionResponse>(res, '登录失败');
}

export async function fetchCurrentSession(token: string): Promise<{
  user: AuthUser;
  defaultPage?: StartPageMode;
  defaultSort?: SortMode;
  defaultCampus?: DefaultCampusMode;
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}> {
  const res = await apiFetch('/api/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonOrThrow(res, '登录状态校验失败');
}

export async function changeAccountPassword(
  token: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const res = await apiFetch('/api/auth/password', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  await parseJsonOrThrow(res, '修改密码失败');
}

export async function pinChargingPile(token: string, suid: string): Promise<string[]> {
  const res = await apiFetch('/api/pins', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ suid }),
  });
  const data = await parseJsonOrThrow<{ pinnedSuids: string[] }>(res, '置顶失败');
  return data.pinnedSuids;
}

export async function unpinChargingPile(token: string, suid: string): Promise<string[]> {
  const res = await apiFetch(`/api/pins/${encodeURIComponent(suid)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await parseJsonOrThrow<{ pinnedSuids: string[] }>(res, '取消置顶失败');
  return data.pinnedSuids;
}

export async function movePinnedChargingPile(
  token: string,
  suid: string,
  direction: 'up' | 'down'
): Promise<string[]> {
  const res = await apiFetch(`/api/pins/${encodeURIComponent(suid)}/move`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ direction }),
  });
  const data = await parseJsonOrThrow<{ pinnedSuids: string[] }>(res, '调整置顶顺序失败');
  return data.pinnedSuids;
}

export async function addRemoteSearchHistory(
  token: string,
  campus: CampusCode,
  keyword: string
): Promise<CampusSearchHistory> {
  const res = await apiFetch('/api/user/search-history', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ campus, keyword }),
  });
  const data = await parseJsonOrThrow<{ searchHistory: CampusSearchHistory }>(
    res,
    '保存搜索记录失败'
  );
  return data.searchHistory;
}

export async function removeRemoteSearchHistory(
  token: string,
  campus: CampusCode,
  keyword: string
): Promise<CampusSearchHistory> {
  const res = await apiFetch('/api/user/search-history', {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ campus, keyword }),
  });
  const data = await parseJsonOrThrow<{ searchHistory: CampusSearchHistory }>(
    res,
    '删除搜索记录失败'
  );
  return data.searchHistory;
}

export async function syncLocalActivityToCloudApi(
  token: string,
  payload: LocalActivitySyncPayload
): Promise<{
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
  defaultPage: StartPageMode;
  defaultSort: SortMode;
  defaultCampus: DefaultCampusMode;
}> {
  const res = await apiFetch('/api/user/sync-local', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(res, '同步本地配置与使用记录失败');
}

export async function reportPileUsage(
  token: string,
  suids: string[],
  action: UsageActionType,
  options?: { keepalive?: boolean }
): Promise<Record<string, number>> {
  const res = await apiFetch('/api/user/usage', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ suids, action }),
    keepalive: Boolean(options?.keepalive || action === 'launch_miniprogram'),
  });
  const data = await parseJsonOrThrow<{ frequencyScores: Record<string, number> }>(
    res,
    '同步查询频率失败'
  );
  return data.frequencyScores;
}

export async function clearSearchHistoryOnlyApi(
  token: string
): Promise<{ searchHistory: CampusSearchHistory }> {
  const res = await apiFetch('/api/user/search-history/all', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonOrThrow(res, '清空搜索记录失败');
}

export async function clearFrequencyRecordsOnlyApi(
  token: string
): Promise<{ frequencyScores: Record<string, number> }> {
  const res = await apiFetch('/api/user/frequency', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonOrThrow(res, '清空频率记录失败');
}

export async function updateUserPreferencesApi(
  token: string,
  patch: {
    defaultPage?: StartPageMode;
    defaultSort?: SortMode;
    defaultCampus?: DefaultCampusMode;
  }
): Promise<{
  defaultPage: StartPageMode;
  defaultSort: SortMode;
  defaultCampus: DefaultCampusMode;
}> {
  const res = await apiFetch('/api/user/preferences', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const data = await parseJsonOrThrow<{
    defaultPage?: StartPageMode;
    defaultSort?: SortMode;
    defaultCampus?: DefaultCampusMode;
  }>(res, '保存偏好设置失败');
  return {
    defaultPage: data.defaultPage === 'map' ? 'map' : 'home',
    defaultSort:
      data.defaultSort === 'alphabetical' || data.defaultSort === 'frequency'
        ? data.defaultSort
        : 'distance',
    defaultCampus:
      data.defaultCampus === 'nh' || data.defaultCampus === 'wc'
        ? data.defaultCampus
        : 'distance',
  };
}
