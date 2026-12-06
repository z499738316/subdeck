// B6a 路由集合快照公共断言：buildApp().routeManifest 的 {method,path,auth} 集合，
// 不锁绝对顺序。四个历史快照文件共用同一套断言，避免四份漂移。
import assert from 'node:assert/strict';

function assertApiRoutes(tuples, apiRoot, apiDeck, { API_ROUTES, keyOf }) {
  assert.equal(apiRoot.length, 159, '157 registry 操作 + 2 个 HEAD 下载别名');
  assert.equal(apiDeck.length, 159);
  assert.deepEqual(
    apiDeck.map((item) => keyOf(item).replace('/deck/api/v1/', '/api/v1/')).sort(),
    apiRoot.map(keyOf).sort(),
    '/deck/api/v1 必须是根 API 的同构副本',
  );
  const registry = new Set(API_ROUTES.map((route) => `${route.method} ${route.path}`));
  assert.equal(registry.size, 157);
  for (const op of apiRoot) {
    if (op.method === 'HEAD' && /\/offline-package$|\/install-script$/.test(op.path)) continue;
    assert.ok(registry.has(keyOf(op)), `manifest 多出未登记操作：${keyOf(op)}`);
  }
  for (const op of registry) {
    assert.ok(
      apiRoot.some((item) => keyOf(item) === op),
      op,
    );
  }
}

function assertHeadAliases(apiRoot, { keyOf }) {
  assert.deepEqual(
    apiRoot
      .filter((item) => item.method === 'HEAD')
      .map(keyOf)
      .sort(),
    ['HEAD /api/v1/hosts/:id/install-script', 'HEAD /api/v1/hosts/:id/offline-package'],
  );
}

function assertAuthSurface(apiRoot, apiDeck, { keyOf }) {
  const authOps = new Set([
    'POST /api/v1/auth/setup',
    'POST /api/v1/auth/login',
    'POST /api/v1/auth/logout',
    'GET /api/v1/auth/me',
  ]);
  assert.deepEqual(
    apiRoot
      .filter((op) => op.auth === false)
      .map(keyOf)
      .sort(),
    [...authOps].sort(),
    '只有 auth 四端点允许免登录',
  );
  for (const op of apiRoot) {
    if (!authOps.has(keyOf(op))) assert.notEqual(op.auth, false, `${keyOf(op)} 管理面必须受保护`);
    assert.equal(op.external, false, `${keyOf(op)} 不得标记 external`);
    assert.equal(op.accessLog, op.path === '/api/v1/ai/chat', `${keyOf(op)} accessLog`);
  }
  for (const op of apiDeck) {
    if (!authOps.has(keyOf(op).replace('/deck/api/v1/', '/api/v1/'))) {
      assert.notEqual(op.auth, false, `${keyOf(op)} 管理面必须受保护`);
    }
  }
}

function assertHealthAndPublic(tuples, { keyOf, expand, HTTP_METHODS, PUBLIC_FAMILIES }) {
  const health = tuples.filter((item) => item.path === '/health');
  assert.deepEqual(health.map(keyOf).sort(), expand(HTTP_METHODS, ['/health']));
  assert.ok(health.every((item) => item.auth === false));
  assert.deepEqual(
    tuples
      .filter((item) => item.path === '/deck/health')
      .map(keyOf)
      .sort(),
    expand(HTTP_METHODS, ['/deck/health']),
  );
  const publicTuples = tuples.filter((item) => PUBLIC_FAMILIES.includes(item.path));
  assert.deepEqual(publicTuples.map(keyOf).sort(), expand(['GET', 'HEAD'], PUBLIC_FAMILIES));
  assert.ok(publicTuples.every((item) => item.auth === false && item.accessLog === true));
  assert.equal(
    tuples.some((item) => item.path.startsWith('/deck/sub/')),
    false,
    '公开订阅不得双挂载 /deck',
  );
}

function assertExternal(tuples, { keyOf, expand, HTTP_METHODS }) {
  const external = tuples.filter(
    (item) =>
      (item.path.startsWith('/api/host/') ||
        item.path.startsWith('/i') ||
        item.path.startsWith('/status-page') ||
        item.path === '/cc' ||
        item.path === '/cc/*' ||
        item.path === '/mcp' ||
        item.path === '/mcp/*') &&
      !item.path.startsWith('/deck'),
  );
  assert.deepEqual(
    external.map(keyOf).sort(),
    expand(HTTP_METHODS, [
      '/api/v1/host/report',
      '/api/v1/host/report/*',
      '/api/v1/host/agent/:version/:file',
      '/api/v1/host/agent',
      '/api/v1/host/agent/*',
      '/i',
      '/i/:id',
      '/i/*',
      '/status-page',
      '/status/:slug',
      '/status/*',
      '/cc',
      '/cc/*',
      '/mcp',
      '/mcp/*',
    ]),
  );
  assert.ok(external.every((item) => item.auth === false && item.external === true));
}

function assertStatic(tuples, { keyOf, expand }) {
  assert.deepEqual(
    tuples
      .filter((item) => item.path === '/' || item.path === '/*')
      .map(keyOf)
      .sort(),
    expand(['GET', 'HEAD'], ['/', '/*']),
  );
  assert.deepEqual(
    tuples
      .filter((item) => item.path === '/deck' || item.path === '/deck/*')
      .map(keyOf)
      .sort(),
    expand(['GET', 'HEAD'], ['/deck', '/deck/*']),
  );
}

function assertDeckCopies(tuples, { keyOf, expand, HTTP_METHODS }) {
  const deckOnly = tuples.filter(
    (item) => item.path.startsWith('/deck') && !item.path.startsWith('/deck/api/v1/'),
  );
  assert.equal(deckOnly.length, 88, 'health/host/i/status/静态的 /deck 副本');
  assert.deepEqual(
    deckOnly
      .filter((item) => item.path.startsWith('/deck/api/host'))
      .map(keyOf)
      .sort(),
    expand(HTTP_METHODS, [
      '/deck/api/v1/host/report',
      '/deck/api/v1/host/report/*',
      '/deck/api/v1/host/agent/:version/:file',
      '/deck/api/v1/host/agent',
      '/deck/api/v1/host/agent/*',
    ]),
  );
}

function assertNoLegacy(tuples, keyOf) {
  for (const item of tuples) {
    if (item.path.startsWith('/api/')) {
      assert.ok(
        item.path.startsWith('/api/v1/') || item.path.startsWith('/api/host/'),
        `旧 /api 管理路径不得注册：${keyOf(item)}`,
      );
    }
    if (item.path.startsWith('/deck/api/')) {
      assert.ok(
        item.path.startsWith('/deck/api/v1/') || item.path.startsWith('/deck/api/host/'),
        `旧 /deck/api 管理路径不得注册：${keyOf(item)}`,
      );
    }
  }
}

export function assertB6aRouteManifest(tuples, deps) {
  const apiRoot = tuples.filter((item) => item.path.startsWith('/api/v1/'));
  const apiDeck = tuples.filter((item) => item.path.startsWith('/deck/api/v1/'));
  assertApiRoutes(tuples, apiRoot, apiDeck, deps);
  assertHeadAliases(apiRoot, deps);
  assertAuthSurface(apiRoot, apiDeck, deps);
  assertHealthAndPublic(tuples, deps);
  assertExternal(tuples, deps);
  assertStatic(tuples, deps);
  assertDeckCopies(tuples, deps);
  assertNoLegacy(tuples, deps.keyOf);
}
