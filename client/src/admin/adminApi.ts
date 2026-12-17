import { CampusCode } from '../types';
import {
  AdminDatabaseSchemaResponse,
  AdminDatabaseTableRowsResponse,
  AdminInspectionResult,
  AdminLoginResponse,
  AdminLogsResponse,
  AdminMlSummaryResponse,
  AdminOverviewData,
  AdminPileItem,
  AdminProfile,
  AdminSystemSnapshot,
  AdminUsersListResponse,
  LogLevelName,
} from './adminTypes';
import { triggerFileDownload } from './components/adminUtils';

const ADMIN_TOKEN_STORAGE_KEY = 'lameichezhu_admin_session_v1';

export class AdminApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let unauthorizedListener: (() => void) | null = null;

export function setOnAdminUnauthorized(fn: (() => void) | null): void {
  unauthorizedListener = fn;
}

export function getStoredAdminToken(): string | null {
  try {
    return window.localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredAdminToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

async function adminRequest<T>(
  endpoint: string,
  init: RequestInit = {},
  skipAuthRedirect = false
): Promise<T> {
  const token = getStoredAdminToken();
  const headers: Record<string, string> = {
    ...((init.headers as Record<string, string> | undefined) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`/api/admin${endpoint}`, {
    ...init,
    headers,
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore
  }

  if (!res.ok) {
    if (res.status === 401 && !skipAuthRedirect && unauthorizedListener) {
      unauthorizedListener();
    }
    const msg =
      typeof payload.error === 'string' && payload.error
        ? payload.error
        : `请求失败 (HTTP ${res.status})`;
    throw new AdminApiError(msg, res.status);
  }

  return payload as T;
}

export async function adminLoginApi(
  username: string,
  password: string
): Promise<AdminLoginResponse> {
  return adminRequest<AdminLoginResponse>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
    true
  );
}

export async function fetchAdminMeApi(): Promise<{ admin: AdminProfile }> {
  return adminRequest<{ admin: AdminProfile }>('/auth/me', {}, true);
}

export async function updateAdminCredentialsApi(input: {
  currentPassword: string;
  newUsername?: string;
  newPassword?: string;
}): Promise<AdminLoginResponse> {
  return adminRequest<AdminLoginResponse>('/auth/credentials', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function fetchAdminOverviewApi(
  signal?: AbortSignal
): Promise<AdminOverviewData> {
  return adminRequest<AdminOverviewData>('/overview', { signal });
}

export async function fetchAdminPilesApi(signal?: AbortSignal): Promise<{
  total: number;
  items: AdminPileItem[];
}> {
  return adminRequest<{ total: number; items: AdminPileItem[] }>('/piles', { signal });
}

export async function runAdminPileInspectionApi(
  campus: 'all' | CampusCode,
  force = true
): Promise<AdminInspectionResult> {
  return adminRequest<AdminInspectionResult>('/piles/inspect', {
    method: 'POST',
    body: JSON.stringify({ campus, force }),
  });
}

export async function updateAdminPileApi(
  suid: string,
  patch: {
    displayName?: string;
    regionName?: string;
    campusCode?: CampusCode;
    longitude?: number;
    latitude?: number;
    mapX?: number;
    mapY?: number;
    isActive?: boolean;
    brokenPorts?: number[];
  }
): Promise<{
  ok: boolean;
  pile: Omit<AdminPileItem, 'pinCount' | 'hitCount' | 'liveStatus'> & {
    liveStatus?: AdminPileItem['liveStatus'];
  };
}> {
  return adminRequest(`/piles/${encodeURIComponent(suid)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function fetchAdminUsersApi(
  params: {
    q?: string;
    status?: 'all' | '1' | '0';
    page?: number;
    pageSize?: number;
  },
  signal?: AbortSignal
): Promise<AdminUsersListResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.status) qs.set('status', params.status);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return adminRequest<AdminUsersListResponse>(`/users${suffix}`, { signal });
}

export async function updateAdminUserStatusApi(
  userId: number,
  status: 0 | 1
): Promise<{ ok: boolean; id: number; status: 0 | 1 }> {
  return adminRequest(`/users/${userId}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function fetchAdminSystemApi(
  signal?: AbortSignal
): Promise<AdminSystemSnapshot> {
  return adminRequest<AdminSystemSnapshot>('/system', { signal });
}

export async function fetchAdminLogsApi(
  params: {
    stream?: 'app' | 'error';
    level?: LogLevelName;
    scope?: string;
    reqId?: string;
    userId?: string;
    q?: string;
    date?: string;
    limit?: number;
  },
  signal?: AbortSignal
): Promise<AdminLogsResponse> {
  const qs = new URLSearchParams();
  if (params.stream) qs.set('stream', params.stream);
  if (params.level) qs.set('level', params.level);
  if (params.scope) qs.set('scope', params.scope);
  if (params.reqId) qs.set('reqId', params.reqId);
  if (params.userId) qs.set('userId', params.userId);
  if (params.q) qs.set('q', params.q);
  if (params.date) qs.set('date', params.date);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return adminRequest<AdminLogsResponse>(`/logs${suffix}`, { signal });
}

export async function updateAdminLogLevelApi(
  level: LogLevelName
): Promise<{ ok: boolean; prevLevel: LogLevelName; currentLevel: LogLevelName }> {
  return adminRequest('/logs/level', {
    method: 'PATCH',
    body: JSON.stringify({ level }),
  });
}

export async function fetchAdminMlSummaryApi(
  signal?: AbortSignal
): Promise<AdminMlSummaryResponse> {
  return adminRequest<AdminMlSummaryResponse>('/ml/summary', { signal });
}

export async function flushAdminMlQueuesApi(): Promise<{ ok: boolean }> {
  return adminRequest('/ml/flush', { method: 'POST' });
}

export async function downloadAdminMlDatasetApi(params: {
  table: 'sessions' | 'requests' | 'events' | 'supply';
  format: 'csv' | 'ndjson';
  days: 'all' | '30' | '7';
}): Promise<void> {
  const token = getStoredAdminToken();
  const qs = new URLSearchParams({
    table: params.table,
    format: params.format,
    days: params.days,
  });

  const res = await fetch(`/api/admin/ml/export?${qs.toString()}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!res.ok) {
    if (res.status === 401 && unauthorizedListener) {
      unauthorizedListener();
    }
    let detail = `导出数据失败 (HTTP ${res.status})`;
    try {
      const payload = (await res.json()) as { error?: unknown };
      if (typeof payload.error === 'string' && payload.error) {
        detail = payload.error;
      }
    } catch {
      // ignore non-json error body
    }
    throw new AdminApiError(detail, res.status);
  }

  const disp = res.headers.get('Content-Disposition') || '';
  const match = disp.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : `ml_${params.table}.${params.format}`;

  const blob = await res.blob();
  triggerFileDownload(blob, filename);
}

export async function fetchAdminHelpDocApi(signal?: AbortSignal): Promise<{
  markdown: string;
  updatedAt: number;
  sizeBytes: number;
}> {
  return adminRequest('/help', { signal });
}

export async function saveAdminHelpDocApi(markdown: string): Promise<{
  ok: boolean;
  updatedAt: number;
  sizeBytes: number;
}> {
  return adminRequest('/help', {
    method: 'PUT',
    body: JSON.stringify({ markdown }),
  });
}

export async function fetchAdminDatabaseSchemaApi(
  signal?: AbortSignal
): Promise<AdminDatabaseSchemaResponse> {
  return adminRequest<AdminDatabaseSchemaResponse>('/database/schema', { signal });
}

export async function fetchAdminDatabaseTableRowsApi(
  tableName: string,
  params: {
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortOrder?: 'ASC' | 'DESC';
    q?: string;
  } = {},
  signal?: AbortSignal
): Promise<AdminDatabaseTableRowsResponse> {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);
  if (params.q) qs.set('q', params.q);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return adminRequest<AdminDatabaseTableRowsResponse>(
    `/database/tables/${encodeURIComponent(tableName)}/rows${suffix}`,
    { signal }
  );
}
