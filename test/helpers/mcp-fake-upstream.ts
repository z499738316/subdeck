/* 测试用 MCP HTTP 上游 fake fetch：解析 JSON-RPC 请求并按 handler 返回 JSON 响应或抛出。 */
export interface FakeUpstreamRequest {
  url: string;
  id?: unknown;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
  signal?: AbortSignal;
  rawBody: string;
}

interface FakeBody {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(): Promise<unknown>;
  };
  cancel(): Promise<unknown>;
}

export function fakeJsonBody(value: unknown): FakeBody {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let sent = false;
  return {
    getReader() {
      return {
        async read() {
          if (sent) return { done: true };
          sent = true;
          return { done: false, value: bytes };
        },
        async cancel() {},
      };
    },
    async cancel() {},
  };
}

export function fakeTextBody(value: string): FakeBody {
  const bytes = new TextEncoder().encode(value);
  let sent = false;
  return {
    getReader() {
      return {
        async read() {
          if (sent) return { done: true };
          sent = true;
          return { done: false, value: bytes };
        },
        async cancel() {},
      };
    },
    async cancel() {},
  };
}

export function fakeJsonResponse(value: unknown) {
  return {
    status: 200,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
    },
    body: fakeJsonBody(value),
  };
}

export function fakeEmptyResponse() {
  return {
    status: 202,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/plain' : null),
    },
    body: fakeTextBody(''),
  };
}

export function fakeErrorResponse(status: number) {
  return {
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/plain' : null),
    },
    body: fakeTextBody('error'),
  };
}

export function abortableHang(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    signal.addEventListener(
      'abort',
      () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      { once: true },
    );
  });
}

export function delayed(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      },
      { once: true },
    );
  });
}

export function createFakeMcpFetch(
  handler: (
    request: FakeUpstreamRequest,
  ) => Promise<{ status: number; bodyText?: string } | unknown> | unknown,
) {
  return async (url: unknown, init: unknown) => {
    const options = (init || {}) as { method?: string; body?: string; signal?: AbortSignal };
    const rawBody = String(options.body || '');
    let parsed: { id?: unknown; method?: string; params?: FakeUpstreamRequest['params'] };
    try {
      parsed = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsed = {};
    }
    const request: FakeUpstreamRequest = {
      url: String(url),
      id: parsed.id,
      method: String(parsed.method || ''),
      params: parsed.params,
      signal: options.signal,
      rawBody,
    };
    const result = await handler(request);
    if (result && typeof result === 'object' && 'status' in (result as object)) {
      const response = result as { status: number; bodyText?: string };
      return {
        status: response.status,
        headers: { get: () => 'text/plain' },
        body: fakeTextBody(response.bodyText || ''),
      };
    }
    return fakeJsonResponse(result);
  };
}

export function rpcOk(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

export function mcpRow(
  transport: 'http' | 'sse' | 'ws' | 'stdio',
  url: string,
  timeout = 5,
): { transport: string; config: Record<string, unknown> } {
  return {
    transport,
    config: {
      command: '',
      args: [],
      url,
      env: [],
      headers: [],
      allowPrivate: true,
      cwd: '',
      timeout,
    },
  };
}
