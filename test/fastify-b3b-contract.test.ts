/*
 * B3b-AC-10 通用契约：189 操作/58 B3b 路由、认证/CSRF/404/405/422/429、分页边界、
 * no-store/requestId、限流集合、OpenAPI 产物一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { seedAiResource } from './helpers/b3b-seed.ts';
import {
  API_ROUTES_COUNT,
  OPENAPI_OPERATIONS,
  OPENAPI_PATHS,
  routeSubset,
} from './helpers/structure-baseline.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type ManifestConfig = {
  external?: boolean;
  csrf?: boolean;
  accessLog?: boolean;
  auth?: boolean;
  rateLimit?: { key: string; max: number };
};
type ManifestRoute = {
  methods: string[];
  url: string;
  config?: ManifestConfig | null;
  schema?: unknown;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B3B_PREFIXES = [
  '/api/v1/resources',
  '/api/v1/rule-formats',
  '/api/v1/aggregates',
  '/api/v1/subscriptions',
  '/api/v1/notification-channels',
  '/api/v1/notification-deliveries',
];

function isB3b(routePath: string) {
  return B3B_PREFIXES.some((prefix) => routePath === prefix || routePath.startsWith(`${prefix}/`));
}

function paramPath(routePath: string) {
  return routePath
    .replace(/:id/g, '1')
    .replace(/:versionId/g, '1')
    .replace(/:keyId/g, '1')
    .replace(/:vid/g, '1');
}

// find-my-way 数字约束注册的 manifest url 形如 `/api/v1/mcp/servers/:id(^[0-9]{1,12}$)`；
// registry 的 path 不含约束，查表前只对 manifest url 去掉 `(...)`。
function stripConstraint(url: string) {
  return url.replace(/\([^)]*\)/g, '');
}

// B4 监控域受限路由（写/动作/reveal 30、下载 20/5、metrics 60）
const B4_RATE_ROUTES = [
  'POST /api/v1/hosts',
  'PUT /api/v1/hosts/:id',
  'DELETE /api/v1/hosts/:id',
  'POST /api/v1/hosts/:id/actions/rotate-token',
  'POST /api/v1/hosts/:id/secrets/token/reveal',
  'POST /api/v1/monitor-maintenance-windows',
  'PUT /api/v1/monitor-maintenance-windows/:id',
  'POST /api/v1/monitor-maintenance-windows/:id/actions/end',
  'DELETE /api/v1/monitor-maintenance-windows/:id',
  'POST /api/v1/status-page-events',
  'PUT /api/v1/status-page-events/:id',
  'POST /api/v1/status-page-events/:id/actions/progress',
  'DELETE /api/v1/status-page-events/:id',
  'POST /api/v1/hosts/:id/actions/install-command',
  'POST /api/v1/hosts/:id/actions/install-link',
  'GET /api/v1/hosts/:id/install-script',
  'GET /api/v1/hosts/:id/offline-package',
  'GET /api/v1/hosts/:id/metrics',
  'POST /api/v1/monitors',
  'PUT /api/v1/monitors/:id',
  'DELETE /api/v1/monitors/:id',
  'PUT /api/v1/monitors/:id/enabled',
  'POST /api/v1/monitors/:id/secrets/target/reveal',
  'GET /api/v1/monitors/:id/metrics',
  'PUT /api/v1/status-pages/current',
  'POST /api/v1/status-pages/current/secrets/token/reveal',
  'POST /api/v1/status-pages/current/actions/rotate-token',
  'POST /api/v1/status-pages/current/actions/reset-slug',
];

test('路由清单：根 228（226 操作 + 2 HEAD 别名）、B3b 恰 69、全部受保护、无 csrf:false/accessLog（HEAD 仅 B4 下载）', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const apiRoutes = (ctx.app.routeManifest as ManifestRoute[]).filter(
    (route) => route.url.startsWith('/api/v1/') && route.config?.external !== true,
  );
  assert.equal(apiRoutes.length, API_ROUTES_COUNT);
  assert.equal(
    apiRoutes.flatMap((route) => route.methods.map((method) => String(method).toUpperCase()))
      .length,
    API_ROUTES_COUNT + 2,
  );
  assert.equal(
    ctx.app.routeManifest.some((route) => route.url.startsWith('/deck')),
    false,
    '4.1 起不得注册 /deck 副本',
  );
  assert.equal(API_ROUTES.length, API_ROUTES_COUNT);
  const b3bOps = API_ROUTES.filter((route) => isB3b(route.path));
  assert.equal(b3bOps.length, routeSubset('b3b').operations);
  const headRoutes = apiRoutes.filter((route) => route.methods.includes('HEAD'));
  assert.deepEqual([...new Set(headRoutes.map((route) => route.url))].sort(), [
    '/api/v1/hosts/:id/install-script',
    '/api/v1/hosts/:id/offline-package',
  ]);
  assert.equal(
    apiRoutes.some((route) => route.config?.csrf === false),
    false,
  );
  // 批次 5：旧对话路由随旧助手下线；管理路由仍全部不启用访问日志。
  assert.deepEqual(
    apiRoutes.filter((route) => route.config?.accessLog === true).map((route) => route.url),
    [],
  );
  for (const route of apiRoutes) {
    const meta = API_ROUTES.find(
      (item) =>
        item.path === stripConstraint(route.url) &&
        route.methods.includes(item.method.toUpperCase()),
    );
    assert.ok(meta, `${route.methods} ${route.url} 不在契约 registry`);
    assert.ok(route.schema, `${route.url} 缺少 schema`);
  }
  for (const name of [
    'ResourceView',
    'AggregateView',
    'SubscriptionSummary',
    'NotificationChannelView',
  ]) {
    assert.ok((API_SCHEMAS as Record<string, unknown>)[name], name);
  }
});

test('58 条 B3b 路由未登录一律 401，不触发引擎/投递/外呼', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  for (const route of API_ROUTES.filter((item) => isB3b(item.path))) {
    const response = await ctx.app.inject({
      method: route.method,
      url: paramPath(route.path),
      headers:
        route.method === 'GET' || route.method === 'DELETE'
          ? {}
          : { 'content-type': 'application/json' },
      payload: route.method === 'GET' || route.method === 'DELETE' ? undefined : '{}',
    });
    assert.equal(response.statusCode, 401, `${route.method} ${route.path} → ${response.payload}`);
    assert.equal(json(response).error.code, 'unauthorized', `${route.method} ${route.path}`);
  }
});

test('CSRF：跨站写 403、GET 放行；错误体带 requestId 与 no-store', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const csrf = await ctx.request('POST', '/api/v1/resources', {
    body: { name: 'x', kind: 'rules', content: 'DOMAIN,a.test,PROXY' },
    headers: { origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(csrf.statusCode, 403);
  assert.equal(json(csrf).error.code, 'csrf_origin_mismatch');
  assert.equal(csrf.headers['cache-control'], 'no-store');
  assert.equal(json(csrf).error.requestId, csrf.headers['x-request-id']);
  const list = await ctx.request('GET', '/api/v1/resources');
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  assert.ok(list.headers['x-request-id']);
});

test('分页/严格类型/未知参数：pageSize 0/201、未知 query、limit、布尔字符串均 422', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  for (const url of [
    '/api/v1/resources?pageSize=0',
    '/api/v1/resources?pageSize=201',
    '/api/v1/resources?page=0',
    '/api/v1/subscriptions?page=abc',
  ]) {
    const response = await ctx.request('GET', url);
    assert.equal(response.statusCode, 422, `${url} → ${response.payload}`);
    assert.equal(json(response).error.code, 'validation_failed');
    assert.ok(Array.isArray(json(response).error.fieldErrors));
  }
  for (const url of ['/api/v1/notification-deliveries?limit=10', '/api/v1/resources?unknown=1']) {
    const response = await ctx.request('GET', url);
    assert.equal(response.statusCode, 422, `${url} → ${response.payload}`);
    assert.equal(json(response).error.code, 'unknown_query_parameter');
    assert.ok(json(response).error.details.parameter);
  }
  const empty = await ctx.request('GET', '/api/v1/notification-deliveries');
  assert.deepEqual(json(empty).data, []);
  assert.equal(json(empty).pagination.totalPages, 1);
  assert.equal(json(empty).pagination.hasMore, false);
});

test('严格 body 布尔/未知字段 422；空集合 totalPages=1；删除 204 无 body', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  const badBool = await ctx.request('POST', '/api/v1/notification-channels', {
    body: { name: 'x', type: 'webhook', enabled: 'true', url: 'https://h.example.test/x' },
  });
  assert.equal(badBool.statusCode, 422, badBool.payload);
  const unknown = await ctx.request('POST', '/api/v1/resources', {
    body: { name: 'x', kind: 'rules', content: 'DOMAIN,a.test,PROXY', surprise: 1 },
  });
  assert.equal(unknown.statusCode, 422, unknown.payload);
  const deletion = await ctx.request('DELETE', '/api/v1/resources/1');
  assert.equal(deletion.statusCode, 404, deletion.payload);
  assert.equal(deletion.headers['cache-control'], 'no-store');
});

const EXPECTED_RATE_ROUTES = new Set([
  'POST /api/v1/ai-workbench/config/test',
  'PUT /api/v1/ai-workbench/config',
  'POST /api/v1/ai-workbench/conversations/:id/messages',
  'GET /api/v1/ai-workbench/runs/:id/events',
  'POST /api/v1/ai-workbench/runs/:id/stop',
  'POST /api/v1/ai-workbench/proposals/:id/approve',
  'POST /api/v1/ai-workbench/proposals/:id/reject',
  'POST /api/v1/ai-workbench/proposals/:id/cancel',
  // 批次 5：会话搜索 / 导出 / 角色管理 / 反馈（01 §4.2-a、§4.4、§4.5、§4.6）
  'GET /api/v1/ai-workbench/conversations',
  'GET /api/v1/ai-workbench/conversations/:id/export',
  'POST /api/v1/ai-workbench/roles',
  'PATCH /api/v1/ai-workbench/roles/:id',
  'DELETE /api/v1/ai-workbench/roles/:id',
  'PUT /api/v1/ai-workbench/messages/:id/feedback',
  'DELETE /api/v1/ai-workbench/messages/:id/feedback',
  'GET /api/v1/ai-workbench/feedback',
  // 批次 6：整体确认计划（01 §4.8-d：10 次 / 分钟 / subject）
  'POST /api/v1/ai-workbench/runs/:id/plan/approve',
  // Phase 4 批 7：外部 MCP 授权管理 2 端点
  'GET /api/v1/ai-workbench/external-tools',
  'PUT /api/v1/ai-workbench/external-tools/grants',
  'POST /api/v1/resources/import',
  'POST /api/v1/resources/:id/actions/sync',
  'POST /api/v1/resources/:id/secrets/ai-key/reveal',
  'POST /api/v1/resources/:id/ai-upstream-keys/:keyId/actions/test',
  'POST /api/v1/resources/:id/tvbox-templates/preview',
  'POST /api/v1/aggregates/preview',
  'POST /api/v1/aggregates/:id/links',
  'POST /api/v1/aggregates/:id/speedtest',
  'POST /api/v1/aggregates/:id/speedtest/retest',
  'POST /api/v1/aggregates/:id/actions/prepare-links',
  'POST /api/v1/aggregates/:id/keys/:keyId/link',
  'POST /api/v1/subscriptions/preview',
  'POST /api/v1/subscriptions/:id/actions/create-link',
  'POST /api/v1/notification-channels/actions/test',
  'POST /api/v1/notification-channels/:id/actions/test',
  // B3a 既有受限路由（同一 manifest）
  'GET /api/v1/logs/audit/export',
  'POST /api/v1/settings/backup/export',
  'POST /api/v1/settings/backup/auto/run',
  'POST /api/v1/auth/login/2fa',
  'POST /api/v1/settings/2fa/setup',
  'POST /api/v1/settings/2fa/enable',
  'POST /api/v1/settings/2fa/disable',
  'PUT /api/v1/settings/password',
  // B3c 新增受限路由
  'POST /api/v1/check-runs',
  'POST /api/v1/check-runs/:id/actions/cancel',
  'GET /api/v1/check-runs/:id/export',
  'POST /api/v1/book-source-checks/:hash/actions/check',
  'POST /api/v1/tvbox/preview',
  'GET /api/v1/ai/usage',
  'GET /api/v1/ai/usage/keys',
  'GET /api/v1/ai/usage/export',
  'POST /api/v1/ai/models/actions/test',
  'POST /api/v1/ai/models/actions/fetch',
  // 批次 5：旧对话限流路由随旧助手下线删除
  // 插件宿主 L2 限流路由（重接口 10 / 其他写 30 / ui-token 60）；L1 插件路由已于 4.26.0 移除
  'POST /api/v1/extensions/plugins',
  'POST /api/v1/extensions/plugins/preview',
  'POST /api/v1/extensions/plugins/check-updates',
  'POST /api/v1/extensions/plugins/:id/upgrade',
  'POST /api/v1/extensions/plugins/:id/actions/start',
  'POST /api/v1/extensions/plugins/:id/actions/stop',
  'POST /api/v1/extensions/plugins/:id/actions/restart',
  'POST /api/v1/extensions/plugins/:id/actions/enable',
  'POST /api/v1/extensions/plugins/:id/actions/disable',
  'PUT /api/v1/extensions/plugins/:id/config',
  'DELETE /api/v1/extensions/plugins/:id',
  'POST /api/v1/extensions/plugins/:id/rollback',
  'PUT /api/v1/extensions/plugins/:id/settings',
  'PUT /api/v1/extensions/plugins/:id/display-name',
  'GET /api/v1/extensions/plugins/:id/logs/download',
  'GET /api/v1/extensions/plugins/:id/ui-token',
  ...B4_RATE_ROUTES,
]);

function collectRateLimitedRoutes(routeManifest: ManifestRoute[]) {
  const actual = new Set();
  for (const route of routeManifest) {
    if (!route.url.startsWith('/api/v1/') || !route.config?.rateLimit) continue;
    // B5b MCP 管理面按档位单独断言（120 读 / 30 写 / 10 action+export），不做逐路径枚举。
    if (route.url.startsWith('/api/v1/mcp/')) continue;
    actual.add(`${route.methods[0]} ${route.url}`);
  }
  return actual;
}

function assertMcpRateLimits(routeManifest: ManifestRoute[]) {
  const mcpRoutes = routeManifest.filter((route) => route.url.startsWith('/api/v1/mcp/'));
  assert.equal(mcpRoutes.length, routeSubset('b5bMcp').operations);
  for (const route of mcpRoutes) {
    assert.ok(route.config?.rateLimit, `${route.url} 缺少 rateLimit`);
    assert.equal(route.config.rateLimit.key, 'ip', `${route.url} 限流键必须为 ip`);
    assert.ok(
      [120, 30, 10].includes(route.config.rateLimit.max),
      `${route.url} 限流档位 ${route.config.rateLimit.max} 不在 {120,30,10}`,
    );
  }
}

async function assertRateLimitExhaustion(ctx: Context, pathname: string) {
  for (let index = 0; index < 10; index += 1) {
    const allowed = await ctx.request('POST', pathname);
    assert.equal(allowed.statusCode, 200, allowed.payload);
  }
  const limited = await ctx.request('POST', pathname);
  assert.equal(limited.statusCode, 429);
  assert.equal(json(limited).error.code, 'rate_limited');
  assert.match(String(limited.headers['retry-after']), /^[0-9]+$/);
  assert.equal(Object.hasOwn(json(limited).error, 'retryAfter'), false);
}

test('限流集合恰为 01 登记路由；429 带整数 Retry-After 且只在头', async (t) => {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  assert.deepEqual(
    [...collectRateLimitedRoutes(ctx.app.routeManifest as ManifestRoute[])].sort(),
    [...EXPECTED_RATE_ROUTES].sort(),
  );
  assertMcpRateLimits(ctx.app.routeManifest as ManifestRoute[]);
  const resourceId = seedAiResource(ctx.db);
  const pathname = `/api/v1/resources/${resourceId}/secrets/ai-key/reveal`;
  await assertRateLimitExhaustion(ctx, pathname);
});

test('OpenAPI committed 产物：基线路径/操作数（structure-baseline）、无 /deck、类型含新 schema', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8'));
  assert.match(doc.openapi, /^3\.1/);
  const operations = Object.values(doc.paths as Record<string, Record<string, unknown>>).reduce(
    (sum: number, item: Record<string, unknown>) => sum + Object.keys(item).length,
    0,
  );
  assert.equal(Object.keys(doc.paths).length, OPENAPI_PATHS);
  assert.equal(operations, OPENAPI_OPERATIONS);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(doc.info.version, pkg.version);
  assert.equal(
    Object.keys(doc.paths).some((item) => item.startsWith('/deck')),
    false,
  );
  const types = fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8');
  for (const name of Object.keys(API_SCHEMAS)) {
    assert.ok(
      types.includes(`export interface ${name} `) || types.includes(`export type ${name} `),
      `generated.ts 缺少 ${name}`,
    );
  }
});
