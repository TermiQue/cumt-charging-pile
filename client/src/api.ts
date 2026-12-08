import { CampusCode, PileLiveStatus, PilesListResponse } from './types';

export interface UserCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * 向浏览器单次请求设备定位：
 * 1. 不在用户点击“允许”权限弹窗前用短定时器误杀；
 * 2. 室内高精度 GPS 超时或不可用时，自动降级至 Wi-Fi/基站低功耗定位（enableHighAccuracy: false）；
 * 3. 若用户阅读授权弹窗超过 fastRenderBudgetMs，先返回 null 让首屏列表先行渲染，待用户点击“允许”后通过 onLateUpdate 无感切换为距离排序。
 */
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
    });

    navigator.geolocation.getCurrentPosition(
      (pos) => resolve(toCoords(pos)),
      (err) => {
        // code === 1 (PERMISSION_DENIED)：用户拒绝定位授权，直接降级不重试
        if (err.code === 1) {
          resolve(null);
          return;
        }
        // 室内无卫星信号或桌面端无 GPS 芯片时，降级至网络/基站定位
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
