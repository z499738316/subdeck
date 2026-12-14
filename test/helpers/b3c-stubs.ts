/* B3c 测试 stub：Sub-Store、fetch、DNS、时钟、通知计数。 */

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FetchHandler = (
  url: string,
  init: RequestInit,
  calls: FetchCall[],
) => Response | Promise<Response>;

interface LookupAddress {
  address: string;
  family: number;
}

export function createSubstoreStub(subscriptions: unknown[] = []) {
  return {
    configured: true,
    subscriptions,
    listSubscriptions: async () => subscriptions,
    async setSubscriptions(next: unknown[]) {
      this.subscriptions = next;
    },
  };
}

export function responseJson(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function responseText(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(String(body), {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
  });
}

export function redirectResponse(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

/** 可编程 fetch：handler(url, init) 返回值/Response/抛错；记录所有调用。 */
export function createFetchStub(handler: FetchHandler = () => responseJson({ data: [] })): {
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const impl = async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls);
  };
  return { fetchImpl: impl, calls };
}

export function throwingFetch(message = 'blocked network') {
  const calls: string[] = [];
  return {
    calls,
    fetchImpl: async (url: string | URL | Request) => {
      calls.push(String(url));
      throw Object.assign(new Error(message), { code: 'ENETUNREACH' });
    },
  };
}

/** 永不返回、收到 abort 才拒绝的 fetch（取消/超时用）。 */
export function hangingFetch(): {
  calls: Array<FetchCall & string>;
  fetchImpl: (url: string | URL | Request, init?: RequestInit) => Promise<Response>;
} {
  // 冻结测试 seam：check-runs/ai-admin 把 hangingFetch() 当 FetchStub（calls: FetchCall[]）
  // 使用且只读 length；运行期元素仍是 URL 字符串（与 base 一致）。
  const calls = [] as Array<FetchCall & string>;
  return {
    calls,
    fetchImpl: (url: string | URL | Request, init: RequestInit = {}) =>
      new Promise<Response>((resolve, reject) => {
        calls.push(String(url) as FetchCall & string);
        if (init.signal?.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          return;
        }
        init.signal?.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          { once: true },
        );
      }),
  };
}

export function dnsStub(mapping: Record<string, string[]> = {}) {
  const calls: string[] = [];
  return {
    calls,
    lookup: async (host: string): Promise<LookupAddress[]> => {
      calls.push(host);
      const value = mapping[host];
      if (!value) throw new Error('ENOTFOUND');
      return value.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
  };
}

export function createClock(start = Date.now()) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
      return current;
    },
  };
}

export function createNotificationStub() {
  const calls: Array<{ channel: unknown; payload: unknown }> = [];
  return {
    calls,
    deliverOnce: (channel: unknown, payload: unknown) => calls.push({ channel, payload }),
  };
}
