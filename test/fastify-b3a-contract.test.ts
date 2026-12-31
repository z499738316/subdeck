/*
 * B3a-AC-07 + B3b-AC-10：契约产物与路由集合。OpenAPI 两次生成一致、committed 生成物一致、
 * 226 条操作（B3a 39 + B3b 69 + B3c 19 + B4 36 + B5a 1 + B5b 41 + 插件宿主 L2 20 + PAT purge 1；L1 10 操作已于 4.26.0 移除）、公开集合 5、无 csrf:false、
 * 旧路径 404、405+Allow、响应 schema 严格。4.1 起只注册根路径，无 /deck 副本。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BuiltApp, RouteManifestEntry } from '../src/composition/fastify-app.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { API_ROUTES_COUNT, OPENAPI_OPERATIONS } from './helpers/structure-baseline.ts';

type InjectedResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string | Buffer;
  remoteAddress?: string;
};
type ResponseSchema = Record<
  string,
  {
    type?: string | string[];
    additionalProperties?: boolean | ResponseSchema;
    properties?: Record<string, ResponseSchema>;
    items?: ResponseSchema;
  }
>;
type ManifestConfig = { external?: boolean; auth?: boolean; csrf?: boolean };
type ManifestRoute = Omit<RouteManifestEntry, 'config' | 'schema'> & {
  config?: ManifestConfig | null;
  schema?: { response?: ResponseSchema };
};
type ManifestApp = Omit<BuiltApp, 'routeManifest'> & {
  routeManifest: ManifestRoute[];
  inject: (options: InjectOptions) => Promise<InjectedResponse>;
  close: () => Promise<unknown>;
};
type B3aContext = Omit<Awaited<ReturnType<typeof createB3aApp>>, 'app'> & { app: ManifestApp };
type RouteMeta = {
  path: string;
  method: string;
  success: { status: number; schema?: string; contentType?: string };
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD_PATHS = [
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/settings',
  '/api/settings/ai-key',
  '/api/settings/password',
  // 负面断言豁免（取舍 4）：旧路径 404 验证保留字面量。
  '/api/settings/ai/test',
  '/api/ai/pricing/preview',
  '/api/settings/ai-holidays',
  '/api/settings/ai-holidays/reset',
  '/api/settings/ai-holidays/refresh',
  '/api/settings/ai-holidays/source',
  '/api/settings/ai-holidays/cache',
  '/api/logs/access',
  '/api/logs/audit',
  '/api/stats/traffic',
  // B3b 旧 resources 路径
  '/api/resources',
  '/api/resources/validation',
  '/api/resources/import',
  '/api/rule-formats/preview',
  '/api/resources/1',
  '/api/resources/1/duplicate',
  '/api/resources/1/availability',
  '/api/resources/1/sync',
  '/api/resources/1/versions',
  '/api/resources/1/versions/diff',
  '/api/resources/1/versions/1/restore',
  '/api/resources/1/ai-key',
  '/api/resources/1/ai-upstream-keys',
  '/api/resources/1/ai-upstream-keys/1',
  '/api/resources/1/ai-upstream-keys/order',
  '/api/resources/1/ai-upstream-keys/1/test',
  '/api/resources/1/tvbox-templates',
  '/api/resources/1/tvbox-templates/preview',
  // B3b 旧 aggregates 路径
  '/api/aggregates',
  '/api/aggregates/preview',
  '/api/aggregates/1',
  '/api/aggregates/1/profile/preview',
  '/api/aggregates/1/profile/download',
  '/api/aggregates/1/profile/versions',
  '/api/aggregates/1/profile/versions/diff',
  '/api/aggregates/1/profile/versions/1/restore',
  '/api/aggregates/1/ai-budget',
  '/api/aggregates/1/enabled',
  '/api/aggregates/1/content-cache',
  // B3b 旧 subscriptions 路径（名称不再参与路由）
  '/api/substore/overview',
  '/api/substore/subscriptions',
  '/api/substore/subscriptions/preview',
  '/api/substore/subscriptions/alpha',
  '/api/substore/subscriptions/alpha/link',
  '/api/substore/subscriptions/alpha/enabled',
  // B3b 旧 notifications 路径
  '/api/notification-channels',
  '/api/notification-channels/test',
  '/api/notification-channels/1',
  '/api/notification-channels/1/test',
  '/api/notification-channels/1/enabled',
  '/api/notification-deliveries',
  // B4 旧监控内部路径（新应用 404，无别名/重定向）
  '/api/hosts',
  '/api/hosts/1',
  '/api/hosts/1/rotate',
  '/api/hosts/1/token',
  '/api/hosts/1/install-command',
  '/api/hosts/1/install-link',
  '/api/hosts/1/install-script',
  '/api/hosts/1/offline-package',
  '/api/hosts/1/metrics',
  '/api/monitors',
  '/api/monitors/1',
  '/api/monitors/1/pause',
  '/api/monitors/1/resume',
  '/api/monitors/1/target',
  '/api/monitors/1/metrics',
  '/api/monitors/status-page',
  '/api/monitors/status/token',
  '/api/monitors/status/rotate-token',
  '/api/monitors/status/reset-slug',
];

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// find-my-way 数字约束注册的 manifest url 形如 `/api/v1/mcp/servers/:id(^[0-9]{1,12}$)`；
// registry 的 path 不含约束，查表前只对 manifest url 去掉 `(...)`。
function stripConstraint(url: string): string {
  return url.replace(/\([^)]*\)/g, '');
}

function generate(outDir: string) {
  return spawnSync(process.execPath, ['scripts/contract/generate.ts', '--out', outDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
}

function strictObjectExceptions(propertyName: string | undefined, trail: string[]): boolean {
  const name = String(propertyName);
  // AI 工作台（批次 2）：meta/summary/budgetUsage/diagnosis 为落库 JSON 的解析投影（值开放、
  // 字段集合本身封闭），与 detail/values 同类，按属性名放行。
  if (
    [
      'detail',
      'variables',
      'values',
      'secrets',
      'meta',
      'summary',
      'budgetUsage',
      'diagnosis',
      'budgetPolicy',
    ].includes(name)
  ) {
    return true;
  }
  // AI 工作台提案（P1-2 裁决豁免登记；批次 4 复验轮适配嵌套结构；批次 6 收窄）：
  // payload/diff 为内容载体字段（落库 JSON 投影）——契约层保留「顶层属性白名单
  // （id/body/enabled/expectedRevision）+ maxProperties=8」，顶层值与 body 值允许嵌套对象/数组
  // 到嵌套值层（标量/标量数组/标量值对象，叶值标量化、不再向下自由嵌套；见
  // `test/ai-workbench-declarations.test.ts` 的嵌套结构锁定）；敏感性由写路径 sanitizeForStore
  // 失败关闭兜底；payload.body 为请求体载体（键集合随资源类型变化，如 budget 对象 /
  // monitor_ids 数组，写路径 validateBodyObject 递归封闭）。
  // 批次 6 收窄（01 §4.2 组二）：payload/diff/body 的豁免从「按属性名全局匹配」收窄为
  // 只限提案契约路由（/api/v1/ai-workbench/proposals*）的响应载体——其他契约里同名属性
  // 一律仍强制 additionalProperties:false（复核无外溢：收窄后全量契约断言通过）。
  if (['payload', 'diff', 'body'].includes(name)) {
    return String(trail[0]).startsWith('/api/v1/ai-workbench/proposals');
  }
  // 测试返工 B-1：diff 三字段（before/after/willCreate/willDelete/fields）值层与 payload.body
  // 同形扩展（触发器 delivery 嵌套数组）——同为提案路由响应的内容载体字段，豁免同款收窄
  //（只限提案契约路由；值为 RECORD_VALUE，深度/嵌套由 ai-workbench-declarations P1-2 锁定）。
  if (['before', 'after', 'willCreate', 'willDelete'].includes(name)) {
    return String(trail[0]).startsWith('/api/v1/ai-workbench/proposals');
  }
  return false;
}

function assertStrictObjects(
  schema: ResponseSchema[string] | undefined,
  trail: string[],
  errors: string[],
): void {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.type) ? schema.type.includes('object') : schema.type === 'object') {
    if (schema.additionalProperties !== false && !strictObjectExceptions(trail.at(-1), trail)) {
      errors.push(`${trail.join('.')} 缺少 additionalProperties:false`);
    }
  }
  for (const [key, child] of Object.entries(schema.properties || {})) {
    assertStrictObjects(child, [...trail, key], errors);
  }
  if (schema.items) assertStrictObjects(schema.items, [...trail, '[]'], errors);
}

function expandedMethods(routeManifest: ManifestRoute[], prefix: string): string[] {
  return routeManifest
    .filter((route) => route.url.startsWith(prefix) && route.config?.external !== true)
    .flatMap((route) => route.methods.map((method) => String(method).toUpperCase()));
}

test('生成器两次逐字节一致且与 committed 生成物一致', () => {
  const dirs = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b3a-contract-')));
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
      fs.readFileSync(path.join(REPO_ROOT, 'contracts/openapi.json'), 'utf8'),
      'contracts/openapi.json 与重新生成不一致，请运行 npm run contract:generate',
    );
    assert.equal(
      runs[0].types,
      fs.readFileSync(path.join(REPO_ROOT, 'web/src/lib/contracts/generated.ts'), 'utf8'),
      'generated.ts 与重新生成不一致，请运行 npm run contract:generate',
    );
    const doc: {
      paths: Record<string, Record<string, unknown>>;
      servers?: unknown;
      info: { version: string };
    } = JSON.parse(runs[0].openapi);
    const operations = Object.values(doc.paths).reduce(
      (sum: number, item: Record<string, unknown>) => sum + Object.keys(item).length,
      0,
    );
    assert.equal(operations, OPENAPI_OPERATIONS);
    assert.equal(doc.servers, undefined);
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.equal(doc.info.version, pkg.version);
    assert.equal(
      Object.keys(doc.paths).some((item) => item.startsWith('/deck')),
      false,
    );
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function assertRootManifest(app: { routeManifest: ManifestRoute[] }): ManifestRoute[] {
  const apiRoutes = app.routeManifest.filter(
    (route) => route.url.startsWith('/api/v1/') && route.config?.external !== true,
  );
  const root = apiRoutes.filter((route) => route.url.startsWith('/api/v1/'));
  assert.equal(root.length, API_ROUTES_COUNT);
  assert.equal(expandedMethods(app.routeManifest, '/api/v1/').length, API_ROUTES_COUNT + 2);
  assert.equal(
    app.routeManifest.some((route) => route.url.startsWith('/deck')),
    false,
    '4.1 起不得注册 /deck 副本',
  );
  assert.deepEqual(
    root
      .filter((route) => route.methods.includes('HEAD'))
      .map((route) => route.url)
      .sort(),
    ['/api/v1/hosts/:id/install-script', '/api/v1/hosts/:id/offline-package'],
  );

  const publicRoutes = apiRoutes.filter((route) => route.config?.auth === false);
  assert.equal(publicRoutes.length, 5);
  assert.equal(
    publicRoutes.every((route) => route.url.includes('/auth/')),
    true,
  );
  assert.equal(
    apiRoutes.some((route) => route.config?.csrf === false),
    false,
  );
  return root;
}

function assertResponseSchemas(root: ManifestRoute[]): void {
  for (const route of root) {
    assert.ok(route.schema, `${route.url} 缺少 schema`);
    const meta = API_ROUTES.find(
      (item) => item.path === stripConstraint(route.url) && route.methods.includes(item.method),
    ) as RouteMeta | undefined;
    assert.ok(meta, `${route.url} 不在契约 registry`);
    const successStatus = String(meta.success.status);
    const success = route.schema?.response;
    // 批次 5：旧对话路由随旧助手下线（其 actions/steps 序列化豁免一并删除）。
    // 下载/流式/CSV 等非 JSON 成功响应不注册 response schema（契约 registry 不描述 body）。
    if (meta.success.contentType || !meta.success.schema) continue;
    if (successStatus === '204') {
      assert.equal(success?.['204'], undefined, `${route.url} 204 不应有响应体 schema`);
      continue;
    }
    assert.ok(success?.[successStatus], `${route.url} 缺少 ${successStatus} response schema`);
    const errors: string[] = [];
    assertStrictObjects(success[successStatus], [route.url, successStatus], errors);
    assert.deepEqual(errors, [], errors.join('\n'));
  }
  for (const name of [
    'SettingsResponse',
    'AccessLogsResponse',
    'TrafficResponse',
    'ResourceView',
    'AggregateView',
    'SubscriptionSummary',
    'NotificationChannelView',
  ]) {
    assert.ok(API_SCHEMAS[name as keyof typeof API_SCHEMAS], name);
  }
}

test('路由集合：根 228（226 操作 + 2 HEAD 别名）、公开 5、无 csrf:false、响应 schema 严格', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const root = assertRootManifest(context.app);
  assertResponseSchemas(root);
});

async function assertMethodNotAllowed(app: ManifestApp, cookie: string): Promise<void> {
  const cases = [
    ['PATCH', '/api/v1/aggregates/1/enabled', 'PUT'],
    ['PATCH', `/api/v1/subscriptions/${'sub_' + 'a'.repeat(43)}/enabled`, 'PUT'],
    ['PATCH', '/api/v1/notification-channels/1/enabled', 'PUT'],
    ['GET', '/api/v1/subscriptions/preview', 'POST'],
  ];
  for (const [method, url, allow] of cases) {
    const response = await app.inject({ method, url, headers: { cookie } });
    assert.equal(response.statusCode, 405, `${method} ${url}`);
    assert.equal(response.headers.allow, allow, `${method} ${url}`);
  }
}

test('旧路径 404、HEAD/OPTIONS 405+Allow', async (t) => {
  const context = (await createB3aApp()) as B3aContext;
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  for (const pathname of OLD_PATHS) {
    const res = await app.inject({ method: 'GET', url: pathname, headers: { cookie } });
    assert.equal(res.statusCode, 404, pathname);
    assert.equal(JSON.parse(res.payload).error.code, 'not_found', pathname);

    // 旧 /deck 前缀 4.1 起整体移除：不进 API 路由匹配，回落纯文本 404。
    const deckUrl = `/deck${pathname}`;
    const deckRes = await app.inject({ method: 'GET', url: deckUrl, headers: { cookie } });
    assert.equal(deckRes.statusCode, 404, deckUrl);
    assert.equal(deckRes.headers['content-type'], 'text/plain; charset=utf-8', deckUrl);
    assert.equal(deckRes.payload, 'Not Found', deckUrl);
  }

  const headSettings = await app.inject({ method: 'HEAD', url: '/api/v1/settings' });
  assert.equal(headSettings.statusCode, 405);
  assert.equal(headSettings.headers.allow, 'GET, PUT');
  const headLogs = await app.inject({ method: 'HEAD', url: '/api/v1/logs/access' });
  assert.equal(headLogs.statusCode, 405);
  assert.equal(headLogs.headers.allow, 'GET');
  const headMe = await app.inject({ method: 'HEAD', url: '/api/v1/auth/me' });
  assert.equal(headMe.statusCode, 405);
  assert.equal(headMe.headers.allow, 'GET');
  await assertMethodNotAllowed(app, cookie);
});

test('buildApp() 无 db 仍只提供 B1 auth 面', async () => {
  const app = (await buildApp()) as ManifestApp;
  try {
    const urls = app.routeManifest
      .filter((route) => /\/api\/v1\//.test(route.url))
      .map((route) => route.url);
    assert.equal(
      urls.every((url) => url.includes('/auth/')),
      true,
      urls.join(','),
    );
    const settings = await app.inject({ method: 'GET', url: '/api/v1/settings' });
    assert.equal(settings.statusCode, 404);
  } finally {
    await app.close();
  }
});
