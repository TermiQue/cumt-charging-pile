import { DefaultCampusMode, SortMode, StartPageMode } from '../types';
import { getTelemetryRequestHeaders } from '../utils/telemetry';

export const AUTH_TOKEN_STORAGE_KEY = 'lameichezhu_auth_token';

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

export function normalizeStartPage(raw: unknown): StartPageMode {
  return raw === 'map' ? 'map' : 'home';
}

export function normalizeSortMode(raw: unknown): SortMode {
  return raw === 'alphabetical' || raw === 'frequency' ? raw : 'distance';
}

export function normalizeCampusMode(raw: unknown): DefaultCampusMode {
  return raw === 'nh' || raw === 'wc' ? raw : 'distance';
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  token?: string | null;
  body?: unknown;
  keepalive?: boolean;
  signal?: AbortSignal;
  fallbackError?: string;
}

export function rawApiFetch(input: string, init: RequestInit = {}): Promise<Response> {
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

export async function apiRequestJson<T>(
  input: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await rawApiFetch(input, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    keepalive: options.keepalive,
    signal: options.signal,
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore non-json responses
  }

  if (!res.ok) {
    const msg =
      typeof payload.error === 'string' && payload.error
        ? payload.error
        : options.fallbackError || `HTTP ${res.status}`;
    const cooldown =
      typeof payload.cooldownSeconds === 'number' ? payload.cooldownSeconds : undefined;
    throw new ApiRequestError(msg, res.status, cooldown);
  }
  return payload as T;
}
