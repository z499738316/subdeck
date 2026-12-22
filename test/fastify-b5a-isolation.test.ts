import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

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
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withSecretKey?: boolean;
  fetchImpl?: typeof fetch;
  crypto?: unknown;
  seed?: (env: B5aSeedEnv) => void;
};
type SeedResourceOptions = {
  slug?: string;
  model?: string;
  mappings?: string[];
  type?: string;
  protocol?: string;
  endpoints?: Array<{ name: string; type: string; path: string; method: string }>;
  baseUrl?: string;
};
type SeedUpstreamKeyOptions = { key?: string };
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  mapping: string;
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  targets?: TargetSeed[];
};
type VideoRuntime = {
  signVideoId: (
    resourceId: number,
    upstreamId: string,
    issuedAt?: number,
    rowIndex?: number | null,
    mapping?: string,
  ) => Promise<string>;
  verifyVideoId: (token: string, aggregate: unknown) => Promise<unknown>;
};

// 批次 10j：模块级夹具在 createB5aApp 装配；访问器给出非空视图（未启动即失败）。
// 批次 10j：模块级夹具在 createB5aApp 装配；访问器给出非空视图（未启动即失败）。
// app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

// 批次 10j：单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Context['db'], sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function chatTarget(resourceId: number, model: string, mapping: string): TargetSeed {
  return { resourceId, model, mapping, type: 'chat', priority: 10, weight: 10 };
}

function seedIsoWorld({ db, key }: B5aSeedEnv) {
  const resourceId = seedAiResource(db, {
    slug: 'iso-res',
    baseUrl: 'http://127.0.0.1:1',
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, resourceId);
  seedAiAggregate(db, {
    slug: 'iso-agg',
    token: 'iso-token',
    targets: [chatTarget(resourceId, 'claude-test', 'claude-test')],
  } as SeedAggregateOptions);
}

function seedNokeyWorld(db: B5aContext['db']) {
  const resourceId = seedAiResource(db, { slug: 'nokey-res' } as SeedResourceOptions);
  const videoId = seedAiResource(db, {
    slug: 'video-res',
    model: 'video-model',
    mappings: ['video-model'],
    type: 'video',
    protocol: 'openai',
    endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
  } as SeedResourceOptions);
  seedAiAggregate(db, {
    slug: 'nokey-agg',
    token: 'nokey-token',
    targets: [chatTarget(resourceId, 'claude-test', 'claude-test')],
  } as SeedAggregateOptions);
  seedAiAggregate(db, {
    slug: 'video-agg',
    token: 'video-token',
    targets: [
      {
        resourceId: videoId,
        model: 'video-model',
        mapping: 'video-model',
        type: 'video',
        priority: 10,
        weight: 10,
      },
    ],
  } as SeedAggregateOptions);
}

function seedLeakWorld({ db, key }: B5aSeedEnv) {
  const resourceId = seedAiResource(db, {
    slug: 'leak-res',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:9/v1',
    model: 'up-secret-model',
    mappings: ['public-model'],
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, resourceId, { key: 'sk-super-secret' } as SeedUpstreamKeyOptions);
  seedAiAggregate(db, {
    slug: 'leak-agg',
    token: 'leak-token',
    targets: [chatTarget(resourceId, 'up-secret-model', 'public-model')],
  } as SeedAggregateOptions);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 批次 6a：8 个 b5a 源入口已迁 .ts（composition 与 http 路由仍为 .js，不在本批范围）。
const ENTRY_POINTS = [
  'src/modules/b5a/gateway/runtime.ts',
  'src/modules/b5a/gateway/dispatch.ts',
  'src/modules/b5a/gateway/dispatch-routes.ts',
  'src/modules/b5a/gateway/plugin.ts',
  'src/modules/b5a/gateway/access-log.ts',
  'src/modules/b5a/gateway/body.ts',
  'src/modules/b5a/ai-chat/service.ts',
  'src/modules/b5a/ai-chat/tool-data.ts',
  'src/composition/b5a-services.ts',
  // 批次 7c：b5a 路由入口迁 .ts；stale .js 会被 reachableFiles 静默跳过，下方显式断言。
  'src/http/fastify/routes/b5a-ai-chat-routes.ts',
];

const FORBIDDEN_EXACT = new Set([
  'src/db.js',
  'src/infra/crypto.js',
  'src/settings.js',
  'src/logs.js',
  'src/notifications.js',
  'src/modules/ai-gateway/public/dispatch.js',
  'src/modules/ai-gateway/service.js',
  'src/modules/ai-gateway/upstream-keys.js',
  'src/modules/ai-gateway/models.js',
  'src/modules/ai-gateway/alerts.js',
  'src/modules/ai-gateway/usage/budget.js',
  'src/modules/ai-gateway/usage/counters.js',
  'src/modules/ai-gateway/usage/report.js',
  'src/modules/ai-gateway/providers/video.js',
  'src/modules/ai-gateway/legacy-runtime.js',
  'src/modules/ai-gateway/legacy-bindings.js',
  'src/modules/ai-tools/legacy-data.js',
  'src/modules/ai-tools/service.js',
  'src/modules/ai-assistant/service.js',
  'src/modules/ai-assistant/upstream.js',
]);

const FORBIDDEN_PREFIXES = [
  'src/db/',
  'src/modules/ai-gateway/public/dispatch',
  'src/modules/substore/core/',
  'src/modules/logs/core/',
  'src/modules/logs/queries/',
];

const IMPORT_PATTERN =
  /(?:from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"])/g;

function resolveImport(fromFile: string, specifier: string) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  // 全量 TS 迁移期：`./x.js` 说明符必须能解析到磁盘上的同路径 `.ts`（批次 4b），
  // 否则 logs/profile rename 后会静默从可达集合消失、forbidden-prefix 检查失效。
  const stripped = base.replace(/\.(js|mjs|cjs)$/, '');
  for (const candidate of [
    base,
    `${base}.js`,
    `${base}.ts`,
    `${stripped}.ts`,
    path.join(base, 'index.js'),
    path.join(base, 'index.ts'),
  ]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 继续候选 */
    }
  }
  return null;
}

function reachableFiles() {
  const seen = new Set<string>();
  const stack = ENTRY_POINTS.map((rel) => path.join(ROOT, rel));
  while (stack.length) {
    const file = stack.pop();
    assert.ok(file, '入口栈为空');
    if (seen.has(file)) continue;
    seen.add(file);
    let source;
    try {
      source = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const match of source.matchAll(IMPORT_PATTERN)) {
      const target = resolveImport(file, match[1] || match[2] || match[3]);
      if (target) stack.push(target);
    }
  }
  return [...seen].map((file) => path.relative(ROOT, file).split(path.sep).join('/'));
}

test('B5a-AC-09：B5a 可达模块不 import 旧 db/crypto/settings/logs/通知/旧门面', () => {
  const files = reachableFiles();
  assert.ok(files.length > 40, `可达文件过少：${files.length}`);
  // 批次 7c：入口必须真实存在且为 .ts，旧 .js 不得残留（防 stale 入口静默截断）。
  const entry = 'src/http/fastify/routes/b5a-ai-chat-routes.ts';
  assert.ok(files.includes(entry), `${entry} 必须进入 B5a 可达集合`);
  assert.equal(
    fs.existsSync(path.join(ROOT, 'src/http/fastify/routes/b5a-ai-chat-routes.js')),
    false,
    'b5a-ai-chat-routes.js 必须不存在（批次 7c 迁 .ts）',
  );
  const violations = files.filter(
    (file) =>
      FORBIDDEN_EXACT.has(file) || FORBIDDEN_PREFIXES.some((prefix) => file.startsWith(prefix)),
  );
  assert.deepEqual(violations, []);
});

test('B5a-AC-09：双实例状态/用量/访问日志隔离', async (t) => {
  const a = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: async () => {
      throw new Error('no upstream');
    },
    seed: seedIsoWorld,
  });
  const b = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: async () => {
      throw new Error('no upstream');
    },
    seed: seedIsoWorld,
  });
  t.after(async () => {
    await closeB5a(a);
    await closeB5a(b);
  });
  assert.notEqual(requireServices(a).b5a.runtime.state, requireServices(b).b5a.runtime.state);
  assert.notEqual(requireServices(a).b5a.runtime, requireServices(b).b5a.runtime);

  const release1 = requireServices(a).b5a.runtime.state.acquireAsrCapacity(25 * 1024 * 1024);
  const release2 = requireServices(a).b5a.runtime.state.acquireAsrCapacity(25 * 1024 * 1024);
  assert.ok(release1 && release2);
  assert.equal(requireServices(a).b5a.runtime.state.acquireAsrCapacity(), null);
  assert.ok(requireServices(b).b5a.runtime.state.acquireAsrCapacity());
  release1();
  release2();

  const hello = await a.app.inject({
    method: 'GET',
    url: '/ai/iso-agg/api/hello',
    headers: { 'x-api-key': 'iso-token' },
  });
  assert.equal(hello.statusCode, 200);
  flushAppAccessLogs(a.app);
  const logsA = requireRow(a.db, 'SELECT COUNT(*) AS n FROM access_logs').n;
  const logsB = requireRow(b.db, 'SELECT COUNT(*) AS n FROM access_logs').n;
  assert.equal(Number(logsA), 1);
  assert.equal(Number(logsB), 0, 'A 的访问日志不得进入 B');
  assert.equal(
    Number(requireRow(a.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n),
    Number(requireRow(b.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n),
  );
});

test('B5a-AC-09：无可用密钥/解密失败固定 503，不 500 泄漏；视频缺 key fail-closed', async (t) => {
  const loopback = createLoopbackFetch(async (): Promise<never> => {
    throw new Error('不应触达上游');
  });
  const context = await (createB5aApp as CreateB5aAppSeam)({
    withSecretKey: false,
    fetchImpl: loopback.fetchImpl,
    crypto: { decryptSecret: (): null => null },
    seed: ({ db }: B5aSeedEnv) => seedNokeyWorld(db),
  });
  t.after(() => closeB5a(context));
  const chat = await context.app.inject({
    method: 'POST',
    url: '/ai/nokey-agg/v1/chat/completions',
    headers: { 'x-api-key': 'nokey-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'claude-test', messages: [{ role: 'user', content: 'hi' }] }),
  });
  // 缺 secret.key 时旧访问令牌无法迁移，按零密钥 fail-closed 404。
  assert.equal(chat.statusCode, 404);
  assert.doesNotMatch(chat.payload, /key_cipher|http:\/\/|sk-/);

  const runtime = requireServices(context).b5a.runtime as VideoRuntime;
  await assert.rejects(
    runtime.signVideoId(1, 'up-1'),
    (err: { status?: number; message: string }) =>
      err?.status === 503 && /视频签名不可用/.test(err.message),
  );
  assert.equal(await runtime.verifyVideoId('sdv1.x.y', { config: { targets: [] } }), null);
});

test('B5a-AC-09：有密钥但上游无可用密钥固定 503，不 500 泄漏', async (t) => {
  const loopback = createLoopbackFetch(async (): Promise<never> => {
    throw new Error('不应触达上游');
  });
  const keyed = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    seed: ({ db }: B5aSeedEnv) => {
      const resourceId = seedAiResource(db, { slug: 'nokey-res-2' } as SeedResourceOptions);
      seedAiAggregate(db, {
        slug: 'nokey-agg-2',
        token: 'nokey-token-2',
        targets: [
          {
            resourceId,
            model: 'claude-test',
            mapping: 'claude-test',
            type: 'chat',
            priority: 10,
            weight: 10,
          },
        ],
      } as SeedAggregateOptions);
    },
  });
  t.after(() => closeB5a(keyed));
  const keyedChat = await keyed.app.inject({
    method: 'POST',
    url: '/ai/nokey-agg-2/v1/chat/completions',
    headers: { 'x-api-key': 'nokey-token-2', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'claude-test', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(keyedChat.statusCode, 503);
  const body = JSON.parse(keyedChat.payload);
  assert.match(body.error.message, /不可用/);
  assert.doesNotMatch(keyedChat.payload, /key_cipher|http:\/\/|sk-/);
});

test('B5a-AC-09：注入 fetch 只接受回环，响应/日志 0 命中密钥/上游地址', async (t) => {
  const seen: string[] = [];
  const handler = async (input: URL | RequestInfo) => {
    seen.push(String(input));
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'pong' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const loopback = createLoopbackFetch(handler);
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    seed: seedLeakWorld,
  });
  t.after(() => closeB5a(context));
  const response = await context.app.inject({
    method: 'POST',
    url: '/ai/leak-agg/v1/chat/completions',
    headers: { 'x-api-key': 'leak-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'public-model', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.ok(seen.length >= 1);
  for (const url of seen) {
    const parsed = new URL(url);
    assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), `非回环外呼：${url}`);
  }
  const rendered = JSON.stringify({
    payload: response.payload,
    headers: response.headers,
    logs: context.db.prepare('SELECT * FROM access_logs').all(),
  });
  assert.ok(!response.payload.includes('up-secret-model'), '响应不得回显上游模型');
  for (const canary of ['sk-super-secret', '127.0.0.1:9']) {
    assert.ok(!rendered.includes(canary), `泄漏 canary：${canary}`);
  }
});
