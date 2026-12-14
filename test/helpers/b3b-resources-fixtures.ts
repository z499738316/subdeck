/* resources 测试夹具：Response 形状、延迟与 fetch 序列。 */

type FixtureResponseOptions = {
  status?: number;
  headers?: Record<string, string>;
};

type FixtureResponse = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: null;
  arrayBuffer(): Promise<Buffer>;
  text(): Promise<string>;
};

type FixtureFetch = ((url: unknown) => Promise<FixtureResponse>) & { calls?: string[] };

export function textResponse(
  text: unknown,
  { status = 200, headers = {} }: FixtureResponseOptions = {},
): FixtureResponse {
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
    headers: { get: (name: string) => headerMap.get(String(name).toLowerCase()) ?? null },
    body: null,
    arrayBuffer: async () => buffer,
    text: async () => body,
  };
}

export function fetchReturning(text: unknown, options: FixtureResponseOptions = {}): FixtureFetch {
  const calls: string[] = [];
  const fetchImpl: FixtureFetch = async (url: unknown) => {
    calls.push(String(url));
    return textResponse(typeof text === 'function' ? text(String(url)) : text, options);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export function fetchFailing(cause = 'network'): FixtureFetch {
  const calls: string[] = [];
  const fetchImpl: FixtureFetch = async (url: unknown): Promise<FixtureResponse> => {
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

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const PUBLIC_TEST_URL = 'http://1.1.1.1/fixture-source';
