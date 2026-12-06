import assert from 'node:assert/strict';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import { createStaticFixture } from './helpers/static-fixture.js';
import { createStubAuthService } from './helpers/fastify-test-app.js';
import { VERSION } from '../src/infra/config.js';

/*
 * AC-03 /deck 双挂载：同一插件同时挂根路径与 /deck；逐对比较状态、body 字节、
 * Content-Type、Cache-Control、安全头；JSON 错误体只忽略逐请求不同的 requestId。
 * 无 3xx、无 /deck/deck 双前缀。
 */
const fixture = createStaticFixture('subdeck-b1-deck-');
const app = await buildApp({ staticRoot: fixture.root, authService: createStubAuthService() });

test.after(async () => {
  await app.close();
  fixture.cleanup();
});

const COMPARE_HEADERS = [
  'content-type',
  'cache-control',
  'content-security-policy',
  'x-content-type-options',
  'referrer-policy',
  'x-frame-options',
  'permissions-policy',
];

function normalizedJson(payload) {
  const body = JSON.parse(payload);
  if (body?.error) body.error.requestId = '<requestId>';
  return body;
}

async function pair(rootUrl, deckUrl, method = 'GET') {
  const root = await app.inject({ method, url: rootUrl });
  const deck = await app.inject({ method, url: deckUrl });
  assert.equal(deck.statusCode, root.statusCode, `${method} ${deckUrl} 状态`);
  const rootType = root.headers['content-type'] || '';
  if (method !== 'HEAD' && rootType.startsWith('application/json')) {
    assert.deepEqual(normalizedJson(deck.payload), normalizedJson(root.payload), `${deckUrl} body`);
  } else {
    assert.deepEqual(deck.rawPayload, root.rawPayload, `${method} ${deckUrl} body`);
  }
  for (const header of COMPARE_HEADERS) {
    assert.equal(deck.headers[header], root.headers[header], `${method} ${deckUrl} ${header}`);
  }
  assert.equal(typeof root.headers['x-request-id'], 'string');
  assert.equal(typeof deck.headers['x-request-id'], 'string');
  assert.equal(deck.headers.location, undefined, `${deckUrl} 不得重定向`);
  assert.ok(!(deck.statusCode >= 300 && deck.statusCode < 400), `${deckUrl} 不得 3xx`);
  return { root, deck };
}

test('/health 与 /deck/health 一致', async () => {
  const { root } = await pair('/health', '/deck/health');
  assert.equal(root.statusCode, 200);
  assert.equal(root.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(root.payload), { status: 'ok', version: VERSION });
});

test('/、/deck、/deck/ 返回同一份 index.html，无重定向', async () => {
  const first = await app.inject({ method: 'GET', url: '/' });
  const second = await app.inject({ method: 'GET', url: '/deck' });
  const third = await app.inject({ method: 'GET', url: '/deck/' });
  for (const res of [first, second, third]) {
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.match(res.headers['content-security-policy'] || '', /default-src 'self'/);
    assert.equal(res.headers.location, undefined);
  }
  assert.deepEqual(second.rawPayload, first.rawPayload);
  assert.deepEqual(third.rawPayload, first.rawPayload);
});

test('静态资源、auth API、404 在根路径与 /deck 下一致', async () => {
  await pair('/assets/app.js', '/deck/assets/app.js');
  await pair('/favicon.svg', '/deck/favicon.svg');
  const rootMe = await app.inject('/api/v1/auth/me');
  const deckMe = await app.inject('/deck/api/v1/auth/me');
  const stripCsrf = (response) => {
    const body = JSON.parse(response.payload);
    delete body.data.csrfToken;
    return body;
  };
  assert.deepEqual(stripCsrf(deckMe), stripCsrf(rootMe));
  await pair('/nope', '/deck/nope');
  await pair('/api/v1/nope', '/deck/api/v1/nope');
});

test('未命中 404 语义：/deck/<非 API> 文本，/deck/api/* JSON 错误体', async () => {
  const text = await app.inject({ method: 'GET', url: '/deck/nope' });
  assert.equal(text.statusCode, 404);
  assert.equal(text.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(text.payload, 'Not Found');
  const json = await app.inject({ method: 'GET', url: '/deck/api/v1/nope' });
  assert.equal(json.statusCode, 404);
  assert.equal(json.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(JSON.parse(json.payload).error.code, 'not_found');
});

test('/deck/deck/* 返回 404，不产生双前缀', async () => {
  for (const url of ['/deck/deck/health', '/deck/deck/api/v1/auth/me', '/deck/deck/']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 404, url);
    assert.equal(res.headers.location, undefined, url);
  }
});

test('HEAD 与 405 在 /deck 下与根路径一致', async () => {
  await pair('/health', '/deck/health', 'HEAD');
  const { root, deck } = await pair('/health', '/deck/health', 'POST');
  assert.equal(root.statusCode, 405);
  assert.equal(root.headers.allow, 'GET, HEAD');
  assert.equal(deck.headers.allow, 'GET, HEAD');
  assert.equal(root.payload, 'Method Not Allowed');
});

test('/health/ 与 /deck/health/ 同为文本 404', async () => {
  for (const url of ['/health/', '/deck/health/']) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 404, url);
    assert.equal(res.payload, 'Not Found', url);
  }
});
