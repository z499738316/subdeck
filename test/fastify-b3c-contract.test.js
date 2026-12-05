/* B3c-AC-09：契约 registry/OpenAPI、认证/CSRF/404/405/422/429、Location 前缀。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { API_ROUTES, API_SCHEMAS } from '../src/http/fastify/contracts/index.js';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.js';
import { createFetchStub, createSubstoreStub, responseText } from './helpers/b3c-stubs.js';
import { bookSource, seedBookSourceResource } from './helpers/b3c-seed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B3C_PREFIXES = [
  '/api/v1/check-runs',
  '/api/v1/subscription-checks',
  '/api/v1/book-source-checks',
  '/api/v1/tvbox-checks',
  '/api/v1/tvbox/preview',
  '/api/v1/ai/usage',
  '/api/v1/ai/models/actions/',
];

function isB3c(routePath) {
  return B3C_PREFIXES.some((prefix) => routePath === prefix || routePath.startsWith(prefix));
}

function paramPath(routePath) {
  return routePath.replace(':id', 'sub-x').replace(':hash', 'a'.repeat(40));
}

async function makeApp(t) {
  const ctx = await createB3cApp({
    substoreClient: createSubstoreStub([]),
    fetchImpl: createFetchStub(() => responseText('ok')).fetchImpl,
  });
  t.after(() => closeB3c(ctx));
  return ctx;
}

test('registry：157 操作/120 路径，B3c 恰 17，全部受保护、无 csrf:false/HEAD/accessLog', async (t) => {
  assert.equal(API_ROUTES.length, 157);
  const b3c = API_ROUTES.filter((route) => isB3c(route.path));
  assert.equal(b3c.length, 17);
  assert.equal(new Set(b3c.map((route) => route.path)).size, 16);
  const ctx = await makeApp(t);
  const apiRoutes = ctx.app.routeManifest.filter((route) => /\/api\/v1\//.test(route.url));
  const root = apiRoutes.filter((route) => route.url.startsWith('/api/v1/'));
  const deck = apiRoutes.filter((route) => route.url.startsWith('/deck/api/v1/'));
  assert.equal(root.length, 157);
  assert.equal(deck.length, 157);
  for (const route of ctx.app.routeManifest) {
    if (!isB3c(route.url.replace('/deck', ''))) continue;
    assert.notEqual(route.config?.auth, false, `${route.url} 不得公开`);
    assert.notEqual(route.config?.csrf, false, `${route.url} 不得免 CSRF`);
    assert.notEqual(route.config?.accessLog, true, `${route.url} 不得 accessLog`);
    assert.equal(route.methods.includes('HEAD'), false, `${route.url} 不得有 HEAD`);
    assert.ok(route.schema, `${route.url} 缺少 schema`);
  }
  for (const name of [
    'CheckRunView',
    'CheckRunResponse',
    'CheckRunListResponse',
    'SubscriptionOverviewResponse',
    'BookSourceListResponse',
    'BookSourceDetailResponse',
    'TvboxSummaryResponse',
    'TvboxPreviewResponse',
    'AiUsageResponse',
    'AiModelTestResponse',
    'AiModelFetchResponse',
  ]) {
    assert.ok(API_SCHEMAS[name], name);
  }
});

test('17 条 B3c 操作未登录 401；跨站写 403；GET 不因 CSRF 被拦', async (t) => {
  const ctx = await makeApp(t);
  for (const route of API_ROUTES.filter((item) => isB3c(item.path))) {
    const response = await ctx.app.inject({
      method: route.method,
      url: paramPath(route.path),
      headers:
        route.method === 'GET'
          ? {}
          : { 'content-type': 'application/json', origin: 'http://localhost' },
      payload: route.method === 'GET' ? undefined : '{}',
    });
    assert.equal(response.statusCode, 401, `${route.method} ${route.path} → ${response.payload}`);
    assert.equal(json(response).error.code, 'unauthorized');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.ok(response.headers['x-request-id']);
  }
  const csrf = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'subscription', scope: { mode: 'all' } },
    headers: { origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(csrf.statusCode, 403);
  assert.equal(json(csrf).error.code, 'csrf_origin_mismatch');
  const get = await ctx.request('GET', '/api/v1/check-runs', {
    headers: { origin: 'https://evil.example.test', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(get.statusCode, 200);
});

test('405 带 Allow、旧 /api 404、422 details 只含白名单', async (t) => {
  const ctx = await makeApp(t);
  const id = 'bs-test-1';
  const allow = await ctx.request('DELETE', `/api/v1/check-runs/${id}`);
  assert.equal(allow.statusCode, 405, allow.payload);
  assert.ok(String(allow.headers.allow).includes('GET'));
  const allowCancel = await ctx.request('GET', `/api/v1/check-runs/${id}/actions/cancel`);
  assert.equal(allowCancel.statusCode, 405);
  assert.equal(String(allowCancel.headers.allow), 'POST');
  for (const [method, url] of [
    ['GET', '/api/book-source-checks/runs'],
    ['POST', '/api/book-source-checks/runs'],
    ['GET', '/api/tvbox-checks/summary'],
    ['GET', '/api/ai/usage'],
    ['POST', '/api/ai/models/test'],
    ['GET', '/api/subscription-checks/run/1'],
  ]) {
    const res = await ctx.app.inject({
      method,
      url,
      headers: { cookie: ctx.cookie, 'content-type': 'application/json' },
      payload: method === 'POST' ? '{}' : undefined,
    });
    assert.equal(res.statusCode, 404, `${method} ${url} → ${res.payload}`);
  }
  const unknownQuery = await ctx.request('GET', '/api/v1/check-runs?surprise=1');
  assert.equal(unknownQuery.statusCode, 422);
  assert.equal(json(unknownQuery).error.code, 'unknown_query_parameter');
  assert.equal(json(unknownQuery).error.details.parameter, 'surprise');
  const missingExport = await ctx.request('GET', '/api/v1/check-runs/bs-test-1/export');
  assert.equal(missingExport.statusCode, 422);
  assert.equal(json(missingExport).error.fieldErrors[0].path, 'query.format');
});

test('Location 带当前挂载前缀（根与 /deck）', async (t) => {
  const ctx = await makeApp(t);
  seedBookSourceResource(ctx.db, {
    name: '合集',
    sources: [bookSource('源', 'https://s.example.test/a')],
  });
  const root = await ctx.request('POST', '/api/v1/check-runs', {
    body: { type: 'book-source', scope: { mode: 'all' } },
  });
  assert.equal(root.statusCode, 202, root.payload);
  assert.equal(root.headers.location, `/api/v1/check-runs/${json(root).data.id}`);
  await ctx.request('POST', `/api/v1/check-runs/${json(root).data.id}/actions/cancel`);
  const deck2 = await ctx.app.inject({
    method: 'POST',
    url: '/deck/api/v1/check-runs',
    headers: { 'content-type': 'application/json', cookie: ctx.cookie, origin: 'http://localhost' },
    payload: JSON.stringify({ type: 'book-source', scope: { mode: 'all' } }),
  });
  assert.equal(deck2.statusCode, 202, deck2.payload);
  assert.equal(deck2.headers.location, `/deck/api/v1/check-runs/${json(deck2).data.id}`);
});

test('OpenAPI：120 路径/157 操作（B3c 16 路径/17 操作）、无 /deck、CSV content、pricing 恰一条', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'contracts/openapi.json'), 'utf8'));
  assert.match(doc.openapi, /^3\.1/);
  const operations = Object.values(doc.paths).reduce(
    (sum, item) => sum + Object.keys(item).length,
    0,
  );
  assert.equal(Object.keys(doc.paths).length, 120);
  assert.equal(operations, 157);
  assert.equal(
    Object.keys(doc.paths).some((item) => item.startsWith('/deck')),
    false,
  );
  const b3cPaths = Object.keys(doc.paths).filter((item) => {
    const relative = item;
    return (
      relative.startsWith('/api/v1/check-runs') ||
      relative.startsWith('/api/v1/subscription-checks') ||
      relative.startsWith('/api/v1/book-source-checks') ||
      relative === '/api/v1/tvbox-checks/summary' ||
      relative === '/api/v1/tvbox/preview' ||
      relative.startsWith('/api/v1/ai/usage') ||
      relative.startsWith('/api/v1/ai/models/actions/')
    );
  });
  assert.equal(b3cPaths.length, 16);
  const exportResponse = doc.paths['/api/v1/check-runs/{id}/export'].get.responses['200'];
  assert.ok(exportResponse.content['text/csv']);
  const componentDetails = Object.keys(
    doc.components.schemas.ApiError.properties.error.properties.details.properties,
  ).sort();
  assert.deepEqual(componentDetails, [
    'activeRunId',
    'index',
    'length',
    'missing',
    'nextAllowedAt',
    'parameter',
    'reason',
    'reasons',
    'status',
    'tool',
    'type',
  ]);
  const pricing = API_ROUTES.filter((route) => route.path === '/api/v1/ai/pricing/preview');
  assert.equal(pricing.length, 1);
  assert.ok(doc.paths['/api/v1/ai/pricing/preview'].post);
});
