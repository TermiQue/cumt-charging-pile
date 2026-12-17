import {
  CampusCode,
  PileCatalogBrief,
  PileLiveStatus,
  PilesListResponse,
} from '../types';
import { UserCoordinates } from '../utils/geolocation';
import { apiRequestJson, rawApiFetch } from './http';

export function fetchHelpMarkdown(
  signal?: AbortSignal
): Promise<{ markdown: string; updatedAt: number }> {
  return apiRequestJson('/api/help', {
    signal,
    fallbackError: '加载帮助文档失败',
  });
}

export async function reportSiteVisit(): Promise<void> {
  try {
    await rawApiFetch('/api/stats/visit', {
      method: 'POST',
      keepalive: true,
    });
  } catch {
    // 统计上报失败静默忽略，绝不影响前台正常业务
  }
}

export async function fetchPileCatalog(signal?: AbortSignal): Promise<PileCatalogBrief[]> {
  const data = await apiRequestJson<{ items?: PileCatalogBrief[] }>('/api/piles/catalog', {
    signal,
  });
  return data.items || [];
}

export function fetchPileNodes(
  campus: CampusCode | 'auto',
  coords: UserCoordinates | null,
  signal?: AbortSignal
): Promise<PilesListResponse> {
  const params = new URLSearchParams({ campus });
  if (coords) {
    params.set('lat', String(coords.latitude));
    params.set('lng', String(coords.longitude));
    if (coords.accuracy !== undefined && coords.accuracy !== null) {
      params.set('acc', String(Math.round(coords.accuracy)));
    }
  }
  return apiRequestJson<PilesListResponse>(`/api/piles?${params.toString()}`, { signal });
}

export async function fetchLazyPileStatuses(
  suids: string[],
  options: {
    force?: boolean;
    trigger?: 'lazy' | 'heartbeat' | 'manual';
    signal?: AbortSignal;
  } = {}
): Promise<Record<string, PileLiveStatus>> {
  if (suids.length === 0) return {};
  const data = await apiRequestJson<{ statuses?: Record<string, PileLiveStatus> }>(
    '/api/piles/status',
    {
      method: 'POST',
      body: {
        suids,
        force: Boolean(options.force),
        trigger: options.trigger || 'lazy',
      },
      signal: options.signal,
    }
  );
  return data.statuses || {};
}
