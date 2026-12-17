import { AuthSessionResponse, AuthUser } from '../types';
import { RemotePersonalizationSnapshot } from './activityApi';
import { apiRequestJson } from './http';

export function sendRegisterCode(
  email: string
): Promise<{ ok: boolean; cooldownSeconds: number; expireMinutes: number }> {
  return apiRequestJson('/api/auth/send-code', {
    method: 'POST',
    body: { email },
    fallbackError: '验证码发送失败',
  });
}

export function registerAccount(
  email: string,
  code: string,
  password: string
): Promise<AuthSessionResponse> {
  return apiRequestJson<AuthSessionResponse>('/api/auth/register', {
    method: 'POST',
    body: { email, code, password },
    fallbackError: '注册失败',
  });
}

export function sendPasswordResetCode(
  email: string
): Promise<{ ok: boolean; cooldownSeconds: number; expireMinutes: number }> {
  return apiRequestJson('/api/auth/send-reset-code', {
    method: 'POST',
    body: { email },
    fallbackError: '验证码发送失败',
  });
}

export function resetAccountPassword(
  email: string,
  code: string,
  newPassword: string
): Promise<AuthSessionResponse> {
  return apiRequestJson<AuthSessionResponse>('/api/auth/reset-password', {
    method: 'POST',
    body: { email, code, newPassword },
    fallbackError: '重置密码失败',
  });
}

export function loginAccount(email: string, password: string): Promise<AuthSessionResponse> {
  return apiRequestJson<AuthSessionResponse>('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    fallbackError: '登录失败',
  });
}

export function fetchCurrentSession(
  token: string,
  signal?: AbortSignal
): Promise<RemotePersonalizationSnapshot & { user: AuthUser }> {
  return apiRequestJson('/api/auth/me', {
    token,
    signal,
    fallbackError: '登录状态校验失败',
  });
}

export async function changeAccountPassword(
  token: string,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  await apiRequestJson('/api/auth/password', {
    method: 'PATCH',
    token,
    body: { currentPassword, newPassword },
    fallbackError: '修改密码失败',
  });
}
