/*
 * B7 返工：AI 链路 SSRF/重定向安全集成测试（06-decision-02「安全测试只改指不删除」）。
 * 批次 5：模型客户端随旧助手下线迁入工作台运行时（upstream-client），用例只改指不删除。
 *
 * 目标实现：src/modules/ai-workbench/runtime/upstream-client.ts、src/modules/ai-tools/io.js、
 * src/modules/ai-tools/tools/fetch.js（fetchTextWithSafety / toolFetchRaw）。
 *
 * 真实 127.0.0.1 随机端口 server + 真实 fetch；只有“允许回环链路”用注入 assertSafeUrl
 * 包装（仅放行 127.0.0.1，其余调用真实 tvbox assertSafeUrl），确保拒绝分支仍走真实实现。
 * 不访问外网、不读写 DB、不打印 token。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createUpstreamClient } from '../src/modules/ai-workbench/runtime/upstream-client.js';
import { createToolIo } from '../src/modules/ai-tools/io.js';
import { toolFetchRaw } from '../src/modules/ai-tools/tools/fetch.js';
import { HttpError } from '../src/infra/errors.js';
import { assertSafeUrl as realAssertSafeUrl } from '../src/modules/tvbox/core/index.js';

type RequestEntry = {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

type TestServer = {
  port: number;
  url: string;
  requests: RequestEntry[];
  close: () => Promise<void>;
};

type FetchCall = {
  url: string;
  init: RequestInit;
};

type SafeUrlOptions = { allowPrivate?: boolean; lookup?: unknown };

type SafeUrlResult = URL | Promise<URL>;

type AssertSafeUrl = (value: string, options?: SafeUrlOptions) => SafeUrlResult;

type ToolIoOverrides = {
  fetch: ReturnType<typeof recordingFetch>;
  assertSafeUrl?: AssertSafeUrl;
};

type ToolOutcome = {
  ok: boolean;
  error_code?: string;
  error?: string;
  content?: string;
  results?: Array<{ title: string }>;
};

type ChatRequest = {
  messages: Array<{ role: string; content: string }>;
  timeoutMs?: number;
  signal?: AbortSignal;
};

type ChatClient = (request: ChatRequest) => Promise<unknown>;

const REAL_FETCH = globalThis.fetch;
const FAKE_KEY = 'b7-sec-ai-key-sentinel';

async function startServer(
  handler: (entry: RequestEntry, res: http.ServerResponse) => unknown,
): Promise<TestServer> {
  const requests: RequestEntry[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    assert.ok(req.method);
    assert.ok(req.url);
    const entry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    requests.push(entry);
    try {
      await handler(entry, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as { port: number };
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function recordingFetch(calls: FetchCall[]) {
  return async (url: unknown, init: unknown = {}) => {
    // 边界：注入 fetch seam 的 init 由调用方（chat-client/tool-io）构造，运行期与 RequestInit 同形。
    const requestInit = (init && typeof init === 'object' ? init : {}) as RequestInit;
    calls.push({ url: String(url), init: requestInit });
    return REAL_FETCH(String(url), requestInit);
  };
}

function redirectResponse(res: http.ServerResponse, status: number, location?: string) {
  res.writeHead(status, location === undefined ? {} : { location }).end();
}

function textResponse(
  res: http.ServerResponse,
  body: string,
  status: number = 200,
  headers: http.OutgoingHttpHeaders = {},
) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

/** 仅放行给定 origin 的校验包装；其余继续走真实 assertSafeUrl（拒绝分支不退化）。 */
function originAllowlist(origins: string[]) {
  return async (value: string, options?: SafeUrlOptions) => {
    const parsed = new URL(String(value));
    if (origins.includes(parsed.origin)) return parsed;
    return realAssertSafeUrl(value, options);
  };
}

/** 仅放行回环地址的包装；169.254/10/其它 host 走真实 assertSafeUrl。 */
function loopbackOnly(value: string, options?: SafeUrlOptions) {
  const parsed = new URL(String(value));
  if (parsed.hostname === '127.0.0.1') return parsed;
  return realAssertSafeUrl(value, options);
}

function makeIo(calls: FetchCall[], assertSafeUrl: AssertSafeUrl | null = null) {
  const overrides: ToolIoOverrides = { fetch: recordingFetch(calls) };
  if (assertSafeUrl) overrides.assertSafeUrl = assertSafeUrl;
  return createToolIo(overrides);
}

function assertManualEveryHop(calls: FetchCall[], label: string) {
  assert.ok(calls.length > 0, `${label} 有请求`);
  for (const call of calls) {
    assert.equal(call.init.redirect, 'manual', `${label} 每跳 redirect:'manual'`);
  }
}

/* ------------------------------ chat-client ------------------------------ */

test('模型客户端 3xx：502 已拒绝跟随，第二目标 0 请求，首跳 Authorization 且 manual', async (t) => {
  const target = await startServer((entry, res) => textResponse(res, 'target-content-sentinel'));
  const source = await startServer((entry, res) => {
    res.writeHead(302, {
      'content-type': 'application/json',
      location: `${target.url}/v1/chat/completions`,
    });
    res.end(JSON.stringify({ leak: 'redirect-body-sentinel' }));
  });
  t.after(async () => {
    await source.close();
    await target.close();
  });
  const calls: FetchCall[] = [];
  const client = createUpstreamClient({
    readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'b7-sec-model', baseUrl: source.url }),
    maxResponseBytes: 1024 * 1024,
    fetchImpl: recordingFetch(calls),
  }) as ChatClient;
  await assert.rejects(
    () => client({ messages: [{ role: 'user', content: '对话哨兵' }], timeoutMs: 2000 }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.equal(err.message, 'AI 接口返回重定向（HTTP 302），已拒绝跟随');
      const serialized = `${err.message}\n${JSON.stringify(err)}`;
      assert.ok(!serialized.includes(FAKE_KEY));
      assert.ok(!serialized.includes('redirect-body-sentinel'), '响应体不解析');
      assert.ok(!serialized.includes('target-content-sentinel'));
      assert.ok(!serialized.includes(target.url), '错误不回显目标地址');
      return true;
    },
  );
  assert.equal(source.requests.length, 1, '只发生首跳');
  assert.equal(target.requests.length, 0, '第二目标 0 请求');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(source.requests[0].headers.authorization, `Bearer ${FAKE_KEY}`);
  assert.ok(source.requests[0].body.includes('对话哨兵'));
});

test('AI 助手连接失败：502 固定文案 + 固定类别，不含地址/端口/cause 原文', async () => {
  const endpoint = 'http://ai-endpoint.example.test:8443/v1';
  const cases = [
    ['ENOTFOUND', '域名解析失败'],
    ['EAI_AGAIN', '域名解析失败'],
    ['ECONNREFUSED', '连接被拒绝'],
    ['UND_ERR_CONNECT_TIMEOUT', '连接超时'],
    ['CERT_HAS_EXPIRED', '证书或 TLS 校验失败'],
    ['ECONNRESET', '其它网络错误'],
  ];
  for (const [code, label] of cases) {
    const client = createUpstreamClient({
      readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'b7-sec-model', baseUrl: endpoint }),
      maxResponseBytes: 1024 * 1024,
      fetchImpl: async () => {
        const cause = Object.assign(
          new Error(`connect ECONNREFUSED 192.0.2.40:8443 upstream-body-sentinel (${code})`),
          { code },
        );
        const error = new TypeError('fetch failed');
        error.cause = cause;
        throw error;
      },
    }) as ChatClient;
    await assert.rejects(
      () => client({ messages: [{ role: 'user', content: '对话哨兵' }], timeoutMs: 2000 }),
      (err) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 502);
        assert.equal(err.message, `无法连接 AI 接口：${label}`);
        for (const needle of [
          '192.0.2.40',
          '8443',
          'ECONNREFUSED',
          'fetch failed',
          'connect ',
          'upstream-body-sentinel',
          FAKE_KEY,
          'ai-endpoint.example.test',
        ]) {
          assert.equal(err.message.includes(needle), false, `502 文案不得包含 ${needle}`);
        }
        return true;
      },
    );
  }
});

test('AI 助手受信目标非法协议：发出请求前拒绝，0 次 fetch', async () => {
  let fetches = 0;
  const client = createUpstreamClient({
    readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'b7-sec-model', baseUrl: 'file:///tmp/ai' }),
    maxResponseBytes: 1024 * 1024,
    fetchImpl: async () => {
      fetches += 1;
      throw new Error('非法受信目标不得发出请求');
    },
  }) as ChatClient;
  await assert.rejects(
    () => client({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 100 }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.equal(err.message, '无法连接 AI 接口：接口地址无效');
      assert.equal(err.message.includes('file://'), false);
      return true;
    },
  );
  assert.equal(fetches, 0);
});

test('模型客户端超时仍 504 且文案不变；客户端断开仍 CLIENT_ABORTED', async () => {
  const readAiConfig = () => ({
    apiKey: FAKE_KEY,
    model: 'b7-sec-model',
    baseUrl: 'http://ai-endpoint.example.test/v1',
  });
  const timeoutClient = createUpstreamClient({
    readAiConfig,
    maxResponseBytes: 1024 * 1024,
    fetchImpl: async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    },
  }) as ChatClient;
  await assert.rejects(
    () => timeoutClient({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 100 }),
    (err) =>
      err instanceof HttpError &&
      err.status === 504 &&
      err.message === 'AI 接口请求超时，请检查接口地址或网络',
  );

  const controller = new AbortController();
  const abortClient = createUpstreamClient({
    readAiConfig,
    maxResponseBytes: 1024 * 1024,
    fetchImpl: async () => {
      controller.abort();
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    },
  }) as ChatClient;
  await assert.rejects(
    () =>
      abortClient({
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 5000,
        signal: controller.signal,
      }),
    (err: { code?: string }) => err.code === 'CLIENT_ABORTED',
  );
});

test('模型客户端响应体上限：缺 maxResponseBytes 构造失败；缺 timeoutMs 调用失败', () => {
  assert.throws(
    () =>
      createUpstreamClient({
        readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'm', baseUrl: 'http://x.example' }),
        // 类型层必填；运行期守卫用动态对象绕过以验证失败关闭。
        maxResponseBytes: undefined as unknown as number,
      }),
    /maxResponseBytes/,
    '响应体上限必填且无「不限」默认（T25-03）',
  );
  const client = createUpstreamClient({
    readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'm', baseUrl: 'http://x.example' }),
    maxResponseBytes: 1024,
    fetchImpl: async () => {
      throw new Error('缺 timeoutMs 不得发出请求');
    },
  }) as ChatClient;
  assert.rejects(() => client({ messages: [{ role: 'user', content: 'x' }] }), /timeoutMs/);
});

test('模型客户端响应体超限：取消读取并拒绝（T25-03）', async (t) => {
  let cancelled = false;
  const server = await startServer((entry, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    const big = JSON.stringify({
      choices: [{ message: { content: 'x'.repeat(64 * 1024) } }],
    });
    res.end(big + big + big);
  });
  t.after(() => server.close());
  const client = createUpstreamClient({
    readAiConfig: () => ({ apiKey: FAKE_KEY, model: 'm', baseUrl: server.url }),
    maxResponseBytes: 1024,
    fetchImpl: async (url, init) => {
      const response = await REAL_FETCH(String(url), init as RequestInit);
      // 包一层 body：getReader 返回的 reader 上统计 cancel 调用（不提前锁定 reader）。
      const originalBody = response.body;
      const wrappedBody = originalBody
        ? {
            getReader: () => {
              const reader = originalBody.getReader();
              const originalCancel = reader.cancel.bind(reader);
              reader.cancel = () => {
                cancelled = true;
                return originalCancel();
              };
              return reader;
            },
            cancel: () => originalBody.cancel(),
          }
        : null;
      return { ...response, body: wrappedBody };
    },
  }) as unknown as ChatClient;
  await assert.rejects(
    () => client({ messages: [{ role: 'user', content: '大响应' }], timeoutMs: 5000 }),
    (err) => err instanceof HttpError && err.status === 502,
  );
  assert.equal(server.requests.length, 1, '只发生首跳');
  assert.equal(cancelled, true, '超限后取消读取');
});

/* --------------------------- fetchTextWithSafety / toolFetchRaw --------------------------- */

test('fetch_raw 初始 URL：回环/元数据/非 http(s)/userinfo 由真实 assertSafeUrl 拒绝且 0 fetch', async (t) => {
  const server = await startServer((entry, res) => textResponse(res, 'should-not-fetch'));
  t.after(() => server.close());
  const calls: FetchCall[] = [];
  const io = makeIo(calls);
  const cases = [
    [`http://127.0.0.1:${server.port}/private`, 'target_blocked'],
    ['http://169.254.169.254/latest/meta-data/', 'target_blocked'],
    ['ftp://b7-sec.example/file', 'invalid_arguments'],
    [`http://user:pass@127.0.0.1:${server.port}/secret`, 'invalid_arguments'],
  ];
  for (const [url, errorCode] of cases) {
    const result: ToolOutcome = await toolFetchRaw({ url }, { io });
    assert.equal(result.ok, false, `${url} 拒绝`);
    assert.equal(result.error_code, errorCode, `${url} error_code`);
  }
  assert.equal(calls.length, 0, '安全校验早于任何外呼');
  assert.equal(server.requests.length, 0);
});

test('fetch_raw 首跳 302 到云元数据：逐跳校验拒绝、第二目标 0 请求、target_blocked', async (t) => {
  const source = await startServer((entry, res) =>
    redirectResponse(res, 302, 'http://169.254.169.254/latest/meta-data/'),
  );
  t.after(() => source.close());
  const calls: FetchCall[] = [];
  const io = makeIo(calls, loopbackOnly);
  const result: ToolOutcome = await toolFetchRaw({ url: `${source.url}/start` }, { io });
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'target_blocked');
  assert.equal(calls.length, 1, '被拒绝的下一跳 0 请求');
  assert.equal(source.requests.length, 1);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('http://169.254.169.254/latest/meta-data/'), '不回显完整目标 URL');
  assert.ok(!serialized.includes('meta-data'), '不回显目标路径');
});

test('fetch_raw 允许回环链路：真实 fetch 逐跳 manual 并返回正文', async (t) => {
  const server = await startServer((entry, res) => {
    if (entry.url === '/a') return redirectResponse(res, 302, '/b');
    return textResponse(res, 'loopback-body');
  });
  t.after(() => server.close());
  const calls: FetchCall[] = [];
  const io = makeIo(calls, loopbackOnly);
  const result: ToolOutcome = await toolFetchRaw({ url: `${server.url}/a` }, { io });
  assert.equal(result.ok, true, result.error ?? '');
  assert.equal(result.content, 'loopback-body');
  assert.equal(calls.length, 2);
  assertManualEveryHop(calls, 'fetch_raw');
});

test('createToolIo.fetchRemoteText：响应头后正文读取仍受 timeout 约束', async () => {
  let aborted = false;
  let cancelled = 0;
  const io = createToolIo({
    assertSafeUrl: async (url: string) => new URL(url),
    fetch: async (_url: string, init: { signal: AbortSignal }) => ({
      status: 200,
      ok: true,
      headers: { get: (): null => null },
      body: {
        getReader: () => ({
          read: () =>
            new Promise((_resolve, reject) => {
              init.signal.addEventListener(
                'abort',
                () => {
                  aborted = true;
                  const error = new Error('aborted');
                  error.name = 'AbortError';
                  reject(error);
                },
                { once: true },
              );
            }),
          releaseLock() {},
          cancel: async () => {
            cancelled += 1;
          },
        }),
        cancel: async () => {
          cancelled += 1;
        },
      },
    }),
  });
  const started = Date.now();
  await assert.rejects(
    () => io.fetchRemoteText('http://93.184.216.34/a', { timeoutMs: 50 }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 504);
      assert.equal(err.message, '请求超时');
      assert.equal((err as HttpError & { extra?: { code?: string } }).extra?.code, 'timeout');
      assert.equal(err.message.includes('93.184.216.34'), false);
      return true;
    },
  );
  assert.equal(aborted, true, '正文读取必须被 deadline abort');
  assert.ok(cancelled >= 1, '超时必须取消 reader');
  assert.ok(Date.now() - started < 2000);
});

test('createToolIo.fetchRemoteText：底层异常 message 不拼进对外错误', async () => {
  const io = createToolIo({
    assertSafeUrl: async (url: string) => new URL(url),
    fetch: async () => {
      throw new Error('connect ECONNREFUSED 192.0.2.5:8443 upstream-body-canary sk-secret-canary');
    },
  });
  await assert.rejects(
    () => io.fetchRemoteText('http://93.184.216.34/a', { timeoutMs: 1000 }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.equal(err.message, '源请求失败');
      for (const needle of [
        '192.0.2.5',
        '8443',
        'upstream-body-canary',
        'sk-secret-canary',
        '93.184',
      ]) {
        assert.equal(err.message.includes(needle), false, `错误不得泄漏 ${needle}`);
      }
      return true;
    },
  );
});

test('createToolIo.fetchRemoteText：同源重定向保留自定义头', async (t) => {
  const source = await startServer((entry, res) => {
    if (entry.url === '/a') return redirectResponse(res, 302, '/b');
    return textResponse(res, 'same-origin-ok');
  });
  t.after(() => source.close());
  const calls: FetchCall[] = [];
  const io = makeIo(calls, originAllowlist([source.url]));
  const result = await io.fetchRemoteText(`${source.url}/a`, {
    headers: { authorization: 'Bearer b7-sec-custom', 'x-test-key': 'b7-sec-custom-key' },
    userAgent: 'b7-sec-tool-io/1.0',
  });
  assert.equal(result.text, 'same-origin-ok');
  assert.equal(source.requests.length, 2);
  const second = source.requests[1];
  assert.equal(second.headers.authorization, 'Bearer b7-sec-custom');
  assert.equal(second.headers['x-test-key'], 'b7-sec-custom-key');
  assertManualEveryHop(calls, 'fetchRemoteText 同源');
});

test('createToolIo.fetchRemoteText：跨源 307 剥离自定义头且回源不恢复', async (t) => {
  const source = await startServer((entry, res) => {
    if (entry.url === '/x') return redirectResponse(res, 307, `${target.url}/y`);
    if (entry.url === '/home') return textResponse(res, 'home-ok');
    return textResponse(res, 'unexpected');
  });
  const target = await startServer((entry, res) => {
    if (entry.url === '/y') return redirectResponse(res, 307, `${source.url}/home`);
    return textResponse(res, 'unexpected');
  });
  t.after(async () => {
    await source.close();
    await target.close();
  });
  const calls: FetchCall[] = [];
  const io = makeIo(calls, originAllowlist([source.url, target.url]));
  const result = await io.fetchRemoteText(`${source.url}/x`, {
    headers: { authorization: 'Bearer b7-sec-custom', 'x-test-key': 'b7-sec-custom-key' },
    userAgent: 'b7-sec-tool-io/1.0',
  });
  assert.equal(result.text, 'home-ok');
  for (const entry of [target.requests[0], source.requests[1]]) {
    assert.ok(entry, '跨源跳与回源跳都存在');
    assert.equal(entry.headers.authorization, undefined, '跨源不泄露 authorization');
    assert.equal(entry.headers['x-test-key'], undefined, '跨源不泄露自定义头');
    assert.equal(entry.headers.cookie, undefined);
  }
  assert.equal(target.requests[0].headers['x-test-key'], undefined, '跨源首跳即剥离');
  assertManualEveryHop(calls, 'fetchRemoteText 跨源');
});
