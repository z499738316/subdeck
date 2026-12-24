/*
 * B5b-AC-06/09：MCP 管理面契约（24 路径/37 操作）与外部面隔离。
 * OpenAPI 两次生成逐字节一致；/mcp 不进入契约/前端类型/manifest；
 * 4.1 起管理面只注册 /api/v1 根路径（无 /deck 副本）；内部 /api/v1/mcp 的非法路径仍走 3.0 错误体。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BuiltApp, RouteManifestEntry } from '../src/composition/fastify-app.js';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB5b, createB5bApp } from './helpers/b5b-app.ts';
import {
  API_ROUTES_COUNT,
  OPENAPI_OPERATIONS,
  OPENAPI_PATHS,
  routeSubset,
} from './helpers/structure-baseline.ts';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type ManifestConfig = {
  external?: boolean;
  auth?: boolean;
  csrf?: boolean;
  accessLog?: boolean;
} | null;
type ManifestRoute = Omit<RouteManifestEntry, 'config' | 'schema'> & {
  config?: ManifestConfig;
  schema?: { response?: Record<string, unknown> };
};
type InjectOptions = { method: string; url: string };
type InjectedResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type ManifestApp = Omit<BuiltApp, 'routeManifest'> & {
  routeManifest: ManifestRoute[];
  inject: (options: InjectOptions) => Promise<InjectedResponse>;
};
type Context = Omit<B5bContext, 'app'> & { app: ManifestApp };
type RouteMeta = {
  path: string;
  method: string;
  operationId: string;
  url?: string;
  success: { status: number; schema?: string | null; contentType?: string };
};
type RouteLike =
  | { url: string; methods?: readonly unknown[]; path?: string; method?: string }
  | { path: string; method?: string; url?: string; methods?: readonly unknown[] };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MCP_PREFIX = '/api/v1/mcp/';
const MCP_PATHS = [
  '/api/v1/mcp/servers',
  '/api/v1/mcp/servers/:id',
  '/api/v1/mcp/servers/:id/actions/check',
  '/api/v1/mcp/servers/:id/actions/test-call',
  '/api/v1/mcp/servers/:id/tools',
  '/api/v1/mcp/servers/:id/tokens',
  '/api/v1/mcp/export',
  '/api/v1/mcp/public-url',
  '/api/v1/mcp/aggregations',
  '/api/v1/mcp/aggregations/:id',
  '/api/v1/mcp/aggregations/:id/versions',
  '/api/v1/mcp/aggregations/:id/versions/:versionId',
  '/api/v1/mcp/aggregations/:id/versions/diff',
  '/api/v1/mcp/aggregations/:id/versions/:versionId/actions/restore',
  '/api/v1/mcp/aggregations/:id/tools',
  '/api/v1/mcp/aggregations/:id/tokens',
  '/api/v1/mcp/aggregations/:id/actions/check',
  '/api/v1/mcp/aggregations/:id/servers',
  '/api/v1/mcp/aggregations/:id/servers/:sid',
  '/api/v1/mcp/aggregations/:id/servers/:sid/actions/check',
  '/api/v1/mcp/tools',
  '/api/v1/mcp/tools/actions/reset',
  '/api/v1/mcp/profiles',
  '/api/v1/mcp/tokens',
  '/api/v1/mcp/tokens/:id',
  '/api/v1/mcp/tokens/:id/tools',
  '/api/v1/mcp/tokens/:id/actions/rotate',
  '/api/v1/mcp/preview',
];
// OpenAPI 的 path key 用 `{id}`/`{sid}` 模板；逐条固定，避免用 count 掩盖路径漂移。
const MCP_OPENAPI_PATHS = MCP_PATHS.map((item) =>
  item
    .replaceAll(':id', '{id}')
    .replaceAll(':sid', '{sid}')
    .replaceAll(':versionId', '{versionId}'),
);
const MCP_TYPES: Array<keyof typeof API_SCHEMAS> = [
  'McpServerView',
  'McpBuiltinServerView',
  'McpMemberView',
  'McpAggregationView',
  'McpTokenView',
  'McpProfileView',
];
const GATEWAY_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];

function mcpRoutes(): RouteMeta[] {
  return API_ROUTES.filter((route) => route.path.startsWith(MCP_PREFIX));
}

function stripConstraint(url: string) {
  return url.replace(/\([^)]*\)/g, '');
}

function sha256(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function repoFile(relativePath: string) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function generate(outDir: string) {
  return spawnSync(process.execPath, ['scripts/contract/generate.ts', '--out', outDir], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function operationSet(routes: RouteLike[], prefix = ''): Set<string> {
  return new Set(
    routes.map((route) => {
      const rawPath = route.url ?? route.path;
      assert.ok(rawPath, '路由缺少 path');
      const pathName = stripConstraint(rawPath);
      const relative =
        prefix && pathName.startsWith(prefix) ? pathName.slice(prefix.length) : pathName;
      const method = String(route.methods?.[0] ?? route.method).toUpperCase();
      return `${method} ${relative}`;
    }),
  );
}

function countOperations(paths: Record<string, Record<string, unknown>>) {
  return Object.values(paths).reduce(
    (sum: number, item: Record<string, unknown>) => sum + Object.keys(item).length,
    0,
  );
}

function assertNoExternalGatewayPaths(paths: string[]) {
  assert.equal(
    paths.some((item) => item === '/mcp' || item.startsWith('/mcp/')),
    false,
  );
  for (const external of ['/mcp', '/mcp/s/{slug}', '/mcp/g/{slug}']) {
    assert.equal(paths.includes(external), false, external);
  }
}

test('B5b-AC-09：registry 226 操作/175 路径，MCP 41 操作/28 路径，operationId 唯一且成功 schema 齐全', () => {
  const routes = mcpRoutes();
  assert.equal(API_ROUTES.length, API_ROUTES_COUNT);
  assert.equal(routes.length, routeSubset('b5bMcp').operations);
  assert.equal(new Set(routes.map((route) => route.path)).size, routeSubset('b5bMcp').paths);
  assert.deepEqual(new Set(routes.map((route) => route.path)), new Set(MCP_PATHS));
  const ids = routes.map((route) => route.operationId);
  assert.equal(new Set(ids).size, routeSubset('b5bMcp').operations);
  assert.equal(
    new Set(routes.map((route) => `${route.method} ${route.path}`)).size,
    routeSubset('b5bMcp').operations,
  );
  for (const route of routes) {
    assert.match(route.operationId, /^mcp[A-Z][A-Za-z0-9]+$/, route.operationId);
    if (String(route.success.status) === '204') {
      assert.ok(!route.success.schema, route.operationId);
    } else {
      assert.ok(route.success.schema, route.operationId);
      assert.ok(API_SCHEMAS[route.success.schema as keyof typeof API_SCHEMAS], route.operationId);
    }
  }
  for (const name of MCP_TYPES) assert.ok(API_SCHEMAS[name], name);
  const details = API_SCHEMAS.ApiError?.properties?.error?.properties?.details;
  assert.ok(details?.properties?.tool, 'ApiError.details 必须含 tool');
  assert.equal(
    API_ROUTES.some((route) => route.path === '/mcp' || route.path.startsWith('/mcp/')),
    false,
  );
});

test('B5b-AC-09：OpenAPI 175 路径/226 操作，MCP 28/41，无外部/旧路径', () => {
  const doc = JSON.parse(repoFile('contracts/openapi.json'));
  const paths = Object.keys(doc.paths);
  assert.equal(paths.length, OPENAPI_PATHS);
  assert.equal(countOperations(doc.paths), OPENAPI_OPERATIONS);
  const pkg = JSON.parse(repoFile('package.json'));
  assert.equal(doc.info.version, pkg.version);
  const mcpPaths = paths.filter((item) => item.startsWith(MCP_PREFIX));
  assert.equal(mcpPaths.length, routeSubset('b5bMcp').paths);
  assert.equal(
    mcpPaths.reduce((sum, item) => sum + Object.keys(doc.paths[item]).length, 0),
    41,
  );
  assert.deepEqual(new Set(mcpPaths), new Set(MCP_OPENAPI_PATHS));
  assertNoExternalGatewayPaths(paths);
  assert.equal(
    paths.some((item) => item.startsWith('/deck')),
    false,
  );
  assert.equal(
    paths.some((item) => item === '/api/mcp' || item.startsWith('/api/mcp/')),
    false,
  );
  const details = doc.components.schemas.ApiError.properties.error.properties.details;
  assert.ok(details.properties.tool);
  const types = repoFile('web/src/lib/contracts/generated.ts');
  assert.equal(types.includes('/deck'), false, 'generated.ts 不得含 /deck');
  for (const literal of ['"/mcp"', '/mcp/s/', '/mcp/g/']) {
    assert.equal(types.includes(literal), false, `generated.ts 不得含 ${literal}`);
  }
  for (const name of MCP_TYPES) {
    assert.ok(types.includes(`export type ${name} `), `generated.ts 缺少 ${name}`);
  }
});

test('B5b-AC-09：契约生成两次逐字节一致且与 committed 一致', () => {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b5b-contract-')));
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
      repoFile('contracts/openapi.json'),
      'contracts/openapi.json 与重新生成不一致，请运行 npm run contract:generate',
    );
    assert.equal(
      runs[0].types,
      repoFile('web/src/lib/contracts/generated.ts'),
      'generated.ts 与重新生成不一致，请运行 npm run contract:generate',
    );
    const doc = JSON.parse(runs[0].openapi);
    const paths = Object.keys(doc.paths);
    assert.equal(paths.length, OPENAPI_PATHS);
    assert.equal(countOperations(doc.paths), OPENAPI_OPERATIONS);
    assert.equal(
      paths.filter((item) => item.startsWith(MCP_PREFIX)).length,
      routeSubset('b5bMcp').paths,
    );
    assert.deepEqual(
      new Set(paths.filter((item) => item.startsWith(MCP_PREFIX))),
      new Set(MCP_OPENAPI_PATHS),
    );
    assertNoExternalGatewayPaths(paths);
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B5b-AC-09：路由 manifest 管理面根 228（226 操作 + 2 HEAD 别名），MCP 41 路由/28 路径全受保护', async (t: TestContext) => {
  const ctx = (await createB5bApp()) as Context;
  t.after(() => closeB5b(ctx));
  const manifest = ctx.app.routeManifest;
  const root = manifest.filter(
    (route) => route.url.startsWith('/api/v1/') && route.config?.external !== true,
  );
  assert.equal(root.length, API_ROUTES_COUNT);
  assert.equal(
    root.flatMap((route) => route.methods.map((method) => String(method).toUpperCase())).length,
    API_ROUTES_COUNT + 2,
  );
  assert.equal(
    manifest.some((route) => route.url.startsWith('/deck')),
    false,
    '4.1 起不得注册 /deck 副本',
  );
  const mcpRoot = root.filter((route) => stripConstraint(route.url).startsWith(MCP_PREFIX));
  assert.equal(mcpRoot.length, routeSubset('b5bMcp').operations);
  assert.equal(
    new Set(mcpRoot.map((route) => stripConstraint(route.url))).size,
    routeSubset('b5bMcp').paths,
  );
  assert.deepEqual(operationSet(mcpRoot), operationSet(mcpRoutes()));
  for (const route of mcpRoot) {
    assert.notEqual(route.config?.auth, false, route.url);
    assert.notEqual(route.config?.csrf, false, route.url);
    assert.notEqual(route.config?.accessLog, true, route.url);
  }
  for (const route of mcpRoot) {
    assert.ok(route.schema, `${route.url} 缺少 schema`);
    const method = String(route.methods[0]).toUpperCase();
    const pathName = stripConstraint(route.url);
    const meta = mcpRoutes().find((item) => item.path === pathName && item.method === method);
    assert.ok(meta, `${method} ${pathName} 不在 registry`);
    const status = String(meta.success.status);
    if (status === '204') {
      assert.equal(route.schema?.response?.['204'], undefined, `${method} ${pathName}`);
    } else {
      assert.ok(route.schema?.response?.[status], `${method} ${pathName} 缺少 ${status} schema`);
    }
  }
});

test('B5b-AC-06：/mcp 根注册 7 方法×2 条 url，/deck 下 0 条，外部 config 冻结', async (t: TestContext) => {
  const ctx = (await createB5bApp()) as Context;
  t.after(() => closeB5b(ctx));
  const manifest = ctx.app.routeManifest;
  const external = manifest.filter((route) => route.url === '/mcp' || route.url === '/mcp/*');
  assert.equal(external.length, 14);
  for (const url of ['/mcp', '/mcp/*']) {
    const routes = external.filter((route) => route.url === url);
    assert.equal(routes.length, 7, url);
    assert.deepEqual(
      routes.flatMap((route) => route.methods.map((method) => String(method).toUpperCase())).sort(),
      GATEWAY_METHODS,
      url,
    );
    for (const route of routes) {
      assert.equal(route.config?.auth, false, route.url);
      assert.equal(route.config?.external, true, route.url);
      assert.equal(route.config?.accessLog, false, route.url);
      assert.notEqual(route.config?.csrf, false, route.url);
    }
  }
  assert.equal(
    manifest.some((route) => route.url === '/deck/mcp' || route.url.startsWith('/deck/mcp/')),
    false,
  );
});

test('B5b-AC-06：内部 /api/v1/mcp 非法百分号仍是 3.0 400 invalid_query', async (t: TestContext) => {
  const ctx = (await createB5bApp()) as Context;
  t.after(() => closeB5b(ctx));
  const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/mcp/servers/%zz' });
  assert.equal(response.statusCode, 400);
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(response.headers['cache-control'], 'no-store');
  const body = JSON.parse(response.payload);
  assert.equal(body.error.code, 'invalid_query');
  assert.equal(body.error.data, undefined);
  assert.ok(body.error.requestId);
});
