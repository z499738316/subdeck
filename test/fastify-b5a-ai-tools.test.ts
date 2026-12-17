/*
 * B5a AI 工具 seam 回归：注入 fetch/signal、poisoned global fetch、响应限读。
 * 所有 URL 使用 93.184.216.34（文档示例公网 IP）与 127.0.0.1 回环 stub，0 真实外网。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { encryptCiphertext } from '../src/platform/crypto.js';
import {
  AI_TOOL_REGISTRY,
  AI_TOOL_SPECS,
  createAiToolContext,
  executeAiTool,
} from '../src/modules/ai-tools/core.js';
import { createToolIo } from '../src/modules/ai-tools/io.js';
import { fetchStageText } from '../src/modules/ai-tools/tools/check/tvbox-site.js';
import { createB5aToolData } from '../src/modules/b5a/ai-chat/tool-data.js';
import { closeB5a, createB5aApp, setupAdmin } from './helpers/b5a-app.ts';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: string;
  headers?: Record<string, string>;
};
type AppWithInject = B5aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type Context = Omit<B5aContext, 'app'> & { app: AppWithInject };
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;
// 批次 10j：注入 fetch 的 signal 在使用前显式收窄（未收到即失败）。
function requireSignal(value: AbortSignal | null | undefined, label: string): AbortSignal {
  assert.ok(value, label);
  return value;
}

type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withAdmin?: boolean;
  fetchImpl?: typeof fetch;
  seed?: (env: B5aSeedEnv) => void;
};

const PUBLIC = 'https://93.184.216.34';
const CHUNK = 256 * 1024;

function startServer(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

/** 无限流响应：记录实际被拉取的字节，用于断言没有整包缓冲。 */
function hugeStreamResponse(totalChunks: number = 64) {
  let pulled = 0;
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index >= totalChunks) {
        controller.close();
        return;
      }
      index += 1;
      pulled += CHUNK;
      controller.enqueue(Buffer.alloc(CHUNK, 0x61));
    },
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }),
    pulled: () => pulled,
  };
}

function declaredHugeResponse() {
  return new Response('<html>small</html>', {
    status: 200,
    headers: {
      'content-type': 'text/html',
      'content-length': String(4 * 1024 * 1024 + 1),
    },
  });
}

async function setup(t: TestContext, upstreamHandler: UpstreamHandler) {
  const nativeFetch = globalThis.fetch;
  const upstream = await startServer(upstreamHandler);
  const fileResponses = new Map([
    [`${PUBLIC}/page`, '<html><body>tool-page-marker</body></html>'],
    [`${PUBLIC}/doc`, 'tool-doc-marker'],
  ]);
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      return nativeFetch(url, init);
    }
    if (parsed.origin === PUBLIC) {
      const fileBody = fileResponses.get(parsed.href);
      assert.ok(fileBody, `缺少合成响应 ${parsed.href}`);
      return new Response(fileBody, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    throw new Error(`测试禁止真实外网：${parsed.hostname}`);
  };
  const context = await (createB5aApp as CreateB5aAppSeam)({
    withAdmin: false,
    fetchImpl,
    seed: ({ db, key }) => {
      const set = (name: string, value: string) =>
        db.prepare('INSERT INTO settings (key,value) VALUES (?,?)').run(name, value);
      set('ai_base_url', `http://127.0.0.1:${upstream.port}/v1`);
      set('ai_model', 'mock-model');
      assert.ok(key, 'secret.key 未生成');
      set('ai_api_key', encryptCiphertext(key, 'sk-assistant'));
    },
  });
  const { cookie } = await setupAdmin(context.app);
  context.cookie = cookie;
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  return { context, nativeFetch };
}

function sendJsonPayload(res: ServerResponse, payload: unknown) {
  const bytes = Buffer.from(JSON.stringify(payload));
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': bytes.length });
  res.end(bytes);
}

function toolCallPayload() {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'fetch_raw', arguments: `{"url":"${PUBLIC}/page"}` },
            },
            {
              id: 'call_2',
              type: 'function',
              function: { name: 'fetch_url', arguments: `{"url":"${PUBLIC}/doc"}` },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  };
}

function finalPayload() {
  return {
    choices: [{ message: { role: 'assistant', content: '工具完成' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  };
}

test('B5a-AC-08：poisoned global fetch 下联网工具仍走注入 fetch', async (t) => {
  let round = 0;
  let poisonedCalls = 0;
  const env = await setup(t, (req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      round += 1;
      sendJsonPayload(res, round === 1 ? toolCallPayload() : finalPayload());
    });
  });
  const nativeFetch = env.nativeFetch;
  globalThis.fetch = async () => {
    poisonedCalls += 1;
    throw new Error('poisoned global fetch');
  };
  try {
    const response = await env.context.app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: { 'content-type': 'application/json', cookie: env.context.cookie },
      payload: JSON.stringify({ messages: [{ role: 'user', content: '抓两个页面' }] }),
    });
    assert.equal(response.statusCode, 200, response.payload);
    const result = JSON.parse(response.payload);
    assert.deepEqual(
      result.steps.map((step: { name: string }) => step.name),
      ['fetch_raw', 'fetch_url'],
    );
    assert.equal(result.steps[0].ok, true);
    assert.equal(result.steps[1].ok, true);
    assert.equal(poisonedCalls, 0, '任何工具都不得调用全局 fetch');
  } finally {
    globalThis.fetch = nativeFetch;
  }
});

test('B5a-AC-09：工具 io 注入 fetch 与客户端断开 signal', async () => {
  const controller = new AbortController();
  controller.abort();
  let seenSignal: AbortSignal | null | undefined = null;
  const io = createToolIo({
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response('ok', { status: 200 });
    },
    signal: controller.signal,
  });
  await io.fetch(`${PUBLIC}/x`, {});
  const received = requireSignal(seenSignal, '注入 signal 必须合并到 fetch init');
  assert.equal(received.aborted, true);
  assert.equal(io.signal, controller.signal);

  const okIo = createToolIo({
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response('ok', { status: 200 });
    },
    signal: new AbortController().signal,
  });
  await okIo.fetch(`${PUBLIC}/x`, {});
  assert.equal(requireSignal(seenSignal, '注入 signal 必须合并到 fetch init').aborted, false);
});

test('B5a-AC-09：fetch_raw 超 4 MiB 固定错误且不整包缓冲', async () => {
  const huge = hugeStreamResponse();
  const io = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => huge.response,
  });
  const ctx = createAiToolContext({ io });
  const result = await executeAiTool('fetch_raw', { url: `${PUBLIC}/huge` }, ctx);
  assert.equal(result.ok, false);
  // 上游响应过大是 upstream_error，不是参数错误。
  assert.equal(result.error_code, 'upstream_error');
  assert.ok(result.error, '缺少错误文案');
  assert.match(result.error, /源内容超过 4 MB/);
  assert.doesNotMatch(JSON.stringify(result), /93\.184\.216\.34|tool-page-marker/);
  assert.ok(huge.pulled() <= 5 * 1024 * 1024, `实际拉取 ${huge.pulled()}`);

  let pullCount = 0;
  const declaredIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => {
      pullCount += 1;
      return declaredHugeResponse();
    },
  });
  const declared = await executeAiTool(
    'fetch_raw',
    { url: `${PUBLIC}/declared` },
    createAiToolContext({ io: declaredIo }),
  );
  assert.equal(declared.ok, false);
  assert.equal(declared.error_code, 'upstream_error');
  assert.ok(declared.error, '缺少错误文案');
  assert.match(declared.error, /源内容超过 4 MB/);
  assert.doesNotMatch(JSON.stringify(declared), /93\.184\.216\.34|<html>small<\/html>/);
  assert.equal(pullCount, 1);
});

test('B5a-AC-09：web_search 已下线且 tvbox 体检读取超限固定错误', async () => {
  let searchFetches = 0;
  const searchIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => {
      searchFetches += 1;
      throw new Error('web_search 不应外呼');
    },
  });
  const data = {
    getSetting: (key: string, fallback = '') =>
      (
        ({
          web_search_provider: 'searxng',
          web_search_endpoint: `${PUBLIC}/search`,
        }) as Record<string, string>
      )[key] ?? fallback,
  };
  const removed = await executeAiTool(
    'web_search',
    { query: 'large' },
    createAiToolContext({ io: searchIo, data }),
  );
  assert.equal(removed.ok, false);
  assert.equal(removed.error, '未知工具：web_search');
  assert.equal(searchFetches, 0, 'web_search 不得发起出站请求');
  assert.doesNotMatch(JSON.stringify(removed), /search_unconfigured/);

  const tvboxIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => hugeStreamResponse().response,
  });
  const stage = await fetchStageText(`${PUBLIC}/tvbox`, { io: tvboxIo });
  assert.equal(stage.ok, false);
  assert.ok(stage.error, '缺少错误文案');
  assert.match(stage.error, /源内容超过 4 MB/);
});

/* ------------------------------ C1：A6 工具清单 ------------------------------ */

test('A6：AI 工具声明恰 25 个且无 web_search，帮助文案同步', async () => {
  assert.equal(AI_TOOL_SPECS.length, 25);
  assert.equal(AI_TOOL_REGISTRY.length, 25);
  const names = (AI_TOOL_SPECS as Array<{ function: { name: string } }>).map(
    (spec) => spec.function.name,
  );
  assert.equal(names.includes('web_search'), false, 'web_search 不得出现在工具声明中');
  const countRisk = (risk: string) => AI_TOOL_REGISTRY.filter((tool) => tool.risk === risk).length;
  assert.deepEqual(
    { read: countRisk('read'), network: countRisk('network'), write: countRisk('write') },
    { read: 12, network: 9, write: 4 },
  );

  const help = await executeAiTool('get_app_help', { topic: 'AI 助手' }, createAiToolContext({}));
  assert.equal(help.ok, true);
  const sections = help.sections as Array<{ topic: string; body: string }>;
  const section = sections.find((item) => item.topic === 'AI 助手');
  assert.ok(section, '缺少 AI 助手帮助主题');
  assert.equal(
    section.body,
    'AI 助手支持 25 个工具：12 个本地只读、9 个联网只读、4 个写提案。可以抓取公开网页、探测采集接口、读取资源和聚合结构、体检 TVBox 站点、审计规则、实测 AI 端点、汇总访问日志。所有写操作都会先生成提案，用户在界面上确认后才会写库；模型不支持工具调用时会回退到旧版 JSON 提案模式。',
  );
  const serialized = JSON.stringify(help);
  assert.equal(serialized.includes('web_search'), false);
  assert.equal(serialized.includes('search_unconfigured'), false);
  assert.equal(serialized.includes('搜索 Provider'), false);
});

test('A6：助手调用 web_search 返回未知工具且 0 fetch', async () => {
  let fetches = 0;
  const io = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => {
      fetches += 1;
      return new Response('should-not-fetch', { status: 200 });
    },
  });
  const data = {
    getSetting: (key: string, fallback = '') =>
      (
        ({
          web_search_provider: 'searxng',
          web_search_endpoint: `${PUBLIC}/search`,
        }) as Record<string, string>
      )[key] ?? fallback,
  };
  const result = await executeAiTool(
    'web_search',
    { query: 'any' },
    createAiToolContext({ io, data }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.error, '未知工具：web_search');
  assert.equal(fetches, 0);
});

/* ------------------------------ C1：A22 统一超时 ------------------------------ */

type CancelCounter = { count: number };
type WireLikeResponse = {
  status: number;
  ok: boolean;
  headers: { get: (name: string) => string | null };
  body: unknown;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function hangingResponse(options: { contentType?: string; withBody?: boolean } = {}) {
  const counter: CancelCounter = { count: 0 };
  const contentType = options.contentType ?? 'text/html';
  const body =
    options.withBody === false
      ? null
      : {
          getReader: () => ({
            read: () => new Promise<{ done: boolean; value: Uint8Array }>(() => {}),
            cancel: async () => {
              counter.count += 1;
            },
            releaseLock: () => {},
          }),
          cancel: async () => {
            counter.count += 1;
          },
        };
  const response: WireLikeResponse = {
    status: 200,
    ok: true,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null),
    },
    body,
    arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
  };
  return { response, counter };
}

function trickleResponse(intervalMs: number) {
  const counter: CancelCounter = { count: 0 };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  const body = {
    getReader: () => ({
      read: () =>
        new Promise<{ done: boolean; value: Uint8Array }>((resolve) => {
          if (cancelled) return;
          timer = setTimeout(() => {
            timer = null;
            resolve({ done: false, value: new TextEncoder().encode('slow-canary-body') });
          }, intervalMs);
        }),
      cancel: async () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
        counter.count += 1;
      },
      releaseLock: () => {},
    }),
    cancel: async () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      counter.count += 1;
    },
  };
  const response: WireLikeResponse = {
    status: 200,
    ok: true,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/html' : null),
    },
    body,
    arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
  };
  return { response, counter };
}

function timeoutIo(response: WireLikeResponse, timeoutMs = 40) {
  return createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => response,
    timeoutMs,
  });
}

async function expectFixedTimeout(tool: string, args: unknown, ctx: unknown, canary: string) {
  const started = Date.now();
  const result = await executeAiTool(tool, args, ctx);
  assert.equal(result.ok, false, `${tool} 应失败`);
  assert.equal(result.error_code, 'timeout', `${tool} error_code`);
  assert.equal(result.error, '请求超时', `${tool} 固定文案`);
  const serialized = JSON.stringify(result);
  for (const needle of [canary, '93.184.216.34', 'upstream-body-canary', 'slow-canary-body']) {
    assert.equal(serialized.includes(needle), false, `${tool} 不得泄漏 ${needle}`);
  }
  assert.ok(Date.now() - started < 1500, `${tool} 不得无限挂起`);
  return result;
}

test('A22：fetch_raw / inspect_page_structure / fetch_url / inspect_site / probe_tvbox_api 响应体挂起超时', async () => {
  const hang = hangingResponse();
  const io = timeoutIo(hang.response);
  const hangCtx = () => createAiToolContext({ io });
  await expectFixedTimeout('fetch_raw', { url: `${PUBLIC}/hang` }, hangCtx(), 'hang-canary');
  await expectFixedTimeout(
    'inspect_page_structure',
    { url: `${PUBLIC}/hang` },
    hangCtx(),
    'hang-canary',
  );
  await expectFixedTimeout('fetch_url', { url: `${PUBLIC}/hang` }, hangCtx(), 'hang-canary');
  await expectFixedTimeout('inspect_site', { url: `${PUBLIC}/hang` }, hangCtx(), 'hang-canary');
  await expectFixedTimeout('probe_tvbox_api', { url: `${PUBLIC}/hang` }, hangCtx(), 'hang-canary');
  assert.ok(hang.counter.count >= 1, '超时必须取消响应 reader');

  const arrayHang = hangingResponse({ withBody: false });
  await expectFixedTimeout(
    'fetch_raw',
    { url: `${PUBLIC}/array-hang` },
    createAiToolContext({ io: timeoutIo(arrayHang.response) }),
    'hang-canary',
  );

  const slow = trickleResponse(25);
  await expectFixedTimeout(
    'fetch_raw',
    { url: `${PUBLIC}/slow` },
    createAiToolContext({ io: timeoutIo(slow.response) }),
    'slow-canary-body',
  );
  assert.ok(slow.counter.count >= 1, '慢滴流超时必须取消响应');
});

function tvboxInspectData() {
  const tvboxContent = JSON.stringify({
    sites: [{ key: 's1', name: 'Site 1', type: 0, api: `${PUBLIC}/cms` }],
    lives: [],
  });
  return {
    findResourceById: (id: unknown) =>
      Number(id) === 1
        ? {
            id: 1,
            name: 'TVBox',
            slug: 'tvbox-timeout',
            kind: 'tvbox_json',
            content: tvboxContent,
            enabled: true,
            revision: 1,
            updatedAt: new Date().toISOString(),
          }
        : null,
  };
}

async function assertInspectTvboxTimeout() {
  const inspectHang = hangingResponse();
  const inspectResult = await executeAiTool(
    'inspect_tvbox_resource',
    { resource_id: 1 },
    createAiToolContext({ io: timeoutIo(inspectHang.response), data: tvboxInspectData() }),
  );
  assert.equal(inspectResult.ok, true);
  const sites = inspectResult.sites as Array<{ ok: boolean; error?: string }>;
  assert.equal(sites[0]?.ok, false);
  assert.equal(sites[0]?.error, '请求超时');
  assert.equal(JSON.stringify(inspectResult).includes('slow-canary-body'), false);
}

async function assertLegadoTimeout() {
  const legadoHang = hangingResponse();
  const legadoResult = await executeAiTool(
    'test_legado_book_source',
    {
      book_source: {
        bookSourceName: 'Fixture',
        bookSourceUrl: `${PUBLIC}/book`,
        searchUrl: `${PUBLIC}/search?key={{key}}`,
        ruleSearch: { bookList: 'class.book@tag.a' },
      },
      keyword: '测试',
    },
    createAiToolContext({ io: timeoutIo(legadoHang.response) }),
  );
  const legadoStages = legadoResult.stages as Array<{ stage: string; error: string }>;
  const legadoSearch = legadoStages.find((item) => item.stage === 'search');
  assert.equal(legadoSearch?.error, '请求超时');
  assert.equal(JSON.stringify(legadoResult).includes('slow-canary-body'), false);
}

test('A22：fetchStageText、TVBox/Legado 体检与 inspect_tvbox_resource 超时固定文案', async () => {
  const tvboxHang = hangingResponse();
  const stage = await fetchStageText(`${PUBLIC}/tvbox`, { io: timeoutIo(tvboxHang.response) });
  assert.equal(stage.ok, false);
  assert.equal(stage.error, '请求超时');
  assert.ok(tvboxHang.counter.count >= 1);

  const siteHang = hangingResponse();
  const siteResult = await executeAiTool(
    'test_tvbox_site',
    { url: `${PUBLIC}/site`, keyword: '测试' },
    createAiToolContext({ io: timeoutIo(siteHang.response) }),
  );
  assert.equal(siteResult.ok, true);
  assert.equal(siteResult.verdict, 'fail');
  const stages = siteResult.stages as Array<{ stage: string; error: string }>;
  assert.equal(stages[0]?.error, '请求超时');
  assert.equal(JSON.stringify(siteResult).includes('slow-canary-body'), false);

  await assertInspectTvboxTimeout();
  await assertLegadoTimeout();
});

test('A22：正常响应与二进制拒绝回归', async () => {
  const okIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () =>
      new Response('<html><title>OK</title>body</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    timeoutMs: 500,
  });
  const ok = await executeAiTool(
    'fetch_raw',
    { url: `${PUBLIC}/ok` },
    createAiToolContext({ io: okIo }),
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 200);
  assert.match(String(ok.content), /<title>OK<\/title>/);

  const binaryIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () =>
      new Response('binary-canary', {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    timeoutMs: 500,
  });
  const binary = await executeAiTool(
    'fetch_raw',
    { url: `${PUBLIC}/bin` },
    createAiToolContext({ io: binaryIo }),
  );
  assert.equal(binary.ok, false);
  assert.equal(binary.error_code, 'binary_content');
  assert.equal(JSON.stringify(binary).includes('binary-canary'), false);
});

/* ------------------------------ C1：A21 最近问题排除探活与信息接口 ------------------------------ */

type IssueSeedRow = {
  createdAt: string;
  kind?: string;
  variant: string;
  method: string;
  status: number;
  path?: string;
  model?: string;
  durationMs?: number;
};

const ISSUE_ROW_NAMES: string[] = [];

function issuePath(variant: string) {
  return `/ai/ai-test${variant === 'info' ? '' : variant}`;
}

function insertIssueRow(db: B5aContext['db'], row: IssueSeedRow) {
  const kind = row.kind ?? 'ai';
  const path = row.path ?? issuePath(row.variant);
  const requestId = `issue-${ISSUE_ROW_NAMES.length}`;
  ISSUE_ROW_NAMES.push(requestId);
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, target_name, slug, variant, method, path, status,
       bytes, duration_ms, model, detail, request_id)
     VALUES (?, ?, 'aggregate', 'AI 聚合', 'ai-test', ?, ?, ?, ?, 0, ?, ?, '{}', ?)`,
  ).run(
    row.createdAt,
    kind,
    row.variant,
    row.method,
    path,
    row.status,
    row.durationMs ?? 0,
    row.model ?? '',
    requestId,
  );
}

function isAiProbeRow(row: IssueSeedRow) {
  return (row.kind ?? 'ai') === 'ai' && row.variant === '/api/hello';
}

function isRecentIssuesExcludedRow(row: IssueSeedRow) {
  if ((row.kind ?? 'ai') !== 'ai') return false;
  if (row.variant === '/api/hello') return true;
  if (row.method !== 'GET' && row.method !== 'HEAD') return false;
  return (
    row.variant === 'info' || row.variant === '/v1/models' || row.variant.startsWith('/v1/models/')
  );
}

function rangeSpanMs(range: string) {
  if (range === '7d') return 7 * 24 * 60 * 60 * 1000;
  if (range === '30d') return 30 * 24 * 60 * 60 * 1000;
  return 24 * 60 * 60 * 1000;
}

function expectedTopErrors(kept: IssueSeedRow[]) {
  const errorRows = kept.filter((row) => row.status >= 400);
  const groups = new Map<
    string,
    {
      kind: string;
      path: string;
      status: number;
      count: number;
      lastAt: string;
      maxDurationMs: number;
    }
  >();
  for (const row of errorRows) {
    const kind = row.kind ?? 'ai';
    const path = row.path ?? issuePath(row.variant);
    const key = `${kind}|${path}|${row.status}`;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        kind,
        path,
        status: row.status,
        count: 1,
        lastAt: row.createdAt,
        maxDurationMs: row.durationMs ?? 0,
      });
      continue;
    }
    existing.count += 1;
    if (row.createdAt > existing.lastAt) existing.lastAt = row.createdAt;
    existing.maxDurationMs = Math.max(existing.maxDurationMs, row.durationMs ?? 0);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

function expectedModels(kept: IssueSeedRow[]) {
  const modelRows = kept.filter((row) => (row.kind ?? 'ai') === 'ai' && row.model);
  return [...new Set(modelRows.map((row) => row.model))].map((model) => {
    const list = modelRows.filter((row) => row.model === model);
    return {
      model,
      total: list.length,
      errors: list.filter((row) => row.status >= 400).length,
      avgDurationMs: list.reduce((sum, row) => sum + (row.durationMs ?? 0), 0) / list.length,
    };
  });
}

function expectedIssues(rows: IssueSeedRow[], range: string, kind: string) {
  const cutoff = new Date(Date.now() - rangeSpanMs(range)).toISOString();
  const kept = rows.filter(
    (row) =>
      row.createdAt >= cutoff &&
      !isRecentIssuesExcludedRow(row) &&
      (!kind || (row.kind ?? 'ai') === kind),
  );
  const total = kept.length;
  const errors = kept.filter((row) => row.status >= 400).length;
  const serverErrors = kept.filter((row) => row.status >= 500).length;
  const avgDurationMs = total
    ? Math.round(kept.reduce((sum, row) => sum + (row.durationMs ?? 0), 0) / total)
    : 0;
  const errorRate = total ? Number(((errors / total) * 100).toFixed(2)) : 0;
  const byKind = [...new Set(kept.map((row) => row.kind ?? 'ai'))]
    .map((entry) => {
      const list = kept.filter((row) => (row.kind ?? 'ai') === entry);
      return {
        kind: entry,
        total: list.length,
        errors: list.filter((row) => row.status >= 400).length,
      };
    })
    .sort((a, b) => b.total - a.total);
  const statusCounts = [...new Set(kept.map((row) => row.status))].map((status) => ({
    status,
    count: kept.filter((row) => row.status === status).length,
  }));
  return {
    total,
    errors,
    serverErrors,
    avgDurationMs,
    errorRate,
    byKind,
    statusCounts,
    topErrors: expectedTopErrors(kept),
    models: expectedModels(kept),
  };
}

function mapByKey<T extends Record<string, unknown>>(items: T[], key: string) {
  return Object.fromEntries(items.map((item) => [String(item[key]), { ...item }]));
}

function issueRow(
  createdAt: string,
  variant: string,
  method: string,
  status: number,
  extra: Partial<IssueSeedRow> = {},
): IssueSeedRow {
  return { createdAt, variant, method, status, ...extra };
}

function buildIssueRows(now: string): IssueSeedRow[] {
  const old7d = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const old30d = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
  const row = (
    variant: string,
    method: string,
    status: number,
    extra: Partial<IssueSeedRow> = {},
  ) => issueRow(now, variant, method, status, extra);
  return [
    row('/api/hello', 'GET', 401, { model: 'excluded-model' }),
    row('/api/hello', 'HEAD', 200, { model: 'excluded-model' }),
    row('info', 'GET', 200, { durationMs: 900 }),
    row('info', 'HEAD', 404, { durationMs: 900 }),
    row('/v1/models', 'GET', 200, { model: 'excluded-model' }),
    row('/v1/models', 'HEAD', 200),
    row('/v1/models/m1', 'GET', 200, { model: 'excluded-model' }),
    row('/v1/models/m1', 'HEAD', 404),
    row('/v1/models', 'POST', 405, { model: 'm1' }),
    row('/v1/modelsX', 'GET', 200, { model: 'm1' }),
    row('info', 'POST', 405, { model: 'm1' }),
    row('/v1/messages', 'POST', 200, { model: 'm1', durationMs: 100 }),
    row('/v1/chat/completions', 'POST', 500, { model: 'm1', durationMs: 300 }),
    row('/v1/chat/completions', 'POST', 400, { model: 'm2', durationMs: 200 }),
    row('/v1/videos/task-1', 'GET', 200, { model: 'm2', durationMs: 50 }),
    row('/v1/videos/task-1/content', 'GET', 200, { model: 'm2', durationMs: 60 }),
    row('/v1/messages/count_tokens', 'POST', 200, { model: 'm3', durationMs: 40 }),
    row('/api/hello', 'GET', 200, { kind: 'subscription' }),
    row('info', 'GET', 500, { kind: 'subscription' }),
    row('/v1/messages', 'POST', 200, { createdAt: old7d, model: 'm-old-7d', durationMs: 10 }),
    row('/v1/messages', 'POST', 200, { createdAt: old30d, model: 'm-old-30d', durationMs: 10 }),
  ];
}

function assertIssueTopErrorNoise(topErrors: Array<Record<string, unknown>>, kind: string) {
  assert.equal(
    topErrors.some((item) => String(item.path).endsWith('/api/hello')),
    false,
    'topErrors 不得包含探活行',
  );
  assert.equal(
    topErrors.some((item) => String(item.path).includes('/v1/models/')),
    false,
    'topErrors 不得包含 /v1/models 单模型信息行',
  );
  if (kind !== 'subscription') {
    assert.equal(
      topErrors.some(
        (item) => String(item.path).endsWith('/v1/models') && Number(item.status) === 405,
      ),
      true,
      'POST /v1/models 405 非信息噪声，保留在 topErrors',
    );
  }
}

function assertIssueDetails(
  result: Record<string, unknown>,
  expected: ReturnType<typeof expectedIssues>,
  label: string,
  kind: string,
) {
  assert.equal(result.errorRate, expected.errorRate, `${label} errorRate`);
  assert.equal(result.avgDurationMs, expected.avgDurationMs, `${label} avg`);
  assert.deepEqual(
    mapByKey(result.byKind as Array<Record<string, unknown>>, 'kind'),
    mapByKey(expected.byKind as unknown as Array<Record<string, unknown>>, 'kind'),
    `${label} byKind`,
  );
  assert.deepEqual(
    mapByKey(result.statusCounts as Array<Record<string, unknown>>, 'status'),
    mapByKey(expected.statusCounts as unknown as Array<Record<string, unknown>>, 'status'),
    `${label} statusCounts`,
  );
  assert.deepEqual(
    mapByKey(result.models as Array<Record<string, unknown>>, 'model'),
    mapByKey(expected.models as unknown as Array<Record<string, unknown>>, 'model'),
    `${label} models`,
  );
  const topErrors = result.topErrors as Array<Record<string, unknown>>;
  assert.deepEqual(
    mapByKey(
      topErrors.map((item) => ({
        ...item,
        groupKey: `${item.kind}|${item.path}|${item.status}`,
      })),
      'groupKey',
    ),
    mapByKey(
      expected.topErrors.map((item) => ({
        ...item,
        groupKey: `${item.kind}|${item.path}|${item.status}`,
      })),
      'groupKey',
    ),
    `${label} topErrors`,
  );
  assertIssueTopErrorNoise(topErrors, kind);
}

async function assertIssueRanges(toolData: unknown, rows: IssueSeedRow[]) {
  for (const range of ['24h', '7d', '30d']) {
    for (const kind of ['', 'ai', 'subscription']) {
      const result = await executeAiTool(
        'get_recent_issues',
        { range, ...(kind ? { kind } : {}) },
        createAiToolContext({ data: toolData }),
      );
      const expected = expectedIssues(rows, range, kind);
      const label = `${range}/${kind}`;
      assert.equal(result.ok, true, label);
      assert.equal(result.total, expected.total, `${label} total`);
      assert.equal(result.errors, expected.errors, `${label} errors`);
      assert.equal(result.serverErrors, expected.serverErrors, `${label} serverErrors`);
      assertIssueDetails(result, expected, label, kind);
      if (kind === '') {
        const notice = String(result.notice);
        assert.match(notice, /\/api\/hello/);
        assert.match(notice, /\/v1\/models/);
        assert.match(notice, /流量统计与 AI 消耗统计仍只排除 \/api\/hello/);
        assert.match(notice, /\/v1\/models 等请求仍计为请求/);
        assert.match(notice, /IP、User-Agent 或请求内容/);
      }
    }
  }
}

async function assertStatsAgreement(
  context: B5aContext & { app: AppWithInject },
  cookie: string,
  rows: IssueSeedRow[],
) {
  const trafficRes = await context.app.inject({
    method: 'GET',
    url: '/api/v1/stats/traffic?range=30d',
    headers: { cookie },
  });
  assert.equal(trafficRes.statusCode, 200, trafficRes.payload);
  const traffic = JSON.parse(trafficRes.payload).data;
  // 流量统计与 AI 消耗统计只排除 AI /api/hello 探活；网关信息与 /v1/models GET/HEAD 仍计入。
  const keptAll = rows.filter((row) => !isAiProbeRow(row));
  const keptAi = keptAll.filter((row) => (row.kind ?? 'ai') === 'ai');
  assert.equal(traffic.totals.requests, keptAll.length);
  assert.equal(traffic.totals.errors, keptAll.filter((row) => row.status >= 400).length);
  assert.equal(traffic.totals.aiRequests, keptAi.length);
  assert.equal(traffic.ai.requests, keptAi.length);
  assert.equal(traffic.ai.errors, keptAi.filter((row) => row.status >= 400).length);
  assert.equal(
    traffic.kinds.find((item: { kind: string }) => item.kind === 'ai').requests,
    keptAi.length,
  );
  const trafficModels = traffic.ai.models as Array<{ model: string; requests: number }>;
  // /v1/models 与 /v1/models/m1 的 GET/HEAD 信息行仍计入 AI 消耗统计（GET 两行带 excluded-model）。
  assert.equal(
    trafficModels.find((item) => item.model === 'excluded-model')?.requests,
    2,
    'AI 消耗统计仍计入 /v1/models GET 信息行',
  );
  assert.equal(
    trafficModels.some((item) => item.model === 'm1'),
    true,
  );
  const excludedCount = Number(
    (
      context.db
        .prepare(
          "SELECT COUNT(*) AS n FROM access_logs WHERE kind = 'ai' AND variant = '/api/hello'",
        )
        .get() as { n: number }
    ).n,
  );
  assert.ok(excludedCount > 0, '仅 /api/hello 探活被统计排除，访问日志原行仍保留');
}

test('A21：get_recent_issues 排除探活与信息接口；流量/AI 统计仅排除探活并计入 /v1/models', async (t) => {
  const context = await (createB5aApp as CreateB5aAppSeam)({ withAdmin: false });
  t.after(() => closeB5a(context));
  const { cookie } = await setupAdmin(context.app);
  context.db.prepare('DELETE FROM access_logs').run();
  const rows = buildIssueRows(new Date(Date.now() - 60_000).toISOString());
  for (const row of rows) insertIssueRow(context.db, row);
  const toolData = createB5aToolData({
    db: context.db,
    runtime: { lookupResource: () => null, firstEnabledKey: () => null },
  });
  await assertIssueRanges(toolData, rows);
  await assertStatsAgreement(context, cookie, rows);
});

test('A21：空日志下 get_recent_issues 返回稳定零值', async (t) => {
  const context = await (createB5aApp as CreateB5aAppSeam)({ withAdmin: false });
  t.after(() => closeB5a(context));
  const toolData = createB5aToolData({
    db: context.db,
    runtime: { lookupResource: () => null, firstEnabledKey: () => null },
  });
  const result = await executeAiTool(
    'get_recent_issues',
    { range: '30d' },
    createAiToolContext({ data: toolData }),
  );
  assert.equal(result.ok, true);
  assert.equal(result.total, 0);
  assert.equal(result.errors, 0);
  assert.equal(result.serverErrors, 0);
  assert.equal(result.errorRate, 0);
  assert.equal(result.avgDurationMs, 0);
  assert.deepEqual(result.byKind, []);
  assert.deepEqual(result.statusCounts, []);
  assert.deepEqual(result.topErrors, []);
  assert.deepEqual(result.models, []);
});

/* ------------------------------ C1：A23 list_tvbox_resources ------------------------------ */

function seedTvboxResourceRow(
  db: B5aContext['db'],
  options: {
    index: number;
    kind?: string;
    mergedInto?: number | null;
    enabled?: number;
    updatedAt?: string;
  },
) {
  const kind = options.kind ?? 'tvbox_json';
  const content = JSON.stringify({
    sites: [
      {
        key: `site${options.index}`,
        name: `Site ${options.index}`,
        type: 0,
        api: `https://example.test/${options.index}`,
      },
    ],
    lives: [{ name: `Live ${options.index}`, url: `https://example.test/live/${options.index}` }],
  });
  const updatedAt = options.updatedAt ?? new Date(Date.now() - options.index * 1000).toISOString();
  return Number(
    db
      .prepare(
        `INSERT INTO resources
          (slug, name, kind, content, enabled, revision, created_at, updated_at, merged_into)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        `tvbox-${kind}-${options.index}`,
        `TVBox ${options.index}`,
        kind,
        content,
        options.enabled ?? 1,
        updatedAt,
        updatedAt,
        options.mergedInto ?? null,
      ).lastInsertRowid,
  );
}

function tvboxToolContext(context: B5aContext) {
  const toolData = createB5aToolData({
    db: context.db,
    runtime: { lookupResource: () => null, firstEnabledKey: () => null },
  });
  return createAiToolContext({ data: toolData });
}

test('A23：list_tvbox_resources 空结果与恰 30 条', async (t) => {
  const context = await (createB5aApp as CreateB5aAppSeam)({ withAdmin: false });
  t.after(() => closeB5a(context));
  const ctx = tvboxToolContext(context);

  const empty = await executeAiTool('list_tvbox_resources', {}, ctx);
  assert.equal(empty.ok, true);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.resources, []);
  assert.equal(empty.truncated, false);
  assert.equal(empty.currentResourceId, null);

  for (let index = 0; index < 30; index += 1) {
    seedTvboxResourceRow(context.db, { index, enabled: index % 2 ? 0 : 1 });
  }
  const exact = await executeAiTool('list_tvbox_resources', {}, ctx);
  assert.equal(exact.ok, true);
  assert.equal(exact.total, 30);
  assert.equal((exact.resources as unknown[]).length, 30);
  assert.equal(exact.truncated, false);
  assert.equal(String(exact.notice).includes('仅返回前 30 条'), false);
  const first = (exact.resources as Array<Record<string, unknown>>)[0];
  assert.ok(first, '返回资源项');
  assert.equal(typeof first.id, 'number');
  assert.equal(typeof first.name, 'string');
  assert.equal(typeof first.slug, 'string');
  assert.equal(typeof first.enabled, 'boolean');
  assert.equal(first.revision, 1);
  assert.equal(typeof first.updatedAt, 'string');
  assert.notEqual(first.updatedAt, '', 'updatedAt 不得丢失');
  assert.equal(typeof first.contentBytes, 'number');
  assert.ok(first.tvbox, '保留 tvbox 统计');
});

test('A23：list_tvbox_resources 31 条截断、归档与其他 kind 混合且与 list_resources 一致', async (t) => {
  const context = await (createB5aApp as CreateB5aAppSeam)({ withAdmin: false });
  t.after(() => closeB5a(context));
  const ctx = tvboxToolContext(context);
  const ids: number[] = [];
  for (let index = 0; index < 30; index += 1) {
    ids.push(seedTvboxResourceRow(context.db, { index }));
  }
  const extraId = seedTvboxResourceRow(context.db, {
    index: 30,
    updatedAt: new Date().toISOString(),
  });
  const archivedId = seedTvboxResourceRow(context.db, { index: 31, mergedInto: ids[0] });
  seedTvboxResourceRow(context.db, { index: 32, kind: 'rules' });
  seedTvboxResourceRow(context.db, { index: 33, kind: 'ai_model' });
  const mixed = await executeAiTool('list_tvbox_resources', {}, ctx);
  assert.equal(mixed.ok, true);
  assert.equal(mixed.total, 31, '归档行与其他 kind 不计入 total');
  assert.equal((mixed.resources as unknown[]).length, 30, '最多返回 30 条');
  assert.equal(mixed.truncated, true);
  assert.match(String(mixed.notice), /仅返回前 30 条/);
  assert.match(String(mixed.notice), /不要凭名称猜测目标/);
  const items = mixed.resources as Array<Record<string, unknown>>;
  assert.equal(
    items.some((item) => item.id === extraId),
    true,
  );
  assert.equal(
    items.some((item) => item.id === archivedId),
    false,
  );

  const listResources = await executeAiTool('list_resources', { kind: 'tvbox_json' }, ctx);
  assert.equal(listResources.ok, true);
  assert.equal(listResources.total, mixed.total);
  assert.equal((listResources.resources as unknown[]).length, 30);
  assert.equal(listResources.truncated, true);

  context.db.prepare("DELETE FROM resources WHERE kind = 'tvbox_json'").run();
  const cleared = await executeAiTool('list_tvbox_resources', {}, ctx);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.total, 0);
  assert.deepEqual(cleared.resources, []);
  assert.equal(cleared.truncated, false);
});
