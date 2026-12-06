/*
 * B5b-AC-06/09：MCP 管理面契约（24 路径/37 操作）与外部面隔离。
 * OpenAPI 两次生成逐字节一致；/mcp 不进入契约/前端类型/manifest 的 /deck；
 * 内部 /api/v1/mcp 的非法路径仍走 3.0 错误体。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB5b, createB5bApp } from './helpers/b5b-app.js';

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
  item.replaceAll(':id', '{id}').replaceAll(':sid', '{sid}'),
);
const MCP_TYPES = [
  'McpServerView',
  'McpBuiltinServerView',
  'McpMemberView',
  'McpAggregationView',
  'McpTokenView',
  'McpProfileView',
];
const GATEWAY_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];

function mcpRoutes() {
  return API_ROUTES.filter((route) => route.path.startsWith(MCP_PREFIX));
}

function stripConstraint(url) {
  return url.replace(/\([^)]*\)/g, '');
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function repoFile(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function generate(outDir) {
  return spawnSync(process.execPath, ['scripts/contract/generate.mjs', '--out', outDir], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function operationSet(routes, prefix = '') {
  return new Set(
    routes.map((route) => {
      const pathName = stripConstraint(route.url ?? route.path);
      const relative =
        prefix && pathName.startsWith(prefix) ? pathName.slice(prefix.length) : pathName;
      const method = String(route.methods?.[0] ?? route.method).toUpperCase();
      return `${method} ${relative}`;
    }),
  );
}

function countOperations(paths) {
  return Object.values(paths).reduce((sum, item) => sum + Object.keys(item).length, 0);
}

function assertNoExternalGatewayPaths(paths) {
  assert.equal(
    paths.some((item) => item === '/mcp' || item.startsWith('/mcp/')),
    false,
  );
  for (const external of ['/mcp', '/mcp/s/{slug}', '/mcp/g/{slug}']) {
    assert.equal(paths.includes(external), false, external);
  }
}

test('B5b-AC-09：registry MCP 37 操作/24 路径，operationId 唯一且成功 schema 齐全', () => {
  const routes = mcpRoutes();
  assert.equal(API_ROUTES.length, 157);
  assert.equal(routes.length, 37);
  assert.equal(new Set(routes.map((route) => route.path)).size, 24);
  assert.deepEqual(new Set(routes.map((route) => route.path)), new Set(MCP_PATHS));
  const ids = routes.map((route) => route.operationId);
  assert.equal(new Set(ids).size, 37);
  assert.equal(new Set(routes.map((route) => `${route.method} ${route.path}`)).size, 37);
  for (const route of routes) {
    assert.match(route.operationId, /^mcp[A-Z][A-Za-z0-9]+$/, route.operationId);
    if (String(route.success.status) === '204') {
      assert.ok(!route.success.schema, route.operationId);
    } else {
      assert.ok(route.success.schema, route.operationId);
      assert.ok(API_SCHEMAS[route.success.schema], route.operationId);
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

test('B5b-AC-09：OpenAPI 120 路径/157 操作，MCP 24/37，无外部/旧路径', () => {
  const doc = JSON.parse(repoFile('contracts/openapi.json'));
  const paths = Object.keys(doc.paths);
  assert.equal(paths.length, 120);
  assert.equal(countOperations(doc.paths), 157);
  const mcpPaths = paths.filter((item) => item.startsWith(MCP_PREFIX));
  assert.equal(mcpPaths.length, 24);
  assert.equal(
    mcpPaths.reduce((sum, item) => sum + Object.keys(doc.paths[item]).length, 0),
    37,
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
    assert.equal(paths.length, 120);
    assert.equal(countOperations(doc.paths), 157);
    assert.equal(paths.filter((item) => item.startsWith(MCP_PREFIX)).length, 24);
    assert.deepEqual(
      new Set(paths.filter((item) => item.startsWith(MCP_PREFIX))),
      new Set(MCP_OPENAPI_PATHS),
    );
    assertNoExternalGatewayPaths(paths);
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B5b-AC-09：路由 manifest 管理面 157×2，MCP 37 路由/24 路径全受保护', async (t) => {
  const ctx = await createB5bApp();
  t.after(() => closeB5b(ctx));
  const manifest = ctx.app.routeManifest;
  const root = manifest.filter(
    (route) => route.url.startsWith('/api/v1/') && route.config?.external !== true,
  );
  const deck = manifest.filter(
    (route) => route.url.startsWith('/deck/api/v1/') && route.config?.external !== true,
  );
  assert.equal(root.length, 157);
  assert.equal(deck.length, 157);
  const mcpRoot = root.filter((route) => stripConstraint(route.url).startsWith(MCP_PREFIX));
  const mcpDeck = deck.filter((route) =>
    stripConstraint(route.url).startsWith(`/deck${MCP_PREFIX}`),
  );
  assert.equal(mcpRoot.length, 37);
  assert.equal(mcpDeck.length, 37);
  assert.equal(new Set(mcpRoot.map((route) => stripConstraint(route.url))).size, 24);
  assert.deepEqual(operationSet(mcpRoot), operationSet(mcpRoutes()));
  assert.deepEqual(operationSet(mcpDeck, '/deck'), operationSet(mcpRoutes()));
  for (const route of [...mcpRoot, ...mcpDeck]) {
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

test('B5b-AC-06：/mcp 根注册 7 方法×2 条 url，/deck 下 0 条，外部 config 冻结', async (t) => {
  const ctx = await createB5bApp();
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

test('B5b-AC-06：内部 /api/v1/mcp 非法百分号仍是 3.0 400 invalid_query', async (t) => {
  const ctx = await createB5bApp();
  t.after(() => closeB5b(ctx));
  for (const url of ['/api/v1/mcp/servers/%zz', '/deck/api/v1/mcp/servers/%zz']) {
    const response = await ctx.app.inject({ method: 'GET', url });
    assert.equal(response.statusCode, 400, url);
    assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(response.headers['cache-control'], 'no-store');
    const body = JSON.parse(response.payload);
    assert.equal(body.error.code, 'invalid_query', url);
    assert.equal(body.error.data, undefined, url);
    assert.ok(body.error.requestId, url);
  }
});
