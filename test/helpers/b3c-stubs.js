/* B3c 测试 stub：Sub-Store、fetch、DNS、时钟、通知计数。 */

export function createSubstoreStub(subscriptions = []) {
  return {
    configured: true,
    subscriptions,
    listSubscriptions: async () => subscriptions,
    async setSubscriptions(next) {
      this.subscriptions = next;
    },
  };
}

export function responseJson(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

export function responseText(body, status = 200, headers = {}) {
  return new Response(String(body), {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
  });
}

export function redirectResponse(location, status = 302) {
  return new Response(null, { status, headers: { location } });
}

/** 可编程 fetch：handler(url, init) 返回值/Response/抛错；记录所有调用。 */
export function createFetchStub(handler = () => responseJson({ data: [] })) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls);
  };
  return { fetchImpl: impl, calls };
}

export function throwingFetch(message = 'blocked network') {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url) => {
      calls.push(String(url));
      throw Object.assign(new Error(message), { code: 'ENETUNREACH' });
    },
  };
}

/** 永不返回、收到 abort 才拒绝的 fetch（取消/超时用）。 */
export function hangingFetch() {
  const calls = [];
  return {
    calls,
    fetchImpl: (url, init = {}) =>
      new Promise((resolve, reject) => {
        calls.push(String(url));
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

export function dnsStub(mapping = {}) {
  const calls = [];
  return {
    calls,
    lookup: async (host) => {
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
    advance(ms) {
      current += ms;
      return current;
    },
  };
}

export function createNotificationStub() {
  const calls = [];
  return { calls, deliverOnce: (channel, payload) => calls.push({ channel, payload }) };
}
