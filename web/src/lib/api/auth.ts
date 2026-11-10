import type { AuthMe } from '../api-types';
import { request } from './client';

/** 登录/初始化接口只返回 { ok }，随后必须重新读取 /api/auth/me 才能拿到会话状态。 */
async function authenticate(path: string, username: string, password: string): Promise<AuthMe> {
  await request<{ ok: boolean }>(path, {
    method: 'POST',
    body: { username, password },
    skipAuthHandler: true,
  });
  return request<AuthMe>('/api/auth/me', { skipAuthHandler: true });
}

export const authApi = {
  me: (signal?: AbortSignal) => request<AuthMe>('/api/auth/me', { signal, skipAuthHandler: true }),
  setup: (username: string, password: string) =>
    authenticate('/api/auth/setup', username, password),
  login: (username: string, password: string) =>
    authenticate('/api/auth/login', username, password),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
};
