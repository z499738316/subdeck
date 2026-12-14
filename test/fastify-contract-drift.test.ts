/*
 * 4.14.0 契约漂移测试（01 §6 / 06-decision-01）：
 * 运行期路由 schema 必须来自 registry，防止内联 schema 再次漂移。
 *
 * 覆盖 6 个路由文件注册的管理操作：resources（含版本/上游 key/TVBox 与
 * rule-formats/preview）、hosts、monitors。比较三类请求 schema：
 * - query/body：与 API_SCHEMAS 对应常量解引用后深度相等；
 * - 路径参数：resources 域 registry 声明为 integer ≥1，但全局 coerceTypes:false
 *   不会把路径字符串转整数，故运行期用共享字符串 pattern 校验；本测试按 06 裁决
 *   断言「规范十进制正整数、1–12 位、无前导零」与 integer ≥1 语义等价。
 *   B4 域 registry 本身就是同一字符串 pattern，按深度相等比较。
 *
 * 失败信息包含 operationId / method / path / 组件名 / 首个差异路径 / 期望 / 实际。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { POSITIVE_ID_PATTERN } from '../src/http/fastify/contracts/runtime-params.js';
import { derefSchema } from '../src/http/fastify/routes/b4-route-utils.js';
import { closeB3b, createB3bApp } from './helpers/b3b-app.ts';
import { closeB4, createB4App } from './helpers/b4-app.ts';
import { seedHost, seedMonitor } from './helpers/b4-fixtures.ts';
import type { RouteManifestEntry } from '../src/composition/fastify-app.js';

type RegistryRoute = {
  path: string;
  method: string;
  operationId?: string;
  params?: string;
  query?: string;
  body?: string;
};
type SchemaProperty = {
  type?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, SchemaProperty>;
};
type SchemaObject = {
  [key: string]: unknown;
  type?: string;
  properties?: Record<string, SchemaProperty>;
};
type DriftDiff = { path: string; expected: unknown; actual: unknown };
type ManifestSchema = { params?: unknown; querystring?: unknown; body?: unknown };
type ManifestRoute = Omit<RouteManifestEntry, 'schema'> & { schema?: ManifestSchema | null };
type ValidationResponse = { statusCode: number; payload: string };

const SCOPE_PREFIXES = [
  '/api/v1/resources',
  '/api/v1/rule-formats/preview',
  '/api/v1/hosts',
  '/api/v1/monitors',
];

// 4.13.0 既有的资源 id 接受集合（01 AC-03 / 06 裁决 2）：运行期 pattern 必须保持，
// 不得借「对齐 integer」放宽前导零、符号、小数或超过 12 位。
const ID_PATTERN = '^[1-9][0-9]{0,11}$';
const ID_ACCEPTED = ['1', '9', '12', '999999999999'];
const ID_REJECTED = [
  '',
  '0',
  '00',
  '01',
  '010',
  '1.5',
  '+1',
  '-1',
  ' 1',
  '1 ',
  'abc',
  '1e3',
  '0x10',
  '1000000000000',
];

function inScope(route: RegistryRoute) {
  return SCOPE_PREFIXES.some(
    (prefix) => route.path === prefix || route.path.startsWith(`${prefix}/`),
  );
}

// find-my-way 数字约束注册的 manifest url 形如 `/path/:id(^[0-9]+$)`；
// registry 的 path 不含约束，查表前去掉 `(...)`（与既有契约测试一致）。
function stripConstraint(url: string) {
  return url.replace(/\([^)]*\)/g, '');
}

function normalizeMethods(methods: unknown[]) {
  return (methods || []).map((method) => String(method).toUpperCase());
}

function routeLabel(route: RegistryRoute) {
  return `${route.operationId} ${route.method} ${route.path}`;
}

function formatValue(value: unknown) {
  const text = JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function driftMessage(route: RegistryRoute, component: string, diff: DriftDiff) {
  return [
    `${routeLabel(route)} ${component} 不一致`,
    `差异路径 ${diff.path}`,
    `期望 ${formatValue(diff.expected)}`,
    `实际 ${formatValue(diff.actual)}`,
  ].join('；');
}

/** 返回首个差异 { path, expected, actual }；无差异返回 null。 */
function firstDiff(expected: unknown, actual: unknown, path = ''): DriftDiff | null {
  if (isDeepStrictEqual(expected, actual)) return null;
  if (expected && actual && typeof expected === 'object' && typeof actual === 'object') {
    if (Array.isArray(expected) !== Array.isArray(actual)) {
      return { path: path || '/', expected, actual };
    }
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
    for (const key of keys) {
      const child = firstDiff(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
        `${path}/${key}`,
      );
      if (child) return child;
    }
  }
  return { path: path || '/', expected, actual };
}

function assertNoDiff(route: RegistryRoute, component: string, expected: unknown, actual: unknown) {
  const diff = firstDiff(derefSchema(expected), derefSchema(actual));
  if (diff) assert.fail(driftMessage(route, component, diff));
}

/** resources 域：OpenAPI `integer, minimum 1` ↔ 运行期字符串 pattern（06 裁决 2）。 */
// 批次 10j：B4 上下文默认生成 secret.key；缺失即失败（与直接解引用等价的显式守卫）。
function requireKey(context: { key: Buffer | null }): Buffer {
  assert.ok(context.key, 'secret.key 未生成');
  return context.key;
}

function assertIntegerPathParam(
  route: RegistryRoute,
  name: string,
  expectedProperty: SchemaProperty,
  runtimeProperty: SchemaProperty,
) {
  const prefix = `${routeLabel(route)} params.${name}`;
  assert.equal(expectedProperty.minimum, 1, `${prefix} registry 未声明 minimum 1`);
  assert.equal(expectedProperty.maximum, undefined, `${prefix} registry 新增了 maximum`);
  assert.equal(runtimeProperty.type, 'string', `${prefix} 运行期类型应为 string`);
  assert.equal(runtimeProperty.pattern, ID_PATTERN, `${prefix} pattern 必须等于 ${ID_PATTERN}`);
  const idPattern = new RegExp(runtimeProperty.pattern);
  for (const sample of ID_ACCEPTED) {
    assert.ok(idPattern.test(sample), `${prefix} 应接受 ${JSON.stringify(sample)}`);
    assert.ok(
      Number.isSafeInteger(Number(sample)) && Number(sample) >= 1,
      `${prefix} 接受值 ${sample} 不符合 integer ≥1 语义`,
    );
  }
  for (const sample of ID_REJECTED) {
    assert.equal(idPattern.test(sample), false, `${prefix} 不应接受 ${JSON.stringify(sample)}`);
    assert.equal(
      Number.isSafeInteger(Number(sample)) && Number(sample) >= 1 && /^[1-9]\d{0,11}$/.test(sample),
      false,
      `${prefix} 拒绝值 ${JSON.stringify(sample)} 与 integer ≥1 语义矛盾`,
    );
  }
  assert.equal(
    POSITIVE_ID_PATTERN,
    ID_PATTERN,
    'runtime-params.js 的 POSITIVE_ID_PATTERN 已偏离 4.13.0 接受集合',
  );
}

function assertPathParams(route: RegistryRoute, runtimeParams: unknown) {
  const expected = derefSchema(
    API_SCHEMAS[route.params as keyof typeof API_SCHEMAS],
  ) as SchemaObject;
  assert.ok(runtimeParams, `${routeLabel(route)} params 缺少运行期 schema`);
  const runtime = derefSchema(runtimeParams) as SchemaObject;
  assertNoDiff(
    route,
    'params',
    { ...expected, properties: undefined },
    {
      ...runtime,
      properties: undefined,
    },
  );
  const expectedProperties = expected.properties || {};
  const runtimeProperties = runtime.properties || {};
  const expectedNames = Object.keys(expectedProperties).sort();
  const runtimeNames = Object.keys(runtimeProperties).sort();
  assert.deepEqual(runtimeNames, expectedNames, `${routeLabel(route)} params 属性集合不一致`);
  for (const name of expectedNames) {
    const expectedProperty = expectedProperties[name];
    const runtimeProperty = runtimeProperties[name];
    if (expectedProperty.type === 'integer') {
      assertIntegerPathParam(route, name, expectedProperty, runtimeProperty);
      continue;
    }
    assertNoDiff(route, `params.${name}`, expectedProperty, runtimeProperty);
  }
}

function findRuntimeRoute(manifest: ManifestRoute[], route: RegistryRoute) {
  return manifest.find(
    (entry) =>
      stripConstraint(entry.url) === route.path &&
      normalizeMethods(entry.methods).includes(route.method.toUpperCase()),
  );
}

/** 比较单条 registry 操作的运行期 params/querystring/body。 */
function assertRegisteredSchema(route: RegistryRoute, manifest: ManifestRoute[]) {
  const runtime = findRuntimeRoute(manifest, route);
  assert.ok(runtime, `${routeLabel(route)} 未在运行期注册（registry 与路由不一致）`);
  const schema = runtime.schema || {};
  if (route.params) assertPathParams(route, schema.params);
  else assert.equal(schema.params, undefined, `${routeLabel(route)} 运行期多出 params schema`);
  if (route.query)
    assertNoDiff(
      route,
      'querystring',
      API_SCHEMAS[route.query as keyof typeof API_SCHEMAS],
      schema.querystring,
    );
  else
    assert.equal(
      schema.querystring,
      undefined,
      `${routeLabel(route)} 运行期多出 querystring schema`,
    );
  if (route.body)
    assertNoDiff(route, 'body', API_SCHEMAS[route.body as keyof typeof API_SCHEMAS], schema.body);
  else assert.equal(schema.body, undefined, `${routeLabel(route)} 运行期多出 body schema`);
  return route.operationId;
}

/** 反向检查：覆盖范围内不得出现未登记 registry 的运行期路由（防止再次内联 schema）。 */
function assertManifestCoveredByRegistry(manifest: ManifestRoute[]) {
  for (const entry of manifest) {
    const url = stripConstraint(entry.url);
    const covered = SCOPE_PREFIXES.some((prefix) => url === prefix || url.startsWith(`${prefix}/`));
    if (!covered) continue;
    const methods = normalizeMethods(entry.methods);
    const known = API_ROUTES.some(
      (route) => route.path === url && methods.includes(route.method.toUpperCase()),
    );
    assert.ok(known, `运行期路由未登记 registry：${methods.join(',')} ${url}`);
  }
}

function assertValidationError(response: ValidationResponse, fieldPath: string) {
  assert.equal(response.statusCode, 422, response.payload);
  const body = JSON.parse(response.payload);
  assert.equal(body.error.code, 'validation_failed', response.payload);
  assert.ok(
    body.error.fieldErrors.some((entry: { path?: string }) => entry.path === fieldPath),
    `缺少 fieldErrors ${fieldPath}：${response.payload}`,
  );
}

test('4.14.0 契约漂移：6 个路由文件的 params/query/body 与 registry 一致', async (t) => {
  const context = await createB3bApp();
  t.after(() => closeB3b(context));
  const manifest = context.app.routeManifest as ManifestRoute[];
  const registryRoutes = API_ROUTES.filter(inScope);
  assert.ok(registryRoutes.length > 0, '覆盖范围内至少应有一个 registry 操作');

  const checked = registryRoutes.map((route) => assertRegisteredSchema(route, manifest));
  assertManifestCoveredByRegistry(manifest);

  // 抽样确认覆盖到本次修复的关键 operation。
  for (const operationId of [
    'resourcesVersions',
    'resourcesVersionDiff',
    'resourcesVersionRestore',
    'resourcesUpstreamKeyUpdate',
    'resourcesTvboxTemplatesUpdate',
    'hostsMetrics',
    'monitorsMetrics',
  ]) {
    assert.ok(checked.includes(operationId), `漂移测试未覆盖 ${operationId}`);
  }
});

test('4.14.0 运行期校验：资源 id 族非法字面量 422，12 位正整数仍走业务 404', async (t) => {
  const context = await createB4App({
    b4VmConfig: { enabled: false, latencyOffsetSeconds: 10 },
  });
  t.after(() => closeB4(context));

  for (const resourcePath of [
    '/api/v1/resources/abc',
    '/api/v1/resources/0',
    '/api/v1/resources/1.5',
    '/api/v1/resources/-1',
    '/api/v1/resources/01',
    '/api/v1/resources/1000000000000',
  ]) {
    assertValidationError(await context.request('GET', resourcePath), 'params.id');
  }
  assertValidationError(
    await context.request('POST', '/api/v1/resources/1/versions/abc/actions/restore'),
    'params.versionId',
  );
  assertValidationError(
    await context.request('DELETE', '/api/v1/resources/abc/ai-upstream-keys/1'),
    'params.id',
  );
  assertValidationError(
    await context.request('DELETE', '/api/v1/resources/1/ai-upstream-keys/abc'),
    'params.keyId',
  );
  // 12 位规范正整数仍是合法接受的 id（走业务 404，而不是 schema 422）。
  assert.equal((await context.request('GET', '/api/v1/resources/999999999999')).statusCode, 404);
});

test('4.14.0 运行期校验：metrics 存在实体非法 query 422，未知 id 仍 404', async (t) => {
  const context = await createB4App({
    b4VmConfig: { enabled: false, latencyOffsetSeconds: 10 },
  });
  t.after(() => closeB4(context));
  const host = seedHost(context.db, requireKey(context), { name: 'drift-metrics-host' });
  const monitor = seedMonitor(context.db, requireKey(context), {
    name: 'drift-metrics-monitor',
    type: 'http',
    target: 'http://192.0.2.7:8123/metrics',
    summary: 'http://192.0.2.7:8123',
  });

  const hostBase = `/api/v1/hosts/${host.id}/metrics`;
  assert.equal((await context.request('GET', `${hostBase}?range=24h&step=300`)).statusCode, 200);
  assertValidationError(await context.request('GET', `${hostBase}?range=2h`), 'query.range');
  for (const query of ['step=29', 'step=abc', 'step=86401', 'step=1.5']) {
    assertValidationError(await context.request('GET', `${hostBase}?${query}`), 'query.step');
  }
  const unknownHost = await context.request('GET', '/api/v1/hosts/999999/metrics?range=bogus');
  assert.equal(unknownHost.statusCode, 404, unknownHost.payload);
  assert.equal(JSON.parse(unknownHost.payload).error.code, 'not_found');

  const monitorBase = `/api/v1/monitors/${monitor.id}/metrics`;
  assert.equal((await context.request('GET', `${monitorBase}?range=1h`)).statusCode, 200);
  assertValidationError(await context.request('GET', `${monitorBase}?range=2h`), 'query.range');
  assertValidationError(await context.request('GET', `${monitorBase}?step=86401`), 'query.step');
  const unknownMonitor = await context.request('GET', '/api/v1/monitors/999999/metrics?range=2h');
  assert.equal(unknownMonitor.statusCode, 404, unknownMonitor.payload);
  assert.equal(JSON.parse(unknownMonitor.payload).error.code, 'not_found');
});
