import { afterEach, describe, expect, it, vi } from 'vitest';
import { resourcesApi } from './resources';

interface Call {
  url: string;
  init?: RequestInit;
}

function stubFetch(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { resource: { id: 7 }, warnings: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return calls;
}

function jsonBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resourcesApi 写路径修订号契约', () => {
  it('updateResource：revision 只走 If-Match，请求体不含 revision', async () => {
    const calls = stubFetch();
    await resourcesApi.updateResource(7, { enabled: false }, 3);

    expect(calls).toHaveLength(1);
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get('if-match')).toBe('"rev-3"');
    expect(jsonBody(calls[0].init)).toEqual({ enabled: false });
    expect(jsonBody(calls[0].init)).not.toHaveProperty('revision');
  });

  it('syncResource：请求体为空，revision 走 If-Match', async () => {
    const calls = stubFetch();
    await resourcesApi.syncResource(7, undefined, 5);

    expect(calls).toHaveLength(1);
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get('if-match')).toBe('"rev-5"');
    expect(calls[0].init?.body).toBeUndefined();
    expect(headers.get('content-type')).toBeNull();
  });
});
