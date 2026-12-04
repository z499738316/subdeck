/* resources 测试夹具：Response 形状、延迟与 fetch 序列。 */
export function textResponse(text, { status = 200, headers = {} } = {}) {
  const body = String(text ?? '');
  const buffer = Buffer.from(body, 'utf8');
  const headerMap = new Map(
    Object.entries({ 'content-type': 'text/plain; charset=utf-8', ...headers }).map(([k, v]) => [
      k.toLowerCase(),
      String(v),
    ]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headerMap.get(String(name).toLowerCase()) ?? null },
    body: null,
    arrayBuffer: async () => buffer,
    text: async () => body,
  };
}

export function fetchReturning(text, options = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return textResponse(typeof text === 'function' ? text(String(url)) : text, options);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export function fetchFailing(cause = 'network') {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (cause === 'timeout') {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
    throw new Error('fetch failed');
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const PUBLIC_TEST_URL = 'http://1.1.1.1/fixture-source';
