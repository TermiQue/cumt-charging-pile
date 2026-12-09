import {
  AuthSessionResponse,
  AuthUser,
  CampusCode,
  PileLiveStatus,
  PilesListResponse,
} from './types';

export interface UserCoordinates {
  latitude: number;
  longitude: number;
}

const AUTH_TOKEN_STORAGE_KEY = 'lameichezhu_auth_token';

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
    // ignore storage quota / private mode restrictions
  }
}

async function parseJsonOrThrow<T>(res: Response, fallbackMsg: string): Promise<T> {
  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore non-JSON body
  }
  if (!res.ok) {
    const msg = typeof payload.error === 'string' && payload.error ? payload.error : fallbackMsg;
    const cooldown =
      typeof payload.cooldownSeconds === 'number' ? payload.cooldownSeconds : undefined;
    throw new ApiRequestError(msg, res.status, cooldown);
  }
  return payload as T;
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
  return parseJsonOrThrow<PilesListResponse>(res, `HTTP ${res.status}`);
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
  const data = await parseJsonOrThrow<{ statuses?: Record<string, PileLiveStatus> }>(
    res,
    `HTTP ${res.status}`
  );
  return data.statuses || {};
}

export async function sendRegisterCode(
  email: string
): Promise<{ ok: boolean; cooldownSeconds: number; expireMinutes: number }> {
  const res = await fetch('/api/auth/send-code', {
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
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, password }),
  });
  return parseJsonOrThrow<AuthSessionResponse>(res, '注册失败');
}

export async function loginAccount(
  email: string,
  password: string
): Promise<AuthSessionResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return parseJsonOrThrow<AuthSessionResponse>(res, '登录失败');
}

export async function fetchCurrentSession(
  token: string
): Promise<{ user: AuthUser; pinnedSuids: string[] }> {
  const res = await fetch('/api/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonOrThrow(res, '登录状态校验失败');
}

export async function pinChargingPile(token: string, suid: string): Promise<string[]> {
  const res = await fetch('/api/pins', {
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
  const res = await fetch(`/api/pins/${encodeURIComponent(suid)}`, {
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
  const res = await fetch(`/api/pins/${encodeURIComponent(suid)}/move`, {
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
