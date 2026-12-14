// B7：旧 HTTP/旧域包装删除后，SSRF 安全链收敛到唯一实现 src/modules/tvbox/core/fetch.js。
// 本测试直接覆盖该实现（逐跳重校验、跨源剥离、大小上限），并静态断言所有生产调用方
// 都指向 modules/tvbox/core，不再 import 已删除的根门面 src/tvbox.js。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { assertSafeUrl, fetchRemoteText } from '../src/modules/tvbox/core/fetch.js';

const root = path.resolve(import.meta.dirname, '..');

type ResponseOptions = {
  location?: string;
  body?: string;
  contentType?: string;
  stream?: (string | Uint8Array)[];
};
type FetchInit = { signal: AbortSignal };
type FetchSeam = { headers?: Record<string, string> };
type HttpErrorLike = Error & { status?: number };

function response(
  status: number,
  { location, body = '', contentType = 'text/plain', stream }: ResponseOptions = {},
) {
  const headers: Record<string, string> = {};
  if (location) headers.location = location;
  if (contentType) headers['content-type'] = contentType;
  const payload: (string | Uint8Array)[] = stream ?? (status >= 200 && status < 300 ? [body] : []);
  const encoded = payload.map((chunk) =>
    typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk,
  );
  let index = 0;
  const bodyStream = {
    getReader() {
      return {
        async read() {
          if (index >= encoded.length) return { done: true, value: undefined };
          const value = encoded[index];
          index += 1;
          return { done: false, value };
        },
        async cancel() {},
      };
    },
    async cancel() {},
  };
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[String(name).toLowerCase()] ?? null },
    body: bodyStream,
  };
}

test('assertSafeUrl：回环/私网/元数据/阻塞主机名/userinfo/非 http(s) 全部拒绝', async () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://192.0.2.1/',
    'http://198.51.100.1/',
    'http://203.0.113.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://localhost/',
    'http://foo.localhost/',
    'http://printer.' + 'local/',
    'http://service.' + 'internal/',
    'http://user:pass@93.184.216.34/',
    'file:///etc/passwd',
    'ftp://93.184.216.34/a',
    'not-a-url',
  ];
  for (const url of blocked) {
    await assert.rejects(
      () => assertSafeUrl(url),
      (err: unknown) => err instanceof Error,
      url,
    );
  }
  const ok = await assertSafeUrl('http://93.184.216.34/path');
  assert.equal(ok.hostname, '93.184.216.34');
});

test('fetchRemoteText：响应头返回后正文读取仍受 timeout 约束', async () => {
  let aborted = false;
  const fetchImpl = async (_href: unknown, options: FetchInit) => ({
    status: 200,
    ok: true,
    headers: {
      get: (name: string) => (String(name).toLowerCase() === 'content-type' ? 'text/plain' : null),
    },
    body: {
      getReader() {
        return {
          read() {
            return new Promise((_resolve, reject) => {
              options.signal.addEventListener(
                'abort',
                () => {
                  aborted = true;
                  const error = new Error('aborted');
                  error.name = 'AbortError';
                  reject(error);
                },
                { once: true },
              );
            });
          },
          releaseLock() {},
        };
      },
      cancel() {},
    },
  });
  const started = Date.now();
  await assert.rejects(
    () => fetchRemoteText('http://93.184.216.34/a', { fetchImpl, timeoutMs: 50 }),
    (err: HttpErrorLike) => err && err.status === 502 && /超时/.test(err.message),
  );
  assert.equal(aborted, true, '正文读取必须被 deadline abort');
  assert.ok(Date.now() - started < 2000, '不得等到 undici 默认 body timeout');
});

test('fetchRemoteText：重定向到私网会被逐跳重新校验并阻止，不发起第二跳请求', async () => {
  const calls: string[] = [];
  const fetchImpl = async (href: unknown) => {
    calls.push(String(href));
    return response(302, { location: 'http://169.254.169.254/latest/meta-data/' });
  };
  await assert.rejects(
    () => fetchRemoteText('http://93.184.216.34/a', { fetchImpl }),
    /已阻止|不允许|无效|不能包含账号密码/,
  );
  assert.deepEqual(calls, ['http://93.184.216.34/a'], '不得请求被阻止的私网目标');
});

test('fetchRemoteText：跨源重定向剥离调用方自定义头且不恢复', async () => {
  const seen: { href: unknown; headers: Record<string, string> }[] = [];
  const fetchImpl = async (href: unknown, options?: FetchSeam) => {
    seen.push({ href, headers: { ...(options?.headers || {}) } });
    if (seen.length === 1) {
      return response(302, { location: 'http://8.8.8.8/b' });
    }
    return response(200, { body: 'ok' });
  };
  const result = await fetchRemoteText('http://93.184.216.34/a', {
    fetchImpl,
    headers: { authorization: 'Bearer sentinel-token', 'x-custom': 'sentinel-custom' },
  });
  assert.equal(result.text, 'ok');
  assert.equal(seen.length, 2);
  const second = Object.keys(seen[1].headers).map((name) => name.toLowerCase());
  assert.ok(!second.includes('authorization'), '跨源后不得发送 authorization');
  assert.ok(!second.includes('x-custom'), '跨源后不得发送自定义头');
});

test('fetchRemoteText：响应大小超过 maxBytes 报错，不返回部分内容', async () => {
  const fetchImpl = async () =>
    response(200, {
      stream: Array.from({ length: 8 }, () => 'x'.repeat(256)),
    });
  await assert.rejects(
    () => fetchRemoteText('http://93.184.216.34/big', { fetchImpl, maxBytes: 512 }),
    /过大|超过/,
  );
});

test('生产调用方只 import modules/tvbox/core（不再有根门面 src/tvbox.js）', () => {
  const files = [
    'src/modules/b3b/notifications/delivery/deliver.ts',
    'src/modules/b5b/mcp/upstream/upstream-http.ts',
    'src/modules/ai-tools/io.ts',
    'src/modules/b3b/resources/import.ts',
    'src/modules/b5b/mcp/normalize-validation.ts',
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(source, /modules\/tvbox\/core\/index\.js|tvbox\/core\/index\.js/, file);
    assert.doesNotMatch(source, /from '[^']*\/src\/tvbox\.js'/, `${file} 不得 import 根门面`);
  }
});
