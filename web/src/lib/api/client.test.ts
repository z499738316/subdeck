import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../errors';
import {
  apiBase,
  apiPath,
  request,
  requestFile,
  safeFilename,
  setUnauthorizedHandler,
} from './client';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected ApiError');
}

function stubFetch(response: Response | (() => Response)) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (String(url).endsWith('/api/v1/auth/me')) {
        return jsonResponse({ data: { csrfToken: 'csrf-test' } });
      }
      return typeof response === 'function' ? response() : response;
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
});

describe('apiBase / apiPath', () => {
  it('基址为 BASE_URL + /api/v1（Vitest 下 /api/v1）', () => {
    expect(apiBase()).toBe('/api/v1');
  });

  it('路径参数自动编码，拒绝非法段', () => {
    expect(apiPath('subscriptionsGet', { id: 'sub_a b' })).toBe('/api/v1/subscriptions/sub_a%20b');
    expect(() => apiPath('subscriptionsGet', { id: '../etc' })).toThrow(ApiError);
    expect(() => apiPath('subscriptionsGet', { id: 'a/b' })).toThrow(ApiError);
  });
});

describe('request', () => {
  it('严格序列化查询：数组重复键、布尔 true/false、空串保留、undefined 省略', async () => {
    const calls = stubFetch(jsonResponse({ data: [], pagination: {} }));
    await request('bookSourceCheckEstimate', {
      query: {
        mode: 'selected',
        resourceIds: [1, 2],
        empty: '',
        flag: false,
        skip: undefined,
        nil: null,
      },
    });
    const url = new URL(calls[0].url, 'http://localhost');
    expect(url.pathname).toBe('/api/v1/book-source-checks/estimate');
    expect(url.searchParams.getAll('resourceIds')).toEqual(['1', '2']);
    expect(url.searchParams.get('flag')).toBe('false');
    expect(url.searchParams.get('empty')).toBe('');
    expect(url.searchParams.has('skip')).toBe(false);
    expect(url.searchParams.has('nil')).toBe(false);
  });

  it('写请求自动获取并附加 CSRF 头；GET 保存 ETag 后写请求带 If-Match', async () => {
    let etag = '"rev-7"';
    const calls = stubFetch(() => jsonResponse({ data: { id: 1 } }, 200, etag ? { etag } : {}));
    await request('aggregateGet', { params: { id: 1 } });
    etag = '';
    await request('aggregateUpdate', {
      method: 'PUT',
      params: { id: 1 },
      body: { name: 'x' },
      ifMatch: { op: 'aggregateGet', params: { id: 1 } },
    });
    const business = calls.filter((call) => !call.url.endsWith('/api/v1/auth/me'));
    const init = business[1].init as RequestInit;
    expect(init.credentials).toBe('same-origin');
    expect(new Headers(init.headers).get('if-match')).toBe('"rev-7"');
    expect(new Headers(init.headers).get('x-csrf-token')).toBe('csrf-test');
  });
});

describe('request 错误与认证', () => {
  it('错误体映射为 ApiError；Retry-After 只读响应头', async () => {
    stubFetch(
      jsonResponse(
        {
          error: {
            code: 'validation_failed',
            message: '请求参数校验未通过',
            fieldErrors: [{ path: 'body.name', message: '必填' }],
            requestId: 'req-1',
            details: { index: 0 },
            retryAfterSeconds: 99,
          },
        },
        422,
        { 'retry-after': '7' },
      ),
    );
    const error = await failure(request('subscriptionCheckOverview'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.code).toBe('validation_failed');
    expect(error.message).toBe('请求参数校验未通过');
    expect(error.fieldErrors).toEqual([{ path: 'body.name', message: '必填' }]);
    expect(error.requestId).toBe('req-1');
    expect(error.details).toEqual({ index: 0 });
    expect(error.retryAfterSeconds).toBe(0);
  });

  it('只接受 envelope.requestId，不再读取 request_id 别名', async () => {
    stubFetch(
      jsonResponse(
        {
          error: {
            code: 'server_error',
            message: '服务暂时不可用',
            request_id: 'legacy-req',
          },
        },
        500,
      ),
    );
    const error = await failure(request('settingsGet'));
    expect(error.requestId).toBe('');
  });

  it('429 读取 Retry-After 头', async () => {
    stubFetch(
      jsonResponse({ error: { code: 'rate_limited', message: '稍后再试' } }, 429, {
        'retry-after': '30',
      }),
    );
    const error = await failure(request('aiChat', { method: 'POST', body: { messages: [] } }));
    expect(error.status).toBe(429);
    expect(error.retryAfterSeconds).toBe(30);
  });
});

describe('request 认证与网络', () => {
  it('401 触发全局处理器；auth 三端点 skipAuthHandler 不触发', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'unauthorized', message: '未登录' } }, 401)),
    );
    await expect(request('resourcesList')).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    await expect(request('authMe', { skipAuthHandler: true })).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('204 返回 undefined；网络错误映射为可重试 ApiError', async () => {
    stubFetch(new Response(null, { status: 204 }));
    await expect(request('authLogout', { method: 'POST' })).resolves.toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('boom'))),
    );
    const error = await failure(request('settingsGet'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.retryable).toBe(true);
  });
});

describe('requestFile', () => {
  it('解析 filename* 并洗掉路径/控制字符', async () => {
    expect(safeFilename('../../etc/passwd', 'download.bin')).toBe('passwd');
    expect(safeFilename('a\u0000b.sh', 'download.bin')).toBe('ab.sh');
    stubFetch(
      new Response(new Blob(['x']), {
        status: 200,
        headers: { 'content-disposition': "attachment; filename*=UTF-8''%E8%A7%84%E5%88%99.csv" },
      }),
    );
    const result = await requestFile('checkRunExport', {
      params: { id: 'run_1' },
      query: { format: 'csv' },
    });
    expect(result.filename).toBe('规则.csv');
  });

  it('错误响应映射与 JSON 请求同口径', async () => {
    stubFetch(jsonResponse({ error: { code: 'not_found', message: '不存在' } }, 404));
    const error = await failure(requestFile('aggregateProfileDownload', { params: { id: 1 } }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(404);
    expect(error.message).toBe('不存在');
  });
});
