/*
 * B4-AC-09 通用契约：管理面 registry/OpenAPI/类型、分页/包裹/错误/
 * requestId/no-store/CSRF，以及外部面不进 OpenAPI、不被 B1 横切改写。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB4, createB4App, json } from './helpers/b4-app.ts';
import {
  API_ROUTES_COUNT,
  OPENAPI_OPERATIONS,
  OPENAPI_PATHS,
  routeSubset,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B4_PATHS = [
  '/api/v1/hosts',
  '/api/v1/hosts/:id',
  '/api/v1/hosts/:id/actions/install-command',
  '/api/v1/hosts/:id/actions/install-link',
  '/api/v1/hosts/:id/actions/rotate-token',
  '/api/v1/hosts/:id/install-script',
  '/api/v1/hosts/:id/metrics',
  '/api/v1/hosts/:id/offline-package',
  '/api/v1/hosts/:id/secrets/token/reveal',
  '/api/v1/monitors',
  '/api/v1/monitors/:id',
  '/api/v1/monitors/:id/enabled',
  '/api/v1/monitors/:id/metrics',
  '/api/v1/monitors/:id/secrets/target/reveal',
  '/api/v1/monitor-maintenance-windows',
  '/api/v1/monitor-maintenance-windows/:id',
  '/api/v1/monitor-maintenance-windows/:id/actions/end',
  '/api/v1/status-page-events',
  '/api/v1/status-page-events/:id',
  '/api/v1/status-page-events/:id/actions/progress',
  '/api/v1/status-pages/current',
  '/api/v1/status-pages/current/actions/reset-slug',
  '/api/v1/status-pages/current/actions/rotate-token',
  '/api/v1/status-pages/current/secrets/token/reveal',
];
const EXTERNAL_URLS = [
  '/api/v1/host/report',
  '/api/v1/host/report/*',
  '/api/v1/host/agent/:version/:file',
  '/api/v1/host/agent',
  '/api/v1/host/agent/*',
  '/install',
  '/install/:id',
  '/install/*',
  '/status',
  '/status/:slug',
  '/status/*',
];
// 4.1 起旧外部前缀不再注册（无别名、无重定向）。
const LEGACY_EXTERNAL_URLS = [
  '/i',
  '/i/:id',
  '/i/*',
  '/status-page',
  '/status-page/*',
  '/api/host/report',
  '/api/host/report/*',
  '/api/host/agent/:version/:file',
  '/api/host/agent',
  '/api/host/agent/*',
];

type ManifestRoute = {
  url: string;
  methods: unknown[];
  config?: { auth?: unknown; csrf?: unknown; external?: unknown };
  auth?: unknown;
  schema?: unknown;
};
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type InjectResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type B4Context = Awaited<ReturnType<typeof createB4App>>;
type B4App = Omit<B4Context['app'], 'routeManifest'> & {
  routeManifest: ManifestRoute[];
  inject: (options: InjectOptions) => Promise<InjectResponse>;
};
type B4ContextWithInject = Omit<B4Context, 'app'> & { app: B4App };

function b4Routes() {
  return API_ROUTES.filter((route) => B4_PATHS.includes(route.path));
}

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function generate(outDir: string) {
  return spawnSync(process.execPath, ['scripts/contract/generate.ts', '--out', outDir], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

test('registry：226 操作/175 路径，B4 恰 36 操作/24 路径，全部受保护', async (t) => {
  assert.equal(API_ROUTES.length, API_ROUTES_COUNT);
  const b4 = b4Routes();
  assert.equal(b4.length, routeSubset('b4').operations);
  assert.equal(new Set(b4.map((route) => route.path)).size, routeSubset('b4').paths);
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const management = context.app.routeManifest.filter(
    (route) =>
      /\/api\/v1\/(?:hosts|monitors|monitor-maintenance-windows|status-page-events|status-pages)/.test(
        route.url,
      ) && route.url.startsWith('/api/v1/'),
  );
  assert.equal(management.length, routeSubset('b4').operations);
  assert.equal(
    context.app.routeManifest.some((route) => route.url.startsWith('/deck')),
    false,
    '4.1 起不得注册 /deck 副本',
  );
  for (const route of management) {
    assert.notEqual(route.config?.auth, false, `${route.url} 不得公开`);
    assert.notEqual(route.config?.csrf, false, `${route.url} 不得免 CSRF`);
  }
  for (const name of [
    'B4HostView',
    'B4MonitorView',
    'B4StatusPageView',
    'B4HostListResponse',
    'B4MonitorListResponse',
    'B4MetricsResponse',
  ]) {
    assert.ok(API_SCHEMAS[name as keyof typeof API_SCHEMAS], name);
  }
});

test('OpenAPI 3.1 只含管理面：175 路径/226 操作，无 /deck、外部路径、旧内部路径', () => {
  const doc: { openapi: string; paths: Record<string, Record<string, unknown>> } = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8'),
  );
  assert.match(doc.openapi, /^3\.1/);
  assert.equal(Object.keys(doc.paths).length, OPENAPI_PATHS);
  const operations = Object.values(doc.paths).reduce(
    (sum, item) => sum + Object.keys(item).length,
    0,
  );
  assert.equal(operations, OPENAPI_OPERATIONS);
  assert.equal(
    Object.keys(doc.paths).some((item) => item.startsWith('/deck')),
    false,
  );
  for (const external of [
    '/health',
    '/api/v1/host/report',
    '/api/v1/host/agent/3.0.0/install.sh',
    '/api/v1/host/agent/{version}/{file}',
    '/install/{id}',
    '/ai/{slug}',
    '/status/{slug}',
    '/i/{id}',
    '/status-page/{slug}',
    // B5b MCP 外部面（协议入口，不进 OpenAPI）
    '/mcp',
    '/mcp/s/{slug}',
    '/mcp/g/{slug}',
  ]) {
    assert.equal(doc.paths[external], undefined, `外部路径不得进入 OpenAPI：${external}`);
  }
  for (const legacy of ['/api/hosts', '/api/monitors', '/api/monitors/status-page']) {
    assert.equal(doc.paths[legacy], undefined, `旧内部路径不得进入 OpenAPI：${legacy}`);
  }
  const types = fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8');
  for (const name of ['B4HostView', 'B4MonitorView', 'B4StatusPageView']) {
    assert.ok(types.includes(`export type ${name} `), `generated.ts 缺少 ${name}`);
  }
});

test('契约生成：连续两次逐字节一致且与 committed 产物一致', () => {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b4-contract-')));
  try {
    const runs = dirs.map((dir) => {
      const result = generate(dir);
      assert.equal(result.status, 0, result.stderr);
      return {
        openapi: fs.readFileSync(path.join(dir, 'openapi.json'), 'utf8'),
        types: fs.readFileSync(path.join(dir, 'generated.ts'), 'utf8'),
      };
    });
    assert.equal(sha256(runs[0].openapi), sha256(runs[1].openapi));
    assert.equal(sha256(runs[0].types), sha256(runs[1].types));
    assert.equal(
      runs[0].openapi,
      fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8'),
    );
    assert.equal(
      runs[0].types,
      fs.readFileSync(path.join(ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8'),
    );
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('外部路由逐方法显式注册：auth:false + config.external:true，且不在 API_ROUTES', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const manifest = context.app.routeManifest;
  for (const url of EXTERNAL_URLS) {
    const routes = manifest.filter((route) => route.url === url);
    assert.ok(routes.length > 0, `${url} 未显式注册`);
    for (const route of routes) {
      assert.equal(route.config?.auth, false, `${route.url} 必须 auth:false`);
      assert.equal(route.config?.external, true, `${route.url} 必须 config.external:true`);
      assert.notEqual(route.config?.csrf, false, `${route.url} 不得需要 csrf:false`);
    }
    assert.equal(
      manifest.some((route) => route.url === `/deck${url}`),
      false,
      `${url} 不得再有 /deck 副本`,
    );
  }
  for (const url of LEGACY_EXTERNAL_URLS) {
    assert.equal(
      manifest.some((route) => route.url === url),
      false,
      `旧外部路径不得注册：${url}`,
    );
    assert.equal(
      manifest.some((route) => route.url === `/deck${url}`),
      false,
      `旧外部路径不得注册：/deck${url}`,
    );
  }
  const reportRoot = manifest.filter((route) => route.url === '/api/v1/host/report');
  assert.deepEqual(
    reportRoot
      .flatMap((route) => route.methods.map((method) => String(method).toUpperCase()))
      .sort(),
    ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'],
  );
  assert.equal(
    API_ROUTES.some((route) => route.path.startsWith('/api/host/') || route.path.startsWith('/i/')),
    false,
  );
});

test('管理面未知 query/body 422、分页边界、空集合 totalPages=1、错误模型/no-store', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const { cookie } = context;
  const get = (url: string) => context.app.inject({ method: 'GET', url, headers: { cookie } });

  const empty = await get('/api/v1/hosts');
  assert.equal(empty.statusCode, 200);
  assert.equal(json(empty).pagination.totalPages, 1);
  assert.equal(json(empty).pagination.hasMore, false);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.ok(empty.headers['x-request-id']);

  for (const [url, code] of [
    ['/api/v1/hosts?pageSize=0', 'validation_failed'],
    ['/api/v1/hosts?pageSize=201', 'validation_failed'],
    ['/api/v1/hosts?page=0', 'validation_failed'],
    ['/api/v1/monitors?unknown=1', 'unknown_query_parameter'],
  ]) {
    const response = await get(url);
    assert.equal(response.statusCode, 422, `${url} ${response.payload}`);
    assert.equal(json(response).error.code, code);
    assert.ok(Array.isArray(json(response).error.fieldErrors));
    assert.equal(json(response).error.requestId, response.headers['x-request-id']);
    assert.equal(response.headers['cache-control'], 'no-store');
  }

  const unknownBody = await context.app.inject({
    method: 'POST',
    url: '/api/v1/hosts',
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ name: 'x', surprise: 1 }),
  });
  assert.equal(unknownBody.statusCode, 422);
  assert.equal(json(unknownBody).error.code, 'validation_failed');
});

test('创建 201 + Location 指向 /api/v1', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const { cookie } = context;
  const create = (url: string, name: string) =>
    context.app.inject({
      method: 'POST',
      url,
      headers: { cookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ name }),
    });
  const root = await create('/api/v1/hosts', 'location-root');
  assert.equal(root.statusCode, 201, root.payload);
  assert.equal(root.headers.location, `/api/v1/hosts/${json(root).data.id}`);
});

test('外部面不被 B1 横切改写：错误 token + 非 JSON 仍 401、限流 429 优先、/install 405 文本、状态页坏 query 404 HTML', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const { app } = context;

  const wrongTokenNonJson = await app.inject({
    method: 'POST',
    url: '/api/v1/host/report',
    headers: { authorization: `Bearer hk_${'b'.repeat(32)}`, 'content-type': 'text/plain' },
    payload: 'not-json',
  });
  assert.equal(wrongTokenNonJson.statusCode, 401, wrongTokenNonJson.payload);
  assert.deepEqual(JSON.parse(wrongTokenNonJson.payload), { error: { message: '主机凭据无效' } });

  const methodNotAllowed = await app.inject({
    method: 'PUT',
    url: '/api/v1/host/report',
    headers: { 'content-type': 'text/plain' },
    payload: 'not-json',
  });
  assert.equal(methodNotAllowed.statusCode, 405);
  assert.equal(methodNotAllowed.headers.allow, 'POST');
  assert.deepEqual(JSON.parse(methodNotAllowed.payload), { error: { message: '仅支持 POST' } });

  const installLink405 = await app.inject({
    method: 'POST',
    url: '/install/aaaaaaaaaaaaaaaa',
    headers: { 'content-type': 'application/json' },
    payload: '{"x":1}',
  });
  assert.equal(installLink405.statusCode, 405);
  assert.equal(installLink405.headers.allow, 'GET');
  assert.equal(installLink405.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(installLink405.payload, 'Method Not Allowed');
});

test('旧外部前缀回落纯文本 404；状态页/采集器坏 query 与未知子路径保持协议原生错误', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const { app } = context;

  // 旧 /i 与 /status-page 前缀不再识别为外部面，回落纯文本 404。
  for (const legacy of ['/i/aaaaaaaaaaaaaaaa', '/status-page/sp-x']) {
    const response = await app.inject({ method: 'GET', url: legacy });
    assert.equal(response.statusCode, 404, legacy);
    assert.equal(response.headers['content-type'], 'text/plain; charset=utf-8', legacy);
    assert.equal(response.payload, 'Not Found', legacy);
  }

  const badQuery = await app.inject({ method: 'GET', url: '/status/sp-x?token=%' });
  assert.equal(badQuery.statusCode, 404);
  assert.equal(badQuery.headers['content-type'], 'text/html; charset=utf-8');

  const statusPost = await app.inject({
    method: 'POST',
    url: '/status/sp-x',
    headers: { 'content-type': 'application/json' },
    payload: '{"x":1}',
  });
  assert.equal(statusPost.statusCode, 404);
  assert.equal(statusPost.headers['content-type'], 'text/html; charset=utf-8');

  const agentBadQuery = await app.inject({
    method: 'GET',
    url: '/api/v1/host/agent/3.0.0/install.sh?bad=%',
  });
  assert.equal(agentBadQuery.statusCode, 404);
  assert.equal(agentBadQuery.headers['content-type'], 'text/plain; charset=utf-8');

  const reportUnknownPath = await app.inject({ method: 'GET', url: '/api/v1/host/report/extra' });
  assert.equal(reportUnknownPath.statusCode, 404);
  assert.deepEqual(JSON.parse(reportUnknownPath.payload), { error: { message: '接口不存在' } });
});

test('per-IP 限流先于外部 415：第 121 次非 JSON 请求返回 429（不是 415）', async (t) => {
  const context = (await createB4App()) as B4ContextWithInject;
  t.after(() => closeB4(context));
  const { app } = context;
  for (let index = 0; index < 120; index += 1) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/host/report' });
    assert.equal(response.statusCode, 401);
  }
  const limited = await app.inject({
    method: 'POST',
    url: '/api/v1/host/report',
    headers: { 'content-type': 'text/plain' },
    payload: 'not-json',
  });
  assert.equal(limited.statusCode, 429, limited.payload);
  assert.match(String(limited.headers['retry-after']), /^[1-9][0-9]*$/);
});

test('buildApp() 无 db 不注册 B4 路由', async () => {
  const app = await buildApp();
  try {
    assert.equal(
      app.routeManifest.some((route) =>
        /\/api\/v1\/(?:hosts|monitors|monitor-maintenance-windows|status-page-events|status-pages)/.test(
          route.url,
        ),
      ),
      false,
    );
    assert.equal(
      app.routeManifest.some((route) => route.url === '/api/v1/host/report'),
      false,
    );
  } finally {
    await app.close?.();
  }
});
