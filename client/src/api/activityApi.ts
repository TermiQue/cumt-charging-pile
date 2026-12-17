import {
  CampusCode,
  CampusSearchHistory,
  DefaultCampusMode,
  SortMode,
  StartPageMode,
  UsageActionType,
} from '../types';
import { LocalActivitySyncPayload } from '../utils/localActivityStorage';
import {
  apiRequestJson,
  normalizeCampusMode,
  normalizeSortMode,
  normalizeStartPage,
} from './http';

export interface RemotePersonalizationSnapshot {
  defaultPage?: StartPageMode;
  defaultSort?: SortMode;
  defaultCampus?: DefaultCampusMode;
  pinnedSuids: string[];
  searchHistory: CampusSearchHistory;
  frequencyScores: Record<string, number>;
}

export function fetchGuestSession(
  signal?: AbortSignal
): Promise<RemotePersonalizationSnapshot & { anonId: string }> {
  return apiRequestJson('/api/guest/me', {
    signal,
    fallbackError: '获取访客个性化状态失败',
  });
}

export function syncLegacyGuestActivityApi(
  payload: LocalActivitySyncPayload
): Promise<RemotePersonalizationSnapshot & { anonId: string }> {
  return apiRequestJson('/api/guest/sync-legacy', {
    method: 'POST',
    body: payload,
    fallbackError: '迁移访客配置失败',
  });
}

export async function pinChargingPile(token: string | null, suid: string): Promise<string[]> {
  const data = await apiRequestJson<{ pinnedSuids: string[] }>('/api/pins', {
    method: 'POST',
    token,
    body: { suid },
    fallbackError: '置顶失败',
  });
  return data.pinnedSuids;
}

export async function unpinChargingPile(token: string | null, suid: string): Promise<string[]> {
  const data = await apiRequestJson<{ pinnedSuids: string[] }>(
    `/api/pins/${encodeURIComponent(suid)}`,
    {
      method: 'DELETE',
      token,
      fallbackError: '取消置顶失败',
    }
  );
  return data.pinnedSuids;
}

export async function movePinnedChargingPile(
  token: string | null,
  suid: string,
  direction: 'up' | 'down'
): Promise<string[]> {
  const data = await apiRequestJson<{ pinnedSuids: string[] }>(
    `/api/pins/${encodeURIComponent(suid)}/move`,
    {
      method: 'PATCH',
      token,
      body: { direction },
      fallbackError: '调整置顶顺序失败',
    }
  );
  return data.pinnedSuids;
}

export async function addRemoteSearchHistory(
  token: string | null,
  campus: CampusCode,
  keyword: string
): Promise<CampusSearchHistory> {
  const data = await apiRequestJson<{ searchHistory: CampusSearchHistory }>(
    '/api/user/search-history',
    {
      method: 'POST',
      token,
      body: { campus, keyword },
      fallbackError: '保存搜索记录失败',
    }
  );
  return data.searchHistory;
}

export async function removeRemoteSearchHistory(
  token: string | null,
  campus: CampusCode,
  keyword: string
): Promise<CampusSearchHistory> {
  const data = await apiRequestJson<{ searchHistory: CampusSearchHistory }>(
    '/api/user/search-history',
    {
      method: 'DELETE',
      token,
      body: { campus, keyword },
      fallbackError: '删除搜索记录失败',
    }
  );
  return data.searchHistory;
}

export function syncLocalActivityToCloudApi(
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
  return apiRequestJson('/api/user/sync-local', {
    method: 'POST',
    token,
    body: payload,
    fallbackError: '同步配置与使用记录失败',
  });
}

export async function reportPileUsage(
  token: string | null,
  suids: string[],
  action: UsageActionType,
  options?: { keepalive?: boolean }
): Promise<Record<string, number>> {
  const data = await apiRequestJson<{ frequencyScores: Record<string, number> }>(
    '/api/user/usage',
    {
      method: 'POST',
      token,
      body: { suids, action },
      keepalive: Boolean(options?.keepalive || action === 'launch_miniprogram'),
      fallbackError: '同步查询频率失败',
    }
  );
  return data.frequencyScores;
}

export function clearSearchHistoryOnlyApi(
  token: string | null
): Promise<{ searchHistory: CampusSearchHistory }> {
  return apiRequestJson('/api/user/search-history/all', {
    method: 'DELETE',
    token,
    fallbackError: '清空搜索记录失败',
  });
}

export function clearFrequencyRecordsOnlyApi(
  token: string | null
): Promise<{ frequencyScores: Record<string, number> }> {
  return apiRequestJson('/api/user/frequency', {
    method: 'DELETE',
    token,
    fallbackError: '清空频率记录失败',
  });
}

export async function updateUserPreferencesApi(
  token: string | null,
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
  const data = await apiRequestJson<{
    defaultPage?: StartPageMode;
    defaultSort?: SortMode;
    defaultCampus?: DefaultCampusMode;
  }>('/api/user/preferences', {
    method: 'PATCH',
    token,
    body: patch,
    fallbackError: '保存偏好设置失败',
  });
  return {
    defaultPage: normalizeStartPage(data.defaultPage),
    defaultSort: normalizeSortMode(data.defaultSort),
    defaultCampus: normalizeCampusMode(data.defaultCampus),
  };
}
