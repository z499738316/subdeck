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
  vi.useRealTimers();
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

  it('写请求自动获取并附加 CSRF 头；显式 If-Match 原样透传', async () => {
    let etag = '"rev-7"';
    const calls = stubFetch(() => jsonResponse({ data: { id: 1 } }, 200, etag ? { etag } : {}));
    await request('aggregateGet', { params: { id: 1 } });
    etag = '';
    await request('aggregateUpdate', {
      method: 'PUT',
      params: { id: 1 },
      body: { name: 'x' },
      ifMatch: '"rev-7"',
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
    const error = await failure(request('resourcesList'));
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

  it('解析导出元数据并读取 blob', async () => {
    stubFetch(
      new Response('a,b\r\n1,2\r\n', {
        status: 200,
        headers: {
          'content-type': 'text/csv',
          'content-disposition': 'attachment; filename="subdeck-audit-20261216.csv"',
          'x-export-rows': '10000',
          'x-export-truncated': 'true',
        },
      }),
    );
    const result = await requestFile('logsAuditExport', {}, 'subdeck-audit.csv');
    expect(result.filename).toBe('subdeck-audit-20261216.csv');
    expect(result.meta).toEqual({ rows: 10000, truncated: true });
    expect(await result.blob.text()).toContain('1,2');
  });
});

function abortError(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

class DelayedMethodResponse extends Response {
  private readonly pending: Promise<never>;

  constructor(init: ResponseInit, pending: Promise<never>) {
    super(null, init);
    this.pending = pending;
  }

  override text(): Promise<string> {
    return this.pending;
  }

  override json(): Promise<never> {
    return this.pending;
  }

  override blob(): Promise<never> {
    return this.pending;
  }
}

function controllableStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let cancelled = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    stream,
    push(text: string) {
      controller?.enqueue(encoder.encode(text));
    },
    close() {
      controller?.close();
    },
    isCancelled: () => cancelled,
  };
}

function stubResponseFetch(response: Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/api/v1/auth/me')) {
        return jsonResponse({ data: { csrfToken: 'csrf-test' } });
      }
      return response;
    }),
  );
  return calls;
}

async function expectSlowBodyNoUnhandledRejection(): Promise<void> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const source = controllableStream();
    stubResponseFetch(
      new Response(source.stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const pending = failure(request('settingsGet', { timeoutMs: 100 }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    await vi.advanceTimersByTimeAsync(0);
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}

describe('超时与取消：流式响应体超时', () => {
  it('响应头返回后 body 保持读取直到超时：中止流并映射 408 timeout', async () => {
    vi.useFakeTimers();
    const source = controllableStream();
    const calls = stubResponseFetch(
      new Response(source.stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const pending = failure(request('settingsGet'));
    await vi.advanceTimersByTimeAsync(0);
    expect(source.isCancelled()).toBe(false);
    expect(calls[0].init?.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(source.isCancelled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await pending;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(408);
    expect(error.code).toBe('timeout');
    expect(error.message).toBe('请求超时，请稍后重试');
    expect(source.isCancelled()).toBe(true);
    expect(calls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('超时与取消：body 阶段外部取消', () => {
  it('body 阶段外部取消中止读取并映射 aborted，而非 network_error', async () => {
    vi.useFakeTimers();
    const source = controllableStream();
    const calls = stubResponseFetch(
      new Response(source.stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const abort = new AbortController();
    const addSpy = vi.spyOn(abort.signal, 'addEventListener');
    const removeSpy = vi.spyOn(abort.signal, 'removeEventListener');
    const pending = failure(request('settingsGet', { signal: abort.signal }));
    await vi.advanceTimersByTimeAsync(0);
    expect(source.isCancelled()).toBe(false);

    abort.abort();
    await vi.advanceTimersByTimeAsync(0);
    const error = await pending;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.code).toBe('aborted');
    expect(error.message).toBe('请求已取消');
    expect(source.isCancelled()).toBe(true);
    expect(calls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy.mock.calls[0][1]).toBe(addSpy.mock.calls[0][1]);
  });
});

describe('超时与取消：响应头前与预取消', () => {
  it('响应头前外部取消中止 fetch 并映射 aborted', async () => {
    vi.useFakeTimers();
    let fetchSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        fetchSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
        });
      }),
    );
    const abort = new AbortController();
    const pending = failure(request('settingsGet', { signal: abort.signal }));
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    const error = await pending;
    expect(error.status).toBe(0);
    expect(error.code).toBe('aborted');
    expect(error.message).toBe('请求已取消');
    expect(fetchSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('预取消 signal 立即返回 aborted，不发起业务请求也不留 timer', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const abort = new AbortController();
    abort.abort();
    const error = await failure(
      request('aggregateUpdate', {
        method: 'PUT',
        params: { id: 1 },
        body: { name: 'x' },
        signal: abort.signal,
      }),
    );
    expect(error.status).toBe(0);
    expect(error.code).toBe('aborted');
    expect(error.message).toBe('请求已取消');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('超时与取消：慢响应方法', () => {
  it('慢 json/text/blob 方法响应在 body 阶段分别受超时与外部取消约束', async () => {
    vi.useFakeTimers();
    const never = () => new Promise<never>(() => {});
    const jsonCalls = stubResponseFetch(
      new DelayedMethodResponse(
        { status: 200, headers: { 'content-type': 'application/json' } },
        never(),
      ),
    );
    const jsonPending = failure(request('settingsGet', { timeoutMs: 500 }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(500);
    const jsonError = await jsonPending;
    expect(jsonError.status).toBe(408);
    expect(jsonError.code).toBe('timeout');
    expect(jsonCalls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const textCalls = stubResponseFetch(
      new DelayedMethodResponse(
        { status: 200, headers: { 'content-type': 'text/plain' } },
        never(),
      ),
    );
    const abort = new AbortController();
    const textPending = failure(request('settingsGet', { signal: abort.signal }));
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    const textError = await textPending;
    expect(textError.status).toBe(0);
    expect(textError.code).toBe('aborted');
    expect(textCalls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const blobCalls = stubResponseFetch(
      new DelayedMethodResponse(
        {
          status: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="slow.bin"',
          },
        },
        never(),
      ),
    );
    const blobPending = failure(
      requestFile('logsAuditExport', { timeoutMs: 800 }, 'subdeck-audit.csv'),
    );
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(800);
    const blobError = await blobPending;
    expect(blobError.status).toBe(408);
    expect(blobError.code).toBe('timeout');
    expect(blobCalls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('超时与取消：错误体与 401', () => {
  it('错误 envelope body 慢时超时映射 timeout；401 body 取消不触发全局处理器', async () => {
    vi.useFakeTimers();
    const errorSource = controllableStream();
    stubResponseFetch(
      new Response(errorSource.stream, {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const errorPending = failure(request('settingsGet', { timeoutMs: 300 }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(300);
    const timeoutError = await errorPending;
    expect(timeoutError.status).toBe(408);
    expect(timeoutError.code).toBe('timeout');
    expect(errorSource.isCancelled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const authSource = controllableStream();
    stubResponseFetch(
      new Response(authSource.stream, {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const abort = new AbortController();
    const authPending = failure(request('settingsGet', { signal: abort.signal }));
    await vi.advanceTimersByTimeAsync(0);
    abort.abort();
    const abortErrorValue = await authPending;
    expect(abortErrorValue.code).toBe('aborted');
    expect(unauthorized).not.toHaveBeenCalled();
    expect(authSource.isCancelled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('超时与取消：文件与流式读取', () => {
  it('requestFile 默认 120s 超时覆盖慢 blob 读取并取消流', async () => {
    vi.useFakeTimers();
    const source = controllableStream();
    const calls = stubResponseFetch(
      new Response(source.stream, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="slow.bin"',
        },
      }),
    );
    const pending = failure(requestFile('logsAuditExport', {}, 'subdeck-audit.csv'));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls[0].init?.signal?.aborted).toBe(false);
    expect(source.isCancelled()).toBe(false);
    await vi.advanceTimersByTimeAsync(90_000);
    const error = await pending;
    expect(error.status).toBe(408);
    expect(error.code).toBe('timeout');
    expect(source.isCancelled()).toBe(true);
    expect(calls[0].init?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('分块流式 body 在关闭前不提前返回，完整读取后正常解析并清理', async () => {
    vi.useFakeTimers();
    const source = controllableStream();
    stubResponseFetch(
      new Response(source.stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    let settled = false;
    const pending = request<{ data: { ok: boolean } }>('settingsGet').finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    source.push('{"data":');
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    source.push('{"ok":true}}');
    source.close();
    const result = await pending;
    expect(result.data).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('超时与取消：重复调用与清理', () => {
  it('正常 JSON/text/204/解析失败/网络错误与重复调用不累积 timer 或监听', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const addSpy = vi.spyOn(abort.signal, 'addEventListener');
    const removeSpy = vi.spyOn(abort.signal, 'removeEventListener');

    stubResponseFetch(jsonResponse({ data: { id: 1 } }));
    await expect(
      request('aggregateGet', { params: { id: 1 }, signal: abort.signal }),
    ).resolves.toEqual({ data: { id: 1 } });
    expect(vi.getTimerCount()).toBe(0);

    stubResponseFetch(
      new Response('pong', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      }),
    );
    await expect(request('settingsGet', { signal: abort.signal })).resolves.toBe('pong');
    expect(addSpy).toHaveBeenCalledTimes(2);
    expect(removeSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    stubResponseFetch(new Response(null, { status: 204 }));
    await expect(request('authLogout', { method: 'POST' })).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    stubResponseFetch(
      new Response('{bad-json', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(request('settingsGet')).resolves.toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('boom'))),
    );
    const networkError = await failure(request('settingsGet'));
    expect(networkError.status).toBe(0);
    expect(networkError.code).toBe('network_error');
    expect(vi.getTimerCount()).toBe(0);

    await expectSlowBodyNoUnhandledRejection();
  });
});

describe('CSRF 预取超时与取消', () => {
  it('CSRF 预取挂起时受同一请求预算约束并返回 timeout', async () => {
    vi.resetModules();
    const fresh = await import('./client');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const started = Date.now();
    const error = await fresh
      .request('aggregateUpdate', {
        method: 'PUT',
        params: { id: 1 },
        body: { name: 'x' },
        timeoutMs: 60,
      })
      .then(
        () => null,
        (err: { code?: string }) => err,
      );
    expect(error?.code).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('CSRF 预取期间外部取消立即返回 aborted', async () => {
    vi.resetModules();
    const fresh = await import('./client');
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const controller = new AbortController();
    const pending = fresh.request('aggregateUpdate', {
      method: 'PUT',
      params: { id: 1 },
      body: { name: 'x' },
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    const started = Date.now();
    const error = await pending.then(
      () => null,
      (err: { code?: string }) => err,
    );
    expect(error?.code).toBe('aborted');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
