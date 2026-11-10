import { afterEach, describe, expect, it, vi } from 'vitest';
import { authApi } from './auth';

const me = {
  authenticated: true,
  initialized: true,
  version: '1.34.1',
  icpNumber: '',
  policeNumber: '',
  username: 'admin',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubAuthFetch() {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const body = calls.length === 1 ? { ok: true } : me;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

describe('authApi 登录会话状态', () => {
  it('login 提交凭据后重新读取 /auth/me', async () => {
    const calls = stubAuthFetch();
    const result = await authApi.login('admin', 'secret');
    expect(calls.map((call) => call.url)).toEqual(['/deck/api/auth/login', '/deck/api/auth/me']);
    expect(result).toEqual(me);
  });

  it('setup 同样在初始化后读取 /auth/me', async () => {
    const calls = stubAuthFetch();
    const result = await authApi.setup('admin', 'secret');
    expect(calls.map((call) => call.url)).toEqual(['/deck/api/auth/setup', '/deck/api/auth/me']);
    expect(result.authenticated).toBe(true);
  });
});
