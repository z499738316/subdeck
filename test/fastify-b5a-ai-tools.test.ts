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
import { createAiToolContext, executeAiTool } from '../src/modules/ai-tools/core.js';
import { createToolIo } from '../src/modules/ai-tools/io.js';
import { clearWebSearchCache } from '../src/modules/ai-tools/tools/fetch.js';
import { fetchStageText } from '../src/modules/ai-tools/tools/check/tvbox-site.js';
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

test('B5a-AC-09：searxng/tvbox 体检读取超限固定错误', async () => {
  clearWebSearchCache();
  const huge = hugeStreamResponse();
  const searchIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => huge.response,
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
  const search = await executeAiTool(
    'web_search',
    { query: 'large' },
    createAiToolContext({ io: searchIo, data }),
  );
  assert.equal(search.ok, false);
  assert.equal(search.error_code, 'upstream_error');
  assert.ok(search.error, '缺少错误文案');
  assert.match(search.error, /源内容超过 4 MB/);

  const tvboxIo = createToolIo({
    assertSafeUrl: async (value: string) => new URL(value),
    fetch: async () => hugeStreamResponse().response,
  });
  const stage = await fetchStageText(`${PUBLIC}/tvbox`, { io: tvboxIo });
  assert.equal(stage.ok, false);
  assert.ok(stage.error, '缺少错误文案');
  assert.match(stage.error, /源内容超过 4 MB/);
});
