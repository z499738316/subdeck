import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * SSRF-1 特征测试：AI 助手拒绝 3xx + searxng 手动逐跳安全跟随。
 *
 * 约束（01 §6 / prep/test-plan §3）：只用 127.0.0.1 合成 HTTP 服务器与临时 DATA_DIR，
 * 不访问外网、不读写仓库 data/；用例间清空 webSearchCache；断言只输出计数/头名/文案。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ssrf-redirect-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { callChatCompletions } = await import('../src/modules/ai-assistant/upstream.js');
const { clearWebSearchCache, toolWebSearch } =
  await import('../src/modules/ai-tools/tools/fetch.js');
const { db, setSetting } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { HttpError } = await import('../src/errors.js');

const REAL_FETCH = globalThis.fetch;
const FAKE_KEY = 'fake-ssrf-key-sentinel';
const BLOCKED_MESSAGE = '重定向目标属于内网或非法地址，已阻止';
const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'x-api-key', 'proxy-authorization'];

test.beforeEach(() => {
  clearWebSearchCache();
  globalThis.fetch = REAL_FETCH;
});

test.after(async () => {
  globalThis.fetch = REAL_FETCH;
  try {
    db.close();
  } catch {
    /* 已关闭 */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------ 合成服务器与注入 ------------------------------ */

async function startRecorder(handler) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    res.on('error', () => null);
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const entry = {
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      body: Buffer.concat(chunks).toString('utf8'),
    };
    hits.push(entry);
    try {
      await handler(req, res, entry);
    } catch {
      try {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      } catch {
        /* 客户端已断开 */
      }
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function redirect(res, status, location) {
  res.writeHead(status, location === undefined ? {} : { location }).end();
}

function chatPayload(content) {
  return {
    model: 'mock-returned-model',
    choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
  };
}

function configureAi(baseUrl, apiKey = FAKE_KEY) {
  setSetting('ai_base_url', baseUrl);
  setSetting('ai_model', 'mock-ssrf-model');
  setSetting('ai_api_key', encryptSecret(apiKey));
}

function configureSearch(endpoint) {
  setSetting('web_search_provider', 'searxng');
  setSetting('web_search_endpoint', `${endpoint}/search`);
}

/** 只放行给定 origin 的注入校验器；可记录每次校验的 URL，并拒绝 userinfo。 */
function allowOrigins(origins, calls = []) {
  const allowed = new Set(origins);
  return async (raw) => {
    const parsed = new URL(raw);
    calls.push(parsed.href);
    if (parsed.username || parsed.password) throw new Error('userinfo_not_allowed');
    if (!allowed.has(parsed.origin)) throw new Error('origin_not_allowed');
    return parsed;
  };
}

/** 生产同款 HttpError 校验器：拒绝文案带 host，用于验证跳转路径必须包装为固定文案。 */
function denyOtherOriginsWithHost(origins) {
  const allowed = new Set(origins);
  return async (raw) => {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      throw new HttpError(400, `源地址 ${parsed.hostname} 含账号密码，已阻止`);
    }
    if (!allowed.has(parsed.origin)) {
      throw new HttpError(400, `源地址 ${parsed.hostname} 指向内网，已阻止`);
    }
    return parsed;
  };
}

function denyAllWithHost(raw) {
  const parsed = new URL(raw);
  throw new HttpError(400, `源地址 ${parsed.hostname} 指向内网，已阻止`);
}

/** 记录每次 io.fetch 的 url/options；forceManual 只用于让 base 源码快速失败。 */
function wrapFetch(seen, { forceManual = false } = {}) {
  return async (url, options = {}) => {
    const merged = forceManual ? { ...options, redirect: 'manual' } : options;
    seen.push({ url: String(url), options: merged });
    return REAL_FETCH(String(url), merged);
  };
}

function searchIo(assertSafeUrl, seen, options) {
  return { assertSafeUrl, fetch: wrapFetch(seen, options) };
}

/* ------------------------------ AI 助手 path ------------------------------ */

test('T1 AI 200：chat completions 解析与请求形态保持不变', async () => {
  const server = await startRecorder((req, res) => {
    sendJson(res, 200, {
      model: 'mock-returned-model',
      choices: [
        {
          message: {
            content: '正常回复',
            tool_calls: [{ id: 'call_1', function: { name: 'lookup', arguments: '{"q":1}' } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
    });
  });
  try {
    configureAi(server.url);
    const result = await callChatCompletions({
      messages: [{ role: 'user', content: '你好' }],
      timeoutMs: 2000,
    });
    assert.equal(result.content, '正常回复');
    assert.deepEqual(result.toolCalls, [{ id: 'call_1', name: 'lookup', arguments: '{"q":1}' }]);
    assert.equal(result.finishReason, 'tool_calls');
    assert.deepEqual(result.usage, { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 });
    assert.equal(result.model, 'mock-returned-model');
    assert.equal(server.hits.length, 1);
    const [hit] = server.hits;
    assert.equal(hit.method, 'POST');
    assert.equal(hit.url, '/chat/completions');
    assert.equal(hit.headers.authorization, `Bearer ${FAKE_KEY}`);
    assert.match(hit.headers['content-type'], /application\/json/);
    const body = JSON.parse(hit.body);
    assert.equal(body.model, 'mock-ssrf-model');
    assert.equal(body.temperature, 0.2);
    assert.equal(body.stream, false);
    assert.deepEqual(body.messages, [{ role: 'user', content: '你好' }]);
  } finally {
    await server.close();
  }
});

test('A6 AI 请求选项：redirect=manual，首跳仍带 Authorization', async () => {
  const server = await startRecorder((req, res) => sendJson(res, 200, chatPayload('ok')));
  const seen = [];
  try {
    configureAi(server.url);
    globalThis.fetch = wrapFetch(seen);
    const result = await callChatCompletions({
      messages: [{ role: 'user', content: 'x' }],
      timeoutMs: 2000,
    });
    assert.equal(result.content, 'ok');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].options.redirect, 'manual');
    assert.equal(server.hits[0].headers.authorization, `Bearer ${FAKE_KEY}`);
  } finally {
    globalThis.fetch = REAL_FETCH;
    await server.close();
  }
});

test('T2 AI 3xx → 内网地址：502 冻结文案、不含目标地址、仅 1 次请求', async () => {
  const cases = [
    { status: 302, location: 'http://169.254.169.254/latest/meta-data/' },
    { status: 307, location: 'http://10.0.0.1:9/secret' },
  ];
  for (const item of cases) {
    const server = await startRecorder((req, res) => redirect(res, item.status, item.location));
    try {
      configureAi(server.url);
      await assert.rejects(
        () => callChatCompletions({ messages: [{ role: 'user', content: 'x' }], timeoutMs: 300 }),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, 502);
          assert.equal(err.message, `AI 接口返回重定向（HTTP ${item.status}），已拒绝跟随`);
          assert.ok(!err.message.includes('://'));
          assert.ok(!/169\.254|10\.0\.0\.1|latest|secret/.test(err.message));
          return true;
        },
      );
      assert.equal(server.hits.length, 1);
    } finally {
      await server.close();
    }
  }
});

test('T2b/T3/T5/A3/A5 AI 任意 3xx 拒绝：第二目标 0 请求、无 Key 与 body 泄露', async () => {
  const redirectBodySentinel = 'redirect-body-sentinel';
  const targetContent = 'b-target-sentinel';
  const target = await startRecorder((req, res) => sendJson(res, 200, chatPayload(targetContent)));
  try {
    for (const status of [300, 301, 302, 303, 307, 308]) {
      const source = await startRecorder((req, res) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          location: `${target.url}/v1/chat/completions`,
        });
        res.end(JSON.stringify(chatPayload(redirectBodySentinel)));
      });
      try {
        configureAi(source.url);
        await assert.rejects(
          () =>
            callChatCompletions({
              messages: [{ role: 'user', content: '对话哨兵' }],
              timeoutMs: 300,
            }),
          (err) => {
            assert.ok(err instanceof HttpError);
            assert.equal(err.status, 502);
            assert.equal(err.message, `AI 接口返回重定向（HTTP ${status}），已拒绝跟随`);
            const serialized = `${err.message}\n${JSON.stringify(err)}`;
            assert.ok(!serialized.includes(FAKE_KEY));
            assert.ok(!serialized.includes(redirectBodySentinel));
            assert.ok(!serialized.includes(targetContent));
            assert.ok(!serialized.includes(target.url));
            return true;
          },
        );
        assert.equal(source.hits.length, 1);
        assert.equal(source.hits[0].headers.authorization, `Bearer ${FAKE_KEY}`);
      } finally {
        await source.close();
      }
    }
    assert.equal(target.hits.length, 0);
  } finally {
    await target.close();
  }
});

test('T4 AI 错误映射：401/403/404/500/超时逐字不变', async () => {
  const bodies = {
    401: { error: { message: 'bad key' } },
    403: { message: 'forbidden' },
    404: { error: { message: 'not found' } },
    500: { error: { message: 'boom' } },
  };
  const server = await startRecorder((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/slow/')) return;
    sendJson(res, Number(pathname.split('/')[1].slice(1)), bodies[pathname.split('/')[1].slice(1)]);
  });
  const cases = [
    { path: '/e401', status: 502, message: 'AI 接口拒绝访问（401），请检查 API Key：bad key' },
    { path: '/e403', status: 502, message: 'AI 接口拒绝访问（403），请检查 API Key：forbidden' },
    {
      path: '/e404',
      status: 502,
      message: 'AI 接口路径不存在（404），请检查 baseURL 是否包含 /v1：not found',
    },
    { path: '/e500', status: 502, message: 'AI 接口返回 500：boom' },
    { path: '/slow', status: 504, message: 'AI 接口请求超时，请检查接口地址或网络' },
  ];
  try {
    for (const item of cases) {
      configureAi(`${server.url}${item.path}`);
      await assert.rejects(
        () =>
          callChatCompletions({
            messages: [{ role: 'user', content: 'x' }],
            timeoutMs: item.path === '/slow' ? 150 : 2000,
          }),
        (err) => {
          assert.ok(err instanceof HttpError);
          assert.equal(err.status, item.status);
          assert.equal(err.message, item.message);
          return true;
        },
      );
    }
  } finally {
    await server.close();
  }
});

/* ------------------------------ searxng path ------------------------------ */

test('T6 search 200：字段映射/截断/过滤/缓存语义不变', async () => {
  const server = await startRecorder((req, res) => {
    sendJson(res, 200, {
      results: [
        {
          title: ' A ',
          url: 'https://a.example/x',
          content: ' 内容A ',
          publishedDate: '2026-01-01',
        },
        { title: 'B', url: '', snippet: '空 url 应被过滤' },
        { title: 'C', url: 'https://c.example/y', content: 'C'.repeat(600) },
        { title: 'D', url: 'https://d.example/z', snippet: ' 摘要D ' },
      ],
    });
  });
  try {
    configureSearch(server.url);
    const calls = [];
    const io = searchIo(allowOrigins([server.url], calls), []);
    const first = await toolWebSearch({ query: ' ssrf ', count: 3 }, { io });
    assert.equal(first.ok, true);
    assert.equal(first.provider, 'searxng');
    assert.equal(first.cached, false);
    assert.equal(first.count, 2);
    assert.deepEqual(
      first.results.map((item) => item.url),
      ['https://a.example/x', 'https://c.example/y'],
    );
    assert.equal(first.results[0].title, 'A');
    assert.equal(first.results[0].snippet, '内容A');
    assert.equal(first.results[0].publishedAt, '2026-01-01');
    assert.equal(first.results[1].snippet.length, 500);
    assert.equal(server.hits.length, 1);
    const hitUrl = new URL(server.hits[0].url, 'http://127.0.0.1');
    assert.equal(hitUrl.pathname, '/search');
    assert.equal(hitUrl.searchParams.get('q'), 'ssrf');
    assert.equal(hitUrl.searchParams.get('format'), 'json');
    assert.equal(hitUrl.searchParams.get('categories'), 'general');
    const second = await toolWebSearch({ query: 'ssrf', count: 3 }, { io });
    assert.equal(second.cached, true);
    assert.equal(server.hits.length, 1);
    assert.equal(calls.length, 1);
  } finally {
    await server.close();
  }
});

test('T7 search 跳转被拒：target_blocked 固定文案、目标 0 请求、不回显地址', async () => {
  const target = await startRecorder((req, res) =>
    sendJson(res, 200, { results: [{ title: 'T', url: 'https://target.example/' }] }),
  );
  const targetPort = new URL(target.url).port;
  const cases = [
    { location: `${target.url}/search`, forceManual: false },
    { location: 'http://10.0.0.1:9/search', forceManual: true },
    { location: 'http://169.254.169.254/latest/meta-data/', forceManual: true },
    { location: `http://user:pass@127.0.0.1:${targetPort}/x`, forceManual: true },
  ];
  try {
    for (const item of cases) {
      for (const validator of ['error', 'http-error']) {
        const source = await startRecorder((req, res) => redirect(res, 307, item.location));
        const seen = [];
        try {
          configureSearch(source.url);
          const assertSafeUrl =
            validator === 'error'
              ? allowOrigins([source.url])
              : denyOtherOriginsWithHost([source.url]);
          const io = searchIo(assertSafeUrl, seen, { forceManual: item.forceManual });
          const result = await toolWebSearch({ query: 'blocked', count: 3 }, { io });
          assert.equal(result.ok, false);
          assert.equal(result.error_code, 'target_blocked');
          assert.equal(result.error, BLOCKED_MESSAGE);
          const serialized = JSON.stringify(result);
          assert.ok(!serialized.includes('10.0.0.1'));
          assert.ok(!serialized.includes('169.254'));
          assert.ok(!serialized.includes(target.url));
          assert.ok(!serialized.includes(targetPort));
          assert.ok(!serialized.includes('origin_not_allowed'));
          assert.ok(!serialized.includes('user:pass'));
          assert.equal(source.hits.length, 1);
          assert.equal(seen.length, 1);
        } finally {
          await source.close();
        }
      }
    }
    assert.equal(target.hits.length, 0);
  } finally {
    await target.close();
  }
});

test('T8/S2 search 跨源 307：手动逐跳成功、每跳 manual、第二跳无凭据', async () => {
  const target = await startRecorder((req, res) =>
    sendJson(res, 200, {
      results: [{ title: '跨源', url: 'https://cross.example/a', content: '跨源结果' }],
    }),
  );
  const source = await startRecorder((req, res) => redirect(res, 307, `${target.url}/search`));
  try {
    configureSearch(source.url);
    const seen = [];
    const calls = [];
    const io = searchIo(allowOrigins([source.url, target.url], calls), seen);
    const result = await toolWebSearch({ query: 'cross', count: 3 }, { io });
    assert.equal(result.ok, true);
    assert.equal(result.cached, false);
    assert.deepEqual(result.results, [
      { title: '跨源', url: 'https://cross.example/a', snippet: '跨源结果', publishedAt: '' },
    ]);
    assert.equal(source.hits.length, 1);
    assert.equal(target.hits.length, 1);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].options.redirect, 'manual');
    assert.equal(seen[1].options.redirect, 'manual');
    assert.equal(seen[1].options.method, 'GET');
    assert.equal(seen[1].options.body, undefined);
    assert.deepEqual(Object.keys(seen[1].options.headers).sort(), ['accept', 'user-agent']);
    for (const name of CREDENTIAL_HEADERS) {
      assert.equal(target.hits[0].headers[name], undefined);
    }
    assert.equal(calls.length, 2);
  } finally {
    await source.close();
    await target.close();
  }
});

test('T9/S9 search 跳数上限与缺 Location：3 跳成功、第 4 跳报错、缺失报错', async () => {
  const success = await startRecorder((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1');
    if (pathname === '/search') return redirect(res, 307, '/hop1');
    if (pathname === '/hop1') return redirect(res, 307, '/hop2');
    if (pathname === '/hop2') return redirect(res, 307, '/hop3');
    return sendJson(res, 200, { results: [{ title: '3 跳', url: 'https://hop.example/a' }] });
  });
  let counter = 0;
  const loop = await startRecorder((req, res) => redirect(res, 307, `/next${(counter += 1)}`));
  const missing = await startRecorder((req, res) => redirect(res, 307));
  try {
    configureSearch(success.url);
    const successCalls = [];
    const successSeen = [];
    const successResult = await toolWebSearch(
      { query: 'hops', count: 3 },
      { io: searchIo(allowOrigins([success.url], successCalls), successSeen) },
    );
    assert.equal(successResult.ok, true);
    assert.equal(successResult.results[0].title, '3 跳');
    assert.equal(success.hits.length, 4);
    assert.equal(successCalls.length, 4);
    assert.ok(successSeen.every((entry) => entry.options.redirect === 'manual'));

    configureSearch(loop.url);
    const loopCalls = [];
    const loopResult = await toolWebSearch(
      { query: 'loop', count: 3 },
      { io: searchIo(allowOrigins([loop.url], loopCalls), []) },
    );
    assert.equal(loopResult.ok, false);
    assert.equal(loopResult.error_code, 'upstream_error');
    assert.match(loopResult.error, /重定向次数过多/);
    assert.equal(loop.hits.length, 4);
    assert.equal(loopCalls.length, 4);

    configureSearch(missing.url);
    const missingResult = await toolWebSearch(
      { query: 'missing', count: 3 },
      { io: searchIo(allowOrigins([missing.url]), []) },
    );
    assert.equal(missingResult.ok, false);
    assert.equal(missingResult.error_code, 'upstream_error');
    assert.match(missingResult.error, /缺少 Location/);
    assert.equal(missing.hits.length, 1);
  } finally {
    await success.close();
    await loop.close();
    await missing.close();
  }
});

test('S5 search 非法 Location：明确错误、不发第二请求、不回显原始 Location', async () => {
  const cases = [
    { location: 'http://[bad', blocked: false },
    { location: 'javascript:alert(1)', blocked: true },
    { location: 'file:///etc/passwd', blocked: true },
  ];
  for (const item of cases) {
    const source = await startRecorder((req, res) => redirect(res, 302, item.location));
    const seen = [];
    try {
      configureSearch(source.url);
      const io = searchIo(allowOrigins([source.url]), seen, { forceManual: true });
      const result = await toolWebSearch({ query: 'scheme', count: 3 }, { io });
      assert.equal(result.ok, false);
      const serialized = JSON.stringify(result);
      assert.ok(!serialized.includes(item.location));
      assert.ok(!serialized.includes('[bad'));
      if (item.blocked) {
        assert.equal(result.error_code, 'target_blocked');
        assert.equal(result.error, BLOCKED_MESSAGE);
      } else {
        assert.equal(result.error_code, 'upstream_error');
        assert.match(result.error, /重定向地址无效/);
      }
      assert.equal(source.hits.length, 1);
      assert.equal(seen.length, 1);
    } finally {
      await source.close();
    }
  }
});

test('S10 search 3xx body 不解析不缓存：重复查询仍失败', async () => {
  const target = await startRecorder((req, res) => sendJson(res, 200, { results: [] }));
  const source = await startRecorder((req, res) => {
    res.writeHead(307, { 'content-type': 'application/json', location: `${target.url}/x` });
    res.end(JSON.stringify({ results: [{ title: '泄露', url: 'https://leak.example/' }] }));
  });
  try {
    configureSearch(source.url);
    const io = searchIo(allowOrigins([source.url]), [], { forceManual: true });
    const first = await toolWebSearch({ query: 'cache', count: 3 }, { io });
    const second = await toolWebSearch({ query: 'cache', count: 3 }, { io });
    for (const result of [first, second]) {
      assert.equal(result.ok, false);
      assert.equal(result.error_code, 'target_blocked');
      assert.equal(result.error, BLOCKED_MESSAGE);
      assert.ok(!JSON.stringify(result).includes('leak.example'));
      assert.notEqual(result.cached, true);
    }
    assert.equal(source.hits.length, 2);
    assert.equal(target.hits.length, 0);
  } finally {
    await source.close();
    await target.close();
  }
});

test('S11 search 初始 endpoint 被拒：维持既有 target_blocked 与原始文案', async () => {
  configureSearch('http://10.0.0.1');
  const seen = [];
  const io = searchIo(denyAllWithHost, seen, { forceManual: true });
  const result = await toolWebSearch({ query: 'initial', count: 3 }, { io });
  assert.equal(result.ok, false);
  assert.equal(result.error_code, 'target_blocked');
  assert.match(result.error, /10\.0\.0\.1/);
  assert.notEqual(result.error, BLOCKED_MESSAGE);
  assert.equal(seen.length, 0);
});
