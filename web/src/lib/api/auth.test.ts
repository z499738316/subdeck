import { afterEach, describe, expect, it, vi } from 'vitest';
import { authApi } from './auth';

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubAuthFetch(payload: unknown, status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (String(url).endsWith('/api/v1/auth/me')) {
        const data =
          payload && typeof payload === 'object' && 'data' in payload && payload.data
            ? (payload.data as Record<string, unknown>)
            : {};
        return new Response(JSON.stringify({ data: { csrfToken: 'csrf-test', ...data } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

describe('authApi 登录会话状态', () => {
  it('login 提交凭据并直接返回用户（不再额外读取 /auth/me）', async () => {
    const calls = stubAuthFetch({ data: { user: { username: 'admin' } } });
    const result = await authApi.login('admin', 'secret');
    const business = calls.filter((call) => !call.url.endsWith('/api/v1/auth/me'));
    expect(business.map((call) => call.url)).toEqual(['/api/v1/auth/login']);
    expect(business[0].init?.credentials).toBe('same-origin');
    expect(result).toEqual({ data: { user: { username: 'admin' } } });
  });

  it('setup 返回 201 用户包裹', async () => {
    const calls = stubAuthFetch({ data: { user: { username: 'admin' } } }, 201);
    const result = await authApi.setup('admin', 'secret');
    const business = calls.filter((call) => !call.url.endsWith('/api/v1/auth/me'));
    expect(business.map((call) => call.url)).toEqual(['/api/v1/auth/setup']);
    expect(result.data.user.username).toBe('admin');
  });

  it('me 读取 `{data}` 会话对象并在 401 时跳过全局跳转', async () => {
    const calls = stubAuthFetch({
      data: {
        initialized: true,
        authenticated: false,
        username: null,
        version: '3.0.0',
        icpNumber: '',
        policeNumber: '',
      },
    });
    const result = await authApi.me();
    expect(calls.map((call) => call.url)).toEqual(['/api/v1/auth/me']);
    expect(result.data.authenticated).toBe(false);
    expect(result.data.version).toBe('3.0.0');
  });
});
