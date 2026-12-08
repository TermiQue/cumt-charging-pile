import { CampusCode, PileLiveStatus, PilesListResponse } from './types';

export interface UserCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * 单次尝试获取用户设备定位（仅在首次进入或手动刷新时调用，不持续监听）。
 */
export function requestUserLocationOnce(timeoutMs = 3600): Promise<UserCoordinates | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      resolve(null);
      return;
    }

    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs + 300);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        });
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 30000,
      }
    );
  });
}

export async function fetchPileNodes(
  campus: CampusCode | 'auto',
  coords: UserCoordinates | null
): Promise<PilesListResponse> {
  const params = new URLSearchParams({ campus });
  if (coords) {
    params.set('lat', String(coords.latitude));
    params.set('lng', String(coords.longitude));
  }
  const res = await fetch(`/api/piles?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as PilesListResponse;
}

export async function fetchLazyPileStatuses(
  suids: string[],
  options: { force?: boolean; trigger?: 'lazy' | 'heartbeat' | 'manual' } = {}
): Promise<Record<string, PileLiveStatus>> {
  if (suids.length === 0) return {};
  const res = await fetch('/api/piles/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      suids,
      force: Boolean(options.force),
      trigger: options.trigger || 'lazy',
    }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as { statuses?: Record<string, PileLiveStatus> };
  return data.statuses || {};
}
