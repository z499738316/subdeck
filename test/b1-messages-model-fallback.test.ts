/*
 * AC-06 B1 messages 模型名兜底与 chat 同口径（批 2）：
 * - 兜底路径（hitModel 为空）生产不可达（target.mapping 经 normalizeTarget trim 后
 *   恒非空，且保存时 mapping-missing 直接报错），只能注入 seam：通过 module
 *   registerHooks 的 load hook 把 dist failover.js 的 requestWithFailover 导出
 *   改写为进程级可变转发（globalThis.__B1_FAILOVER_IMPL，仅本测试进程的 seam）。
 * - 不用 node:test 的 mock.module：Node 26 需要 --experimental-test-module-mocks，
 *   `npm test`（run-backend-tests.ts）不带该 flag，mock.module 会 TypeError。
 * - 断言：非流式响应体与流式帧回填的 model、用量记录的 model 均为请求体 model
 *   原值（与 chat 完全一致）；upstreamModel 不变；非字符串/缺失按空串口径；
 *   含引号/控制字符/超长 model 响应仍为合法 JSON/SSE；正常路径（hitModel 非空）
 *   回填命中条目对外名，行为不变（回归）。
 * - load hook 必须在 import 被测模块之前注册；dist loader 的 resolve hook 已把
 *   src/** 映射到 dist/src/**，本 hook 按 URL 拦截 dist failover 模块。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

process.env.VM_ENABLED = '0';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const FAILOVER_DIST_URL = `file://${path.join(REPO_ROOT, 'dist/src/modules/ai-gateway/routing/failover.js')}`;
const REWRITE_FROM = 'export async function requestWithFailover(';
const REWRITE_TO =
  'export async function requestWithFailover(' +
  'a, b = {}){ if (globalThis.__B1_FAILOVER_IMPL) return globalThis.__B1_FAILOVER_IMPL(a, b); return __requestWithFailoverOrig(a, b); }' +
  'async function __requestWithFailoverOrig(';
const ORIGINAL_MARKER = Symbol.for('subdeck.b1-hit-model-seam');

// 幂等注册 load hook：只拦截 dist failover 模块；其余 URL 原样透传。
// LoadFnOutput.format 在 node:module 类型里必填且非空；返回值按该契约断言（运行期 dist 文件必有 format）。
type LoadResult = { format?: string | null; source?: unknown };
if (!(globalThis as Record<symbol, unknown>)[ORIGINAL_MARKER]) {
  module.registerHooks({
    load(
      url: string,
      context: object,
      nextLoad: (u: string, c: object) => LoadResult,
    ): { format: string; source?: string | Uint8Array } {
      if (url !== FAILOVER_DIST_URL) {
        // node:module 的 LoadFnOutput.format 类型必填，但运行期 nextLoad 结果可能缺省
        // （CJS/内建分支）；按 hook 契约原样透传，仅在类型层收窄。
        return nextLoad(url, context) as { format: string; source?: string | Uint8Array };
      }
      const result = nextLoad(url, context);
      // source 可能是字符串/Uint8Array/格式化对象（V8 compile cache）；统一读文本。
      let text: string | null = null;
      if (typeof result.source === 'string') text = result.source;
      else if (result.source instanceof Uint8Array)
        text = Buffer.from(result.source).toString('utf8');
      else if (result.source && typeof result.source === 'object') {
        const shaped = result.source as { toString?: () => string };
        const printed = String(result.source);
        if (printed.includes(REWRITE_FROM)) text = printed;
        else if (typeof shaped.toString === 'function' && printed !== '[object Object]') {
          text = printed;
        }
      }
      const format = typeof result.format === 'string' ? result.format : 'module-commonjs';
      if (text && text.includes(REWRITE_FROM)) {
        return { format, source: text.split(REWRITE_FROM).join(REWRITE_TO) };
      }
      // 兜底：直接从磁盘读 dist 文本替换（hook 链上游可能给非文本 source）。
      const from = FAILOVER_DIST_URL.slice('file://'.length);
      const onDisk = fs.readFileSync(from, 'utf8');
      if (onDisk.includes(REWRITE_FROM)) {
        return { format, source: onDisk.split(REWRITE_FROM).join(REWRITE_TO) };
      }
      return { format, source: result.source as string | Uint8Array | undefined };
    },
  });
  Object.defineProperty(globalThis, ORIGINAL_MARKER, {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
}

type FailoverCall = { aggregate: unknown; options: Record<string, unknown> };
type FakeOutcome = {
  response: Response;
  resource: { ai: { model?: string; baseUrl?: string; protocol?: string } };
  apiKey?: string | null;
  endpoint: { path: string; method?: string; type?: string };
  wire: string;
  model: string;
  upstreamModel: string;
};

const failoverCalls: FailoverCall[] = [];
let nextOutcome: FakeOutcome | null = null;

const SEAM_KEY = '__B1_FAILOVER_IMPL' as const;

function setFailoverSeam(): void {
  (globalThis as Record<string, unknown>)[SEAM_KEY] = (
    aggregate: unknown,
    options: Record<string, unknown> = {},
  ) => {
    failoverCalls.push({ aggregate, options });
    if (!nextOutcome) throw new TypeError('测试未设置 nextOutcome');
    return nextOutcome;
  };
}

setFailoverSeam();

// hook 注册完成后才 import 被测模块（dist loader 已由 --import 注册 resolve）。
const { handleMessagesRequest } = await import('../src/modules/ai-gateway/handlers/messages.js');
const { handleChatCompletionsRequest } = await import('../src/modules/ai-gateway/handlers/chat.js');

type ResRecord = {
  status?: number;
  headers: Record<string, string>;
  body: string;
  ended: boolean;
};

// fakeRes 的 finish 监听器注册表（测试内所有 fakeRes 共用，按事件名归档）。
const recordListeners = new Map<string, Array<() => void>>();

/** 响应状态 getter：Node http.ServerResponse 的只读面（供 stream/nonstream 回写层判定）。 */
function resGetters(record: ResRecord) {
  return {
    get status() {
      return record.status;
    },
    get headers() {
      return record.headers;
    },
    get body() {
      return record.body;
    },
    get ended() {
      return record.ended;
    },
    get writableEnded() {
      return record.ended;
    },
    get writableFinished() {
      return record.ended;
    },
    get destroyed() {
      return false;
    },
    get headersSent() {
      return record.status !== undefined;
    },
  };
}

type FakeRes = ResRecord & {
  writeHead(status: number, headers: Record<string, string>): unknown;
  write(text: string): boolean;
  end(chunk?: string): unknown;
  on(event: string, fn: () => void): unknown;
  off(event: string, fn: () => void): unknown;
};

function fakeRes(): FakeRes {
  const record: ResRecord = { headers: {}, body: '', ended: false };
  // getter 必须以访问器属性挂在实例上（spread 会求值成快照）；方法随后 Object.assign 挂载。
  const res = resGetters(record) as unknown as Record<string, unknown>;
  return Object.assign(res, {
    writeHead(status: number, headers: Record<string, string>) {
      record.status = status;
      Object.assign(record.headers, headers);
      return res;
    },
    write(text: string) {
      record.body += text;
      return true;
    },
    end(chunk?: string) {
      if (chunk) record.body += chunk;
      record.ended = true;
      for (const fn of recordListeners.get('finish') || []) fn();
      return res;
    },
    on(event: string, fn: () => void) {
      const list = recordListeners.get(event) || [];
      list.push(fn);
      recordListeners.set(event, list);
      return res;
    },
    off(event: string, fn: () => void) {
      recordListeners.set(
        event,
        (recordListeners.get(event) || []).filter((item) => item !== fn),
      );
      return res;
    },
    flushHeaders() {},
  }) as never;
}

type UsageRow = {
  model?: string;
  upstreamModel?: string;
  inputTokens?: number;
  outputTokens?: number;
  detail?: Record<string, unknown>;
};

/** 真实上游 Response：handler 共用真实 stream/nonstream 回写实现。 */
function outcomeFixture(overrides: Partial<FakeOutcome> = {}): FakeOutcome {
  const upstreamBody = JSON.stringify({
    id: 'msg_up',
    type: 'message',
    role: 'assistant',
    model: 'upstream-raw',
    content: [{ type: 'text', text: 'ok' }],
    usage: { input_tokens: 4, output_tokens: 3 },
  });
  return {
    response: new Response(upstreamBody, { status: 200 }),
    resource: {
      ai: {
        model: 'resource-legacy-model',
        baseUrl: 'https://upstream.test/v1',
        protocol: 'anthropic',
      },
    },
    apiKey: null,
    endpoint: { path: '/v1/messages', method: 'POST', type: 'anthropic' },
    wire: 'anthropic',
    model: 'hit-name',
    upstreamModel: 'upstream-raw',
    ...overrides,
  };
}

function messagesBody(model: unknown, extra: Record<string, unknown> = {}) {
  return {
    model,
    max_tokens: 16,
    stream: false,
    messages: [{ role: 'user', content: 'hi' }],
    ...extra,
  };
}

test.afterEach(() => {
  nextOutcome = null;
  failoverCalls.length = 0;
});

test('兜底路径：hitModel 为空时非流式响应体/用量 model = 请求体原值', async () => {
  nextOutcome = outcomeFixture({ model: '' });
  const res = fakeRes();
  const usages: UsageRow[] = [];
  await handleMessagesRequest({
    res: res as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody('client-name') as never,
    onUsage: (usage: unknown) => usages.push(usage as UsageRow),
  });
  assert.ok(res.ended, '响应已结束');
  const payload = JSON.parse(res.body) as { model?: string };
  assert.equal(payload.model, 'client-name', '响应体回填请求体 model 原值（与 chat 同口径）');
  const usage = usages[0];
  assert.ok(usage, 'onUsage 被调用');
  assert.equal(usage.model, 'client-name', '用量记录 model = 请求体原值');
  assert.equal(usage.upstreamModel, 'upstream-raw', 'upstreamModel 不变');
});

test('兜底路径：流式帧 message_start 回填请求体原值且响应为合法 SSE', async () => {
  const sse = [
    'event: message_start',
    'data: {"type":"message_start","message":{"model":"upstream-raw","usage":{"input_tokens":2}}}',
    '',
    'event: content_block_delta',
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
    '',
    'event: message_stop',
    '',
    '',
  ].join('\n');
  nextOutcome = outcomeFixture({
    model: '',
    response: new Response(sse, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    }),
  });
  const res = fakeRes();
  const usages: UsageRow[] = [];
  await handleMessagesRequest({
    res: res as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody('stream-name', { stream: true }) as never,
    onUsage: (usage: unknown) => usages.push(usage as UsageRow),
  });
  const startLine = res.body
    .split('\n')
    .find((line) => line.startsWith('data:') && line.includes('message_start'));
  assert.ok(startLine, 'message_start 帧存在');
  const frame = JSON.parse(startLine.slice(5)) as { message?: { model?: string } };
  assert.equal(frame.message?.model, 'stream-name', '流式帧回填请求体原值');
  assert.match(res.body, /event: message_stop/, '帧结构完整未被拆分');
  assert.equal(usages[0]?.model, 'stream-name', '用量记录 model = 请求体原值');
  assert.equal(usages[0]?.upstreamModel, 'upstream-raw', 'upstreamModel 不变');
  // 上游帧原文里的 model 仍是 upstream-raw（回填只在 message_start 处理层）。
  assert.ok(sse.includes('"model":"upstream-raw"'));
});

test('兜底路径：请求体 model 非字符串/缺失按空串口径（入站校验先行，与 chat 一致）', async () => {
  nextOutcome = outcomeFixture({ model: '' });
  const res1 = fakeRes();
  await handleMessagesRequest({
    res: res1 as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody(42) as never,
  });
  assert.equal(res1.status, 400, 'model 非字符串 → 入站校验拒绝（兜底空串口径与 chat 相同）');
  const res2 = fakeRes();
  await handleMessagesRequest({
    res: res2 as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody(undefined) as never,
  });
  assert.equal(res2.status, 400, 'model 缺失 → 入站校验拒绝');
});

test('特殊 model 值：引号/控制字符/超长值响应为合法 JSON，回填不 trim/不归一', async () => {
  const weird = '"quoted" weirdmodel';
  nextOutcome = outcomeFixture({ model: '' });
  const res = fakeRes();
  const usages: UsageRow[] = [];
  await handleMessagesRequest({
    res: res as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody(weird) as never,
    onUsage: (usage: unknown) => usages.push(usage as UsageRow),
  });
  assert.doesNotThrow(() => JSON.parse(res.body), '响应为合法 JSON');
  const payload = JSON.parse(res.body) as { model?: string };
  assert.equal(payload.model, weird, '引号/空格原值回填（不做 trim/归一）');
  assert.equal(usages[0]?.model, weird);

  // Response.body 是一次性流：每个场景都要新建 outcome（不能复用已消费的 Response）。
  const long = 'm'.repeat(300);
  nextOutcome = outcomeFixture({ model: '' });
  const resLong = fakeRes();
  await handleMessagesRequest({
    res: resLong as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody(long) as never,
  });
  assert.doesNotThrow(() => JSON.parse(resLong.body), '超长 model 响应仍为合法 JSON');
  const longPayload = JSON.parse(resLong.body) as { model?: string };
  assert.equal(longPayload.model, long, '响应体回填不截断（截断只发生在日志列）');

  // 控制字符：JSON 序列化转义后仍合法；兜底口径原值回填。
  const ctrl = 'a\u0001b';
  nextOutcome = outcomeFixture({ model: '' });
  const resCtrl = fakeRes();
  await handleMessagesRequest({
    res: resCtrl as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody(ctrl) as never,
  });
  assert.doesNotThrow(() => JSON.parse(resCtrl.body), '控制字符 model 响应为合法 JSON');
  const ctrlPayload = JSON.parse(resCtrl.body) as { model?: string };
  assert.equal(ctrlPayload.model, ctrl, '控制字符 model 原值回填');
});

test('同一场景 chat 端点兜底回填值相同（既有行为平行断言）', async () => {
  nextOutcome = outcomeFixture({
    model: '',
    wire: 'openai',
    resource: {
      ai: {
        model: 'resource-legacy-model',
        baseUrl: 'https://upstream.test/v1',
        protocol: 'openai',
      },
    },
    endpoint: { path: '/v1/chat/completions', method: 'POST', type: 'openai' },
    response: new Response(
      JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        model: 'upstream-raw',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
      { status: 200 },
    ),
  });
  const res = fakeRes();
  const usages: UsageRow[] = [];
  await handleChatCompletionsRequest({
    res: res as never,
    aggregate: { id: 1, slug: 'agg' },
    body: {
      model: 'client-name',
      stream: false,
      messages: [{ role: 'user', content: 'hi' }],
    } as never,
    onUsage: (usage: unknown) => usages.push(usage as UsageRow),
  });
  assert.ok(res.ended, 'chat 响应已结束');
  const payload = JSON.parse(res.body) as { model?: string };
  assert.equal(payload.model, 'client-name', 'chat 兜底回填请求体原值（与 messages 一致）');
  assert.equal(usages[0]?.model, 'client-name', 'chat 用量记录同口径');
  assert.equal(usages[0]?.upstreamModel, 'upstream-raw', 'chat upstreamModel 不变');
});

test('正常路径回归：hitModel 非空时回填命中条目对外名，行为不变', async () => {
  nextOutcome = outcomeFixture({ model: 'hit-name' });
  const res = fakeRes();
  const usages: UsageRow[] = [];
  await handleMessagesRequest({
    res: res as never,
    aggregate: { id: 1, slug: 'agg' },
    body: messagesBody('claude-test') as never,
    onUsage: (usage: unknown) => usages.push(usage as UsageRow),
  });
  const payload = JSON.parse(res.body) as { model?: string };
  assert.equal(payload.model, 'hit-name', '正常路径回填命中条目对外名（seam 值）');
  assert.equal(usages[0]?.model, 'hit-name');
  assert.equal(usages[0]?.upstreamModel, 'upstream-raw');
});
