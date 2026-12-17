/*
 * B5b-AC-08 隔离与 fail-closed：
 * - B5b 组合根/路由/契约的静态 import 图不得回到旧 db/crypto/paths/mcp/http 实现；
 * - 两个 DATA_DIR 的 Token、管理列表、SSE 与限流互不串扰；
 * - 运行期 process.env.DATA_DIR 不影响注入库；
 * - 缺 secret.key 时创建服务器固定 503，且不生成 key、不写半套行。
 * 只使用回环地址与临时目录，0 真实外网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { closeB5b, createB5bApp, rpc, startMcpStub } from './helpers/b5b-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type RpcSeam = (
  base: string,
  pathName: string,
  payload: unknown,
  options?: RpcOptions,
) => ReturnType<typeof rpc>;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type RpcOptions = { token?: string; headers?: Record<string, string>; method?: string };
type BuiltinToken = Awaited<ReturnType<typeof createBuiltinToken>>;
type SseStream = Awaited<ReturnType<typeof openSse>>;
type NotificationPayload = { eventType: string; title: string; eventKey: string };
type ImportGraph = {
  files: string[];
  unresolved: Array<{ from: string; specifier: string }>;
};

const GRAPH_ENTRIES = [
  'src/composition/b5b-services.ts',
  'src/http/fastify/routes/b5b-mcp-routes.ts',
  'src/http/fastify/contracts/b5b-mcp-contracts.ts',
  'src/modules/b5b/mcp/admin-service.ts',
  'src/modules/b5b/mcp/gateway/index.ts',
  'src/modules/b5b/mcp/upstream/index.ts',
];

// 禁止清单：旧 2.x 单例/门面/基础设施实现与旧 HTTP 面。
const FORBIDDEN_FILES = new Set([
  'src/db.js',
  'src/infra/crypto.js',
  'src/infra/paths.js',
  'src/infra/public-url.js',
  'src/logs.js',
  'src/notifications.js',
  'src/mcp.js',
  'src/mcp-server.js',
  'src/mcp-tokens.js',
  'src/mcp-gateway.js',
  'src/mcp-upstream.js',
  'src/modules/ai-tools/service.js',
  'src/modules/ai-tools/legacy-data.js',
]);

const ALLOWED_PURE_MODULES = [
  'src/shared/token-format.ts',
  'src/shared/aggregate-expiry.ts',
  'src/modules/ai-tools/core.ts',
];

const STATIC_IMPORT_RE =
  /(?:^|\n)\s*(?:import\s+(?:[^;]*?\s+from\s+)?|export\s+(?:[^;]*?\s+from\s+)?)["']([^"']+)["']/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Context['db'], sql: string, ...params: Array<string | number>) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function toRepoPath(absolutePath: string) {
  return path.relative(ROOT, absolutePath).split(path.sep).join('/');
}

function resolveRelativeSpecifier(specifier: string, fromFile: string) {
  const base = path.resolve(ROOT, path.dirname(fromFile), specifier);
  // TS ESM 写法：源码 `./x.js` 在磁盘上是 `./x.ts`；两种候选都要尝试。
  const jsToTs = /\.js$/.test(base) ? base.replace(/\.js$/, '.ts') : null;
  for (const candidate of [
    base,
    `${base}.js`,
    jsToTs,
    path.join(base, 'index.js'),
    path.join(base, 'index.ts'),
  ]) {
    if (!candidate) continue;
    try {
      if (fs.statSync(candidate).isFile()) return toRepoPath(candidate);
    } catch {
      /* 继续尝试下一候选 */
    }
  }
  return null;
}

function isForbidden(relativePath: string) {
  if (FORBIDDEN_FILES.has(relativePath)) return true;
  // 旧 HTTP 面（src/http 顶层/中间件/旧 routes）；src/http/fastify 是 3.0 新框架面，
  // 本批路由/契约本身也在其中，不能整目录拉黑。
  return relativePath.startsWith('src/http/') && !relativePath.startsWith('src/http/fastify/');
}

function scanImportGraph(entries: string[]): ImportGraph {
  const seen = new Set<string>();
  const queue = [...entries];
  const unresolved: ImportGraph['unresolved'] = [];
  while (queue.length) {
    const file = queue.shift();
    assert.ok(file, '导入图队列为空');
    if (seen.has(file)) continue;
    seen.add(file);
    const absolute = path.join(ROOT, file);
    const text = fs.readFileSync(absolute, 'utf8');
    const specifiers = new Set<string>();
    for (const match of text.matchAll(STATIC_IMPORT_RE)) {
      assert.ok(match[1], '静态 import 说明符缺失');
      specifiers.add(match[1]);
    }
    for (const match of text.matchAll(DYNAMIC_IMPORT_RE)) {
      assert.ok(match[1], '动态 import 说明符缺失');
      specifiers.add(match[1]);
    }
    for (const specifier of specifiers) {
      if (!specifier.startsWith('.')) continue; // 包导入与 node: 内置模块不参与图解析
      const resolved = resolveRelativeSpecifier(specifier, file);
      if (!resolved) {
        unresolved.push({ from: file, specifier });
        continue;
      }
      if (!seen.has(resolved)) queue.push(resolved);
    }
  }
  return { files: [...seen].sort(), unresolved };
}

function listSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listSourceFiles(full));
    else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.ts')))
      files.push(toRepoPath(full));
  }
  return files.sort();
}

async function openSse(base: string, token: string) {
  const response = await fetch(`${base}/mcp`, {
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
  });
  assert.equal(response.status, 200);
  assert.match(String(response.headers.get('content-type')), /^text\/event-stream/);
  assert.ok(response.body, '缺少 SSE 响应体');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const state = { text: '', done: false };
  const pump = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value) state.text += decoder.decode(value, { stream: true });
        if (done) break;
      }
    } catch {
      /* 主动取消或连接结束 */
    } finally {
      state.done = true;
    }
  })();
  const waitFor = async (predicate: () => boolean, timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await sleep(25);
    }
    return predicate();
  };
  return {
    state,
    readUntil: (needle: string, timeoutMs = 3000) =>
      waitFor(() => state.text.includes(needle), timeoutMs),
    waitDone: (timeoutMs = 3000) => waitFor(() => state.done, timeoutMs),
    async close() {
      try {
        await reader.cancel();
      } catch {
        /* 已结束 */
      }
      await pump;
    },
  };
}

function createBuiltinToken(ctx: Context, name: string, extra: Record<string, unknown> = {}) {
  return requireServices(ctx).b5b.admin.tokens.create(
    { name, ...extra },
    { endpointType: 'resource', endpointId: 0 },
  );
}

function initializeMessage() {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'b5b-isolation-test', version: '1.0.0' },
    },
  };
}

function callMessage(id = 2) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'list_subscriptions', arguments: {} },
  };
}

test('B5b-AC-08：B5b 组合根/路由/契约递归 import 图 0 命中旧模块', () => {
  const graph = scanImportGraph(GRAPH_ENTRIES);
  assert.deepEqual(graph.unresolved, [], '存在无法解析的相对 import');
  for (const entry of GRAPH_ENTRIES) {
    assert.ok(graph.files.includes(entry), `入口未进入 import 图：${entry}`);
  }
  // 批次 7a/7b：b5b 契约依赖的已迁移 .ts 必须进入 import 图（防 .js→.ts 解析静默截断）。
  for (const rel of [
    'src/http/fastify/contracts/b5b-mcp-base-schemas.ts',
    'src/http/fastify/contracts/b5b-mcp-common-schemas.ts',
    'src/http/fastify/contracts/b5b-mcp-contracts.ts',
    'src/http/fastify/contracts/b5b-mcp-entity-schemas.ts',
    'src/http/fastify/contracts/b5b-mcp-request-schemas.ts',
    'src/http/fastify/contracts/b5b-mcp-response-schemas.ts',
    'src/http/fastify/contracts/b5b-mcp-routes-registry.ts',
    'src/http/fastify/contracts/b5b-mcp-view-schemas.ts',
    'src/http/fastify/contracts/common-contracts.ts',
    'src/http/fastify/contracts/holiday-contracts.ts',
  ]) {
    assert.ok(graph.files.includes(rel), `${rel} 必须进入 B5b import 图`);
  }
  // 批次 7c/7d：b5b 路由依赖的已迁移 .ts（含 7d 收口的 route-utils/pat-cookie-only）必须进入
  // import 图（防 .js→.ts 解析静默截断：b5b-mcp-aggregations-routes.ts → handlers.ts → route-utils.ts）。
  for (const rel of [
    'src/http/fastify/routes/b5b-mcp-aggregations-handlers.ts',
    'src/http/fastify/routes/b3b-helpers.ts',
    'src/http/fastify/routes/b5b-mcp-route-utils.ts',
    'src/http/fastify/routes/pat-cookie-only.ts',
  ]) {
    assert.ok(graph.files.includes(rel), `${rel} 必须进入 B5b import 图`);
  }

  const hits = graph.files.filter(isForbidden);
  assert.deepEqual(hits, [], `import 图命中了禁止清单：${hits.join(', ')}`);
  for (const allowed of ALLOWED_PURE_MODULES) {
    assert.ok(graph.files.includes(allowed), `缺少允许的纯模块：${allowed}`);
  }

  // B7：旧懒加载兜底已删除——src 内不得再出现 require('./legacy-data.js')、
  // legacy-data.js 或 default-data.js；data seam 未注入时 fail-closed。
  const legacyRequire = "require('./legacy-data.js')";
  const requireFiles = listSourceFiles(path.join(ROOT, 'src')).filter((file) =>
    fs.readFileSync(path.join(ROOT, file), 'utf8').includes(legacyRequire),
  );
  assert.deepEqual(requireFiles, []);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/modules/ai-tools/legacy-data.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'src/modules/ai-tools/default-data.js')), false);
  const dataSource = fs.readFileSync(path.join(ROOT, 'src/modules/ai-tools/data.ts'), 'utf8');
  assert.doesNotMatch(dataSource, /createRequire|legacy-data|default-data/);
  assert.match(dataSource, /数据未注入/);
});

async function assertTokenIsolation(appA: Context, appB: Context, baseA: string, baseB: string) {
  // A/B 各自的 secret.key 与库独立；A 的明文在 B 必须是 401。
  const tokenA = createBuiltinToken(appA, 'iso-a-token', { rateLimit: 1 });
  const tokenB = createBuiltinToken(appB, 'iso-b-token');
  const cross = await (rpc as RpcSeam)(baseB, '/mcp', initializeMessage(), {
    token: tokenA.plaintext,
  });
  assert.equal(cross.response.status, 401);
  assert.equal(cross.json.error.data.error_code, 'unauthorized');

  // A 的 Token 限流 1 次/分钟只用尽 A 实例；B 用自己的 Token 仍 200。
  const first = await (rpc as RpcSeam)(baseA, '/mcp', callMessage(), { token: tokenA.plaintext });
  assert.equal(first.response.status, 200);
  assert.ok(first.json.result);
  const second = await (rpc as RpcSeam)(baseA, '/mcp', callMessage(), { token: tokenA.plaintext });
  assert.equal(second.response.status, 429);
  assert.equal(second.json.error.data.error_code, 'rate_limited');
  const bCall = await (rpc as RpcSeam)(baseB, '/mcp', callMessage(), { token: tokenB.plaintext });
  assert.equal(bCall.response.status, 200);
  assert.ok(bCall.json.result);
  return { tokenA, tokenB };
}

async function assertServerListIsolation(appA: Context, appB: Context) {
  // 管理列表互不可见（HTTP 层 + 各自库行）。
  const createA = await appA.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'A 隔离服务器',
      slug: 'iso-a-server',
      transport: 'http',
      url: 'https://a.example.test/mcp',
    },
  });
  assert.equal(createA.status, 201);
  const createB = await appB.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'B 隔离服务器',
      slug: 'iso-b-server',
      transport: 'http',
      url: 'https://b.example.test/mcp',
    },
  });
  assert.equal(createB.status, 201);
  const listA = await appA.request('GET', '/api/v1/mcp/servers');
  const listB = await appB.request('GET', '/api/v1/mcp/servers');
  assert.equal(listA.status, 200);
  assert.equal(listB.status, 200);
  const slugsA = listA.json.data.map((item: { slug: string }) => item.slug);
  const slugsB = listB.json.data.map((item: { slug: string }) => item.slug);
  assert.ok(slugsA.includes('iso-a-server'));
  assert.equal(slugsA.includes('iso-b-server'), false);
  assert.ok(slugsB.includes('iso-b-server'));
  assert.equal(slugsB.includes('iso-a-server'), false);
  assert.equal(
    requireRow(appB.db, 'SELECT COUNT(*) AS count FROM mcp_servers WHERE slug = ?', 'iso-a-server')
      .count,
    0,
  );
  assert.equal(
    requireRow(appA.db, 'SELECT COUNT(*) AS count FROM mcp_servers WHERE slug = ?', 'iso-b-server')
      .count,
    0,
  );
}

async function assertStreamIsolation(
  appA: Context,
  appB: Context,
  baseA: string,
  baseB: string,
  tokenA: BuiltinToken,
  tokenB: BuiltinToken,
  readers: SseStream[],
) {
  // 两侧 SSE 各自注册在自己的网关状态里。
  const streamA = await openSse(baseA, tokenA.plaintext);
  readers.push(streamA);
  const streamB = await openSse(baseB, tokenB.plaintext);
  readers.push(streamB);
  assert.equal(await streamA.readUntil('event: endpoint', 2000), true);
  assert.equal(await streamB.readUntil('event: endpoint', 2000), true);
  assert.equal(requireServices(appA).b5b.gateway.streamCount(), 1);
  assert.equal(requireServices(appB).b5b.gateway.streamCount(), 1);

  // 撤销 A Token：A 流收 token_revoked 并 EOF；B 流保持打开。
  const revoke = await appA.request('DELETE', `/api/v1/mcp/tokens/${tokenA.item.id}`);
  assert.equal(revoke.status, 204);
  assert.equal(await streamA.readUntil('token_revoked', 3000), true);
  assert.equal(await streamA.waitDone(3000), true);
  assert.equal(requireServices(appA).b5b.gateway.streamCount(), 0);
  assert.equal(streamB.state.done, false);
  assert.equal(streamB.state.text.includes('token_revoked'), false);
  assert.equal(requireServices(appB).b5b.gateway.streamCount(), 1);

  // B 自己 PUT 工具开关只广播给 B 的流。
  const toggle = await appB.request('PUT', '/api/v1/mcp/tools', {
    body: { prefs: { list_subscriptions: false } },
  });
  assert.equal(toggle.status, 200);
  assert.equal(await streamB.readUntil('notifications/tools/list_changed', 3000), true);
  assert.equal(streamB.state.done, false);
  assert.equal(requireServices(appB).b5b.gateway.streamCount(), 1);
}

test('B5b-AC-08：双 DATA_DIR 的 Token、管理列表、SSE 与限流隔离', async (t) => {
  const appA = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(() => closeB5b(appA));
  const appB = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(() => closeB5b(appB));

  const baseA = await appA.listen();
  const baseB = await appB.listen();
  const readers: SseStream[] = [];
  try {
    const { tokenA, tokenB } = await assertTokenIsolation(appA, appB, baseA, baseB);
    await assertServerListIsolation(appA, appB);
    await assertStreamIsolation(appA, appB, baseA, baseB, tokenA, tokenB, readers);
  } finally {
    for (const reader of readers) await reader.close();
  }
});

test('B5b-AC-08：process.env.DATA_DIR 指向 poison 目录时仍只写注入库', async (t: TestContext) => {
  const ctx = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(() => closeB5b(ctx));
  const poison = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b5b-poison-'));
  t.after(() => fs.rmSync(poison, { recursive: true, force: true }));
  const previous = process.env.DATA_DIR;
  try {
    process.env.DATA_DIR = poison;
    const created = await ctx.request('POST', '/api/v1/mcp/servers', {
      body: {
        name: 'Poison Guard',
        slug: 'poison-guard',
        transport: 'http',
        url: 'https://poison.example.test/mcp',
      },
    });
    assert.equal(created.status, 201);
    const row = ctx.db
      .prepare('SELECT id, slug FROM mcp_servers WHERE slug = ?')
      .get('poison-guard');
    assert.ok(row, '资源应写入注入库');
    assert.equal(row.slug, 'poison-guard');
    assert.deepEqual(fs.readdirSync(poison), []);
    assert.equal(fs.existsSync(path.join(poison, 'subdeck.db')), false);
    assert.equal(fs.existsSync(path.join(poison, 'secret.key')), false);
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous;
  }
});

test('B5b-AC-08：缺 secret.key 时创建 MCP 服务器固定 503 且无半套行', async (t: TestContext) => {
  const ctx = (await createB5bApp({
    withSecretKey: false,
    withAdmin: true,
    internalErrorSink: () => {},
  })) as Context;
  t.after(() => closeB5b(ctx));
  const keyPath = path.join(ctx.dir, 'secret.key');
  assert.equal(fs.existsSync(keyPath), false);

  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'No Key Server',
      transport: 'http',
      url: 'https://nokey.example.test/mcp',
    },
  });
  // 实测为 503 unavailable（crypto 端口 fail-closed）；不得创建成功。
  assert.equal(created.status, 503);
  assert.equal(created.json.error.code, 'unavailable');
  assert.equal(fs.existsSync(keyPath), false);
  assert.equal(
    requireRow(ctx.db, 'SELECT COUNT(*) AS count FROM mcp_servers').count,
    0,
    '缺 key 失败后不得留下半套 mcp_servers 行',
  );
});

test('B5b-AC-08：缺 secret.key 时 Token 创建/轮换固定 503 且不写库', async (t: TestContext) => {
  const ctx = (await createB5bApp({
    withSecretKey: false,
    withAdmin: true,
    internalErrorSink: () => {},
  })) as Context;
  t.after(() => closeB5b(ctx));
  const created = await ctx.request('POST', '/api/v1/mcp/servers/0/tokens', {
    body: { name: 'no-key-token' },
  });
  assert.equal(created.status, 503, created.text);
  assert.equal(created.json.error.code, 'unavailable');
  assert.equal(requireRow(ctx.db, 'SELECT COUNT(*) AS n FROM mcp_tokens').n, 0);

  const now = new Date().toISOString();
  const info = ctx.db
    .prepare(
      `INSERT INTO mcp_tokens
        (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
         scopes, tool_scope, rate_limit, expires_at, enabled, created_at)
       VALUES ('legacy', 'resource', 0, 'readonly', ?, 'sdk_legacy_b', 'read', '[]', 60, NULL, 1, ?)`,
    )
    .run('a'.repeat(64), now);
  const rotated = await ctx.request(
    'POST',
    `/api/v1/mcp/tokens/${info.lastInsertRowid}/actions/rotate`,
  );
  assert.equal(rotated.status, 503, rotated.text);
  assert.equal(rotated.json.error.code, 'unavailable');
  const row = requireRow(
    ctx.db,
    'SELECT token_hash, token_prefix FROM mcp_tokens WHERE id = ?',
    Number(info.lastInsertRowid),
  );
  assert.equal(row.token_hash, 'a'.repeat(64));
  assert.equal(row.token_prefix, 'sdk_legacy_b');
  assert.equal(fs.existsSync(path.join(ctx.dir, 'secret.key')), false);
});

test('B5b-AC-08：notification seam 在 B6a 起适配派发，无变更事件不派发', async (t: TestContext) => {
  const delivered: NotificationPayload[] = [];
  const ctx = (await createB5bApp({
    withAdmin: true,
    notificationDelivery: (payload: NotificationPayload) => {
      delivered.push(payload);
    },
  })) as Context;
  t.after(() => closeB5b(ctx));
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'notify-guard',
      transport: 'http',
      url: 'http://127.0.0.1:1/mcp',
      allowPrivate: true,
    },
  });
  assert.equal(created.status, 201, created.text);
  const checked = await ctx.request(
    'POST',
    `/api/v1/mcp/servers/${created.json.data.server.id}/actions/check`,
    { body: {} },
  );
  assert.equal(checked.status, 200, checked.text);
  assert.ok(['bad', 'warn'].includes(checked.json.data.result.status));
  assert.equal(delivered.length, 1, 'B6a 起 B5b 巡检失败按注入 seam 派发');
  assert.equal(delivered[0].eventType, 'mcp_check_failed');
  assert.match(delivered[0].title, /MCP 巡检失败/);
  assert.equal(delivered[0].eventKey, `resource:${created.json.data.server.id}`);
});

async function checkResourceRecovery(
  ctx: Context,
  stub: Awaited<ReturnType<typeof startMcpStub>>,
  delivered: NotificationPayload[],
  cleared: Array<{ eventType: string; eventKey: string }>,
) {
  const created = await ctx.request('POST', '/api/v1/mcp/servers', {
    body: {
      name: 'notify-recovery',
      slug: 'notify-recovery',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
    },
  });
  assert.equal(created.status, 201, created.text);
  const resourceId = Number(created.json.data.server.id);
  const checked = await ctx.request('POST', `/api/v1/mcp/servers/${resourceId}/actions/check`, {
    body: {},
  });
  assert.equal(checked.status, 200, checked.text);
  assert.equal(checked.json.data.result.status, 'on');
  assert.deepEqual(cleared, [
    { eventType: 'mcp_check_failed', eventKey: `resource:${resourceId}` },
  ]);
  assert.equal(
    delivered.some((payload) => payload.eventType === 'mcp_check_failed'),
    false,
    '恢复成功不发失败/恢复通知',
  );
}

async function checkMemberRecovery(
  ctx: Context,
  stub: Awaited<ReturnType<typeof startMcpStub>>,
  delivered: NotificationPayload[],
  cleared: Array<{ eventType: string; eventKey: string }>,
) {
  const aggregation = await ctx.request('POST', '/api/v1/mcp/aggregations', {
    body: { name: 'notify-agg', slug: 'notify-agg' },
  });
  assert.equal(aggregation.status, 201, aggregation.text);
  const aggregationId = Number(aggregation.json.data.aggregation.id);
  const member = await ctx.request('POST', `/api/v1/mcp/aggregations/${aggregationId}/servers`, {
    body: {
      name: 'notify-member',
      slug: 'notify-member',
      transport: 'http',
      url: stub.url,
      allowPrivate: true,
    },
  });
  assert.equal(member.status, 201, member.text);
  const memberId = Number(member.json.data.server.id);
  const memberCheck = await ctx.request(
    'POST',
    `/api/v1/mcp/aggregations/${aggregationId}/servers/${memberId}/actions/check`,
    { body: {} },
  );
  assert.equal(memberCheck.status, 200, memberCheck.text);
  assert.equal(memberCheck.json.data.result.status, 'on');
  assert.deepEqual(cleared[cleared.length - 1], {
    eventType: 'mcp_check_failed',
    eventKey: `aggregation:${aggregationId}:${memberId}`,
  });
  assert.equal(
    delivered.some((payload) => payload.eventType === 'mcp_check_failed'),
    false,
  );
}

test('B5b-A7：巡检恢复成功经通知 seam 清理 mcp_check_failed 去重状态且不发恢复通知', async (t: TestContext) => {
  const delivered: NotificationPayload[] = [];
  const cleared: Array<{ eventType: string; eventKey: string }> = [];
  const notificationDelivery = {
    dispatch: (payload: NotificationPayload) => {
      delivered.push(payload);
    },
    clearEventState: (eventType: string, eventKey: string) => {
      cleared.push({ eventType, eventKey });
    },
  };
  const stub = await startMcpStub({ toolCount: 2 });
  const ctx = (await createB5bApp({ withAdmin: true, notificationDelivery })) as Context;
  t.after(async () => {
    await closeB5b(ctx);
    await stub.close();
  });
  await checkResourceRecovery(ctx, stub, delivered, cleared);
  await checkMemberRecovery(ctx, stub, delivered, cleared);
});
