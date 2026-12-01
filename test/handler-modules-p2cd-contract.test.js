import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as espree from 'espree';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';
import { assertGateScriptsContract } from './helpers/gate-scripts-contract.js';
import { assertSizeExemptPolicy, SIZE_EXEMPT_PATH } from './helpers/size-exempt-policy.js';
import { parseApiRoutes as parseRegisteredRoutes } from './helpers/route-registry.js';

/*
 * P2-C/D 契约测试（静态 + 路由优先级探测）。
 *
 * 路由快照直接解析基线提交 83690f4 的 server.js，而不是自生成 fixture；
 * 只断言迁移前后的方法/路径/鉴权/绝对顺序，以及域外 handler 引用不变。
 * 探测请求打到临时 DATA_DIR 的独立实例，不读写仓库 data/。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 动态 import 域 handler 会经 logs.js/mcp-tokens.js 连锁加载 src/db.js；
// 必须先指向临时 DATA_DIR，避免打开仓库 data/subdeck.db。
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p2cd-contract-'));
process.env.DATA_DIR = dataDir;
const { db } = await import('../src/db.js');
test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const BASE_COMMIT = '83690f4';
// S6-Opt-1 显式授权升级表（任务 20261124214821-s6-opt-1-依赖健康与性能基线-含-opt，00/01 §4）：
// 只列 BASE 冻结集内本批升级的 2 项；from 必须等于 BASE 版本，to 必须等于 package.json 当前版本。
// 未列出的 devDependency 仍严格等于 BASE，不得降级、不得漂移。
const DEV_DEPENDENCY_UPGRADES = {
  eslint: { from: '10.14.0', to: '10.15.0' },
  prettier: { from: '3.9.10', to: '3.10.1' },
};
const DOMAIN_MODULES = {
  resourcesHandlers: {
    file: 'src/modules/resources/handlers.js',
    factory: 'createResourcesHandlers',
  },
  aggregatesHandlers: {
    file: 'src/modules/aggregates/handlers.js',
    factory: 'createAggregatesHandlers',
  },
  subscriptionsHandlers: {
    file: 'src/modules/subscriptions/handlers.js',
    factory: 'createSubscriptionsHandlers',
  },
};

// P4：MCP 工厂返回裸 handler 名，由 server.js 解构同名绑定，因此路由表里的
// handler 标识符与基线一致，不采用 `mcpHandlers.xxx` 前缀写法。
const MCP_MODULE = {
  file: 'src/modules/mcp/handlers.js',
  factory: 'createMcpHandlers',
};

const MCP_HANDLERS = [
  'handleListMcpServers',
  'handleCreateMcpServer',
  'handleExportMcpConfig',
  'handleMcpPublicUrl',
  'handleGetMcpServerTools',
  'handleUpdateMcpServerTools',
  'handleListMcpServerTokens',
  'handleCreateMcpServerToken',
  'handleGetMcpServer',
  'handleUpdateMcpServer',
  'handleDeleteMcpServer',
  'handleCheckMcpServer',
  'handleTestCallMcpServer',
  'handleListMcpAggregations',
  'handleCreateMcpAggregation',
  'handleGetMcpAggregationTools',
  'handleUpdateMcpAggregationTools',
  'handleListMcpAggregationTokens',
  'handleCreateMcpAggregationToken',
  'handleCheckMcpAggregation',
  'handleCreateAggregationServer',
  'handleUpdateAggregationServer',
  'handleDeleteAggregationServer',
  'handleCheckAggregationServer',
  'handleGetMcpAggregation',
  'handleUpdateMcpAggregation',
  'handleDeleteMcpAggregation',
  'handleGetMcpTools',
  'handleUpdateMcpTools',
  'handleResetMcpTools',
  'handleListMcpProfiles',
  'handleListMcpTokens',
  'handleCreateMcpToken',
  'handleMcpPreview',
  'handleMcpTokenTools',
  'handleRotateMcpToken',
  'handleRevokeMcpToken',
];

const MCP_ROUTE_INDICES = Array.from({ length: 39 }, (_, index) => index + 9);
// 基线 83690f4 的 MCP 块为 #9–#46；域外统计按基线索引排除，避免把后移路由算进去。
const BASELINE_MCP_INDEX_SET = new Set(Array.from({ length: 38 }, (_, index) => index + 9));

// 历史版本 2.5.0 在 MCP server 块 #21 追加试调用路由，基线 #21 起的路由后移 1 位。
const INSERTED_ROUTE_INDEX = 21;
const INSERTED_ROUTE = {
  method: 'POST',
  path: 're:^\\/api\\/mcp\\/servers\\/(\\d+)\\/test-call$',
  auth: true,
  handler: 'handleTestCallMcpServer',
};
// P1a 第二轮在资源版本域末尾追加额外密钥排序路由（基线 #74 之后），#75 起再后移 1 位。
const APPENDED_ROUTE_INDEX = 76;
// 2.6.6 功能批：单密钥测试路由追加在排序路由之后（当前 #77），其后路由再后移 1 位。
const KEY_TEST_ROUTE_INDEX = 77;
// P1a 1a：新增 POST /api/ai/models/fetch（当前 #85），其后路由再后移 1 位。
const FETCH_ROUTE_INDEX = 85;
const APPENDED_ROUTE = {
  method: 'PUT',
  path: 're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/order$',
  auth: true,
  handler: 'resourcesHandlers.handleReorderResourceUpstreamKeys',
};
const KEY_TEST_ROUTE = {
  method: 'POST',
  path: 're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/(\\d+)\\/test$',
  auth: true,
  handler: 'resourcesHandlers.handleTestResourceUpstreamKey',
};
const FETCH_ROUTE = {
  method: 'POST',
  path: '/api/ai/models/fetch',
  auth: true,
  handler: 'handleFetchAiModels',
};
const currentRouteIndex = (baseIndex) => {
  let shifted = baseIndex >= INSERTED_ROUTE_INDEX ? baseIndex + 1 : baseIndex;
  if (shifted >= APPENDED_ROUTE_INDEX) shifted += 1;
  if (shifted >= KEY_TEST_ROUTE_INDEX) shifted += 1;
  if (shifted >= FETCH_ROUTE_INDEX) shifted += 1;
  return shifted;
};

const DOMAIN_ROUTES = [
  [4, 'GET', '/api/resources', 'resourcesHandlers', 'handleListResources'],
  [5, 'GET', '/api/resources/validation', 'resourcesHandlers', 'handleValidateResources'],
  [6, 'POST', '/api/resources', 'resourcesHandlers', 'handleCreateResource'],
  [7, 'POST', '/api/resources/import', 'resourcesHandlers', 'handleImportResource'],
  [8, 'GET', '/api/rule-formats/preview', 'resourcesHandlers', 'handlePreviewRuleFormat'],
  [
    64,
    'GET',
    're:^\\/api\\/resources\\/([^/]+)\\/versions\\/diff$',
    'resourcesHandlers',
    'handleDiffResourceVersions',
  ],
  [
    65,
    'GET',
    're:^\\/api\\/resources\\/([^/]+)\\/versions$',
    'resourcesHandlers',
    'handleListResourceVersions',
  ],
  [
    66,
    'POST',
    're:^\\/api\\/resources\\/([^/]+)\\/versions\\/([^/]+)\\/restore$',
    'resourcesHandlers',
    'handleRestoreResourceVersion',
  ],
  [
    67,
    'POST',
    're:^\\/api\\/resources\\/(\\d+)\\/sync$',
    'resourcesHandlers',
    'handleSyncResource',
  ],
  [
    68,
    'GET',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-key$',
    'resourcesHandlers',
    'handleRevealResourceAiKey',
  ],
  [
    69,
    'GET',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-budget$',
    'resourcesHandlers',
    'handleGetResourceAiBudget',
  ],
  [
    70,
    'PUT',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-budget$',
    'resourcesHandlers',
    'handleUpdateResourceAiBudget',
  ],
  [
    71,
    'GET',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys$',
    'resourcesHandlers',
    'handleListResourceUpstreamKeys',
  ],
  [
    72,
    'POST',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys$',
    'resourcesHandlers',
    'handleCreateResourceUpstreamKey',
  ],
  [
    73,
    'PUT',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/(\\d+)$',
    'resourcesHandlers',
    'handleUpdateResourceUpstreamKey',
  ],
  [
    74,
    'DELETE',
    're:^\\/api\\/resources\\/(\\d+)\\/ai-upstream-keys\\/(\\d+)$',
    'resourcesHandlers',
    'handleDeleteResourceUpstreamKey',
  ],
  [75, 'GET', 're:^\\/api\\/resources\\/(\\d+)$', 'resourcesHandlers', 'handleGetResource'],
  [76, 'PUT', 're:^\\/api\\/resources\\/(\\d+)$', 'resourcesHandlers', 'handleUpdateResource'],
  [77, 'DELETE', 're:^\\/api\\/resources\\/(\\d+)$', 'resourcesHandlers', 'handleDeleteResource'],
  [
    78,
    'POST',
    're:^\\/api\\/resources\\/(\\d+)\\/duplicate$',
    'resourcesHandlers',
    'handleDuplicateResource',
  ],
  [
    79,
    'GET',
    're:^\\/api\\/resources\\/(\\d+)\\/availability$',
    'resourcesHandlers',
    'handleResourceAvailability',
  ],
  [83, 'GET', '/api/aggregates', 'aggregatesHandlers', 'handleListAggregates'],
  [84, 'POST', '/api/aggregates', 'aggregatesHandlers', 'handleCreateAggregate'],
  [85, 'POST', '/api/aggregates/preview', 'aggregatesHandlers', 'handlePreviewAggregate'],
  [86, 'GET', 're:^\\/api\\/aggregates\\/(\\d+)$', 'aggregatesHandlers', 'handleGetAggregate'],
  [
    87,
    'GET',
    're:^\\/api\\/aggregates\\/(\\d+)\\/profile\\/preview$',
    'aggregatesHandlers',
    'handleProfilePreview',
  ],
  [
    88,
    'GET',
    're:^\\/api\\/aggregates\\/(\\d+)\\/profile\\/download$',
    'aggregatesHandlers',
    'handleProfileDownload',
  ],
  [
    89,
    'GET',
    're:^\\/api\\/aggregates\\/(\\d+)\\/profile\\/versions$',
    'aggregatesHandlers',
    'handleProfileVersions',
  ],
  [
    90,
    'GET',
    're:^\\/api\\/aggregates\\/(\\d+)\\/profile\\/versions\\/diff$',
    'aggregatesHandlers',
    'handleProfileVersionDiff',
  ],
  [
    91,
    'POST',
    're:^\\/api\\/aggregates\\/(\\d+)\\/profile\\/versions\\/(\\d+)\\/restore$',
    'aggregatesHandlers',
    'handleProfileRestore',
  ],
  [
    92,
    'GET',
    're:^\\/api\\/aggregates\\/(\\d+)\\/ai-budget$',
    'aggregatesHandlers',
    'handleGetAggregateAiBudget',
  ],
  [
    93,
    'PUT',
    're:^\\/api\\/aggregates\\/(\\d+)\\/ai-budget$',
    'aggregatesHandlers',
    'handleUpdateAggregateAiBudget',
  ],
  [94, 'PUT', 're:^\\/api\\/aggregates\\/(\\d+)$', 'aggregatesHandlers', 'handleUpdateAggregate'],
  [
    95,
    'PATCH',
    're:^\\/api\\/aggregates\\/(\\d+)\\/enabled$',
    'aggregatesHandlers',
    'handleSetAggregateEnabled',
  ],
  [
    96,
    'DELETE',
    're:^\\/api\\/aggregates\\/(\\d+)$',
    'aggregatesHandlers',
    'handleDeleteAggregate',
  ],
  [97, 'GET', '/api/substore/overview', 'subscriptionsHandlers', 'handleSubStoreOverview'],
  [
    98,
    'GET',
    '/api/substore/subscriptions',
    'subscriptionsHandlers',
    'handleListSubStoreSubscriptions',
  ],
  [
    99,
    'POST',
    '/api/substore/subscriptions',
    'subscriptionsHandlers',
    'handleCreateSubStoreSubscription',
  ],
  [
    100,
    'POST',
    '/api/substore/subscriptions/preview',
    'subscriptionsHandlers',
    'handlePreviewSubStoreSubscription',
  ],
  [
    101,
    'POST',
    're:^\\/api\\/substore\\/subscriptions\\/(.+)\\/link$',
    'subscriptionsHandlers',
    'handleCopySubStoreSubscriptionLink',
  ],
  [
    102,
    'PATCH',
    're:^\\/api\\/substore\\/subscriptions\\/(.+)\\/enabled$',
    'subscriptionsHandlers',
    'handleSetSubStoreSubscriptionEnabled',
  ],
  [
    103,
    'GET',
    're:^\\/api\\/substore\\/subscriptions\\/(.+)$',
    'subscriptionsHandlers',
    'handleGetSubStoreSubscription',
  ],
  [
    104,
    'PUT',
    're:^\\/api\\/substore\\/subscriptions\\/(.+)$',
    'subscriptionsHandlers',
    'handleUpdateSubStoreSubscription',
  ],
  [
    105,
    'DELETE',
    're:^\\/api\\/substore\\/subscriptions\\/(.+)$',
    'subscriptionsHandlers',
    'handleDeleteSubStoreSubscription',
  ],
  [
    126,
    'PUT',
    're:^\\/api\\/resources\\/(\\d+)\\/tvbox-templates$',
    'resourcesHandlers',
    'handleUpdateTvboxTemplates',
  ],
  [
    127,
    'POST',
    're:^\\/api\\/resources\\/(\\d+)\\/tvbox-templates\\/preview$',
    'resourcesHandlers',
    'handlePreviewTvboxTemplates',
  ],
];

function parseApiRoutes(source) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  let init = null;
  for (const node of ast.body) {
    if (node.type !== 'VariableDeclaration') continue;
    for (const declaration of node.declarations) {
      if (declaration.id.type === 'Identifier' && declaration.id.name === 'apiRoutes') {
        init = declaration.init;
      }
    }
  }
  assert.ok(init, 'server.js 必须保留 apiRoutes 注册表');
  assert.equal(init.type, 'ArrayExpression');
  return init.elements.map((element, index) => {
    const props = {};
    for (const property of element.properties) {
      const key = property.key.name || property.key.value;
      const value = property.value;
      if (value.type === 'Literal') {
        props[key] = value.regex ? `re:${value.regex.pattern}` : value.value;
      } else if (value.type === 'Identifier') {
        props[key] = value.name;
      } else if (value.type === 'MemberExpression') {
        props[key] = `${value.object.name}.${value.property.name}`;
      } else {
        props[key] = `<${value.type}>`;
      }
    }
    return {
      index,
      method: props.method,
      path: props.path,
      auth: props.auth,
      handler: props.handler,
    };
  });
}

function listJsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listJsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

function countInTree(pattern) {
  const files = [path.join(root, 'server.js'), ...listJsFiles(path.join(root, 'src'))];
  let count = 0;
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const matches = source.match(pattern);
    if (matches) count += matches.length;
  }
  return count;
}

const baselineSource = execFileSync('git', ['show', `${BASE_COMMIT}:server.js`], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
});
const currentSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');
const baselineRoutes = parseApiRoutes(baselineSource);
const routes = parseRegisteredRoutes(root);

test('157 条注册表与基线逐条一致：method/path/auth/绝对索引', () => {
  assert.equal(baselineRoutes.length, 152);
  assert.equal(routes.length, 157);
  assert.equal(baselineRoutes.filter((route) => route.auth === false).length, 4);
  assert.equal(routes.filter((route) => route.auth === false).length, 4);
  assert.deepEqual(
    routes.filter((route) => route.auth === false).map((route) => route.index),
    [0, 1, 2, 3],
  );
  const inserted = routes[INSERTED_ROUTE_INDEX];
  assert.equal(inserted.method, INSERTED_ROUTE.method, '新增路由 method');
  assert.equal(inserted.path, INSERTED_ROUTE.path, '新增路由 path');
  assert.equal(inserted.auth, INSERTED_ROUTE.auth, '新增路由 auth');
  assert.equal(inserted.handler, INSERTED_ROUTE.handler, '新增路由 handler');
  const appended = routes[APPENDED_ROUTE_INDEX];
  assert.equal(appended.method, APPENDED_ROUTE.method, '追加路由 method');
  assert.equal(appended.path, APPENDED_ROUTE.path, '追加路由 path');
  assert.equal(appended.auth, APPENDED_ROUTE.auth, '追加路由 auth');
  assert.equal(appended.handler, APPENDED_ROUTE.handler, '追加路由 handler');
  const keyTest = routes[KEY_TEST_ROUTE_INDEX];
  assert.equal(keyTest.method, KEY_TEST_ROUTE.method, '单密钥测试路由 method');
  assert.equal(keyTest.path, KEY_TEST_ROUTE.path, '单密钥测试路由 path');
  assert.equal(keyTest.auth, KEY_TEST_ROUTE.auth, '单密钥测试路由 auth');
  assert.equal(keyTest.handler, KEY_TEST_ROUTE.handler, '单密钥测试路由 handler');
  const fetchRoute = routes[FETCH_ROUTE_INDEX];
  assert.equal(fetchRoute.method, FETCH_ROUTE.method, 'FetchModels method');
  assert.equal(fetchRoute.path, FETCH_ROUTE.path, 'FetchModels path');
  assert.equal(fetchRoute.auth, FETCH_ROUTE.auth, 'FetchModels auth');
  assert.equal(fetchRoute.handler, FETCH_ROUTE.handler, 'FetchModels handler');
  for (let index = 0; index < baselineRoutes.length; index += 1) {
    const expected = baselineRoutes[index];
    const actual = routes[currentRouteIndex(index)];
    assert.equal(actual.method, expected.method, `基线 #${index} method`);
    assert.equal(actual.path, expected.path, `基线 #${index} path`);
    assert.equal(actual.auth, expected.auth, `基线 #${index} auth`);
  }
});

test('68 条域外路由 handler 引用不变，46+39 条域内路由来自对应工厂', () => {
  const domain = new Map(
    DOMAIN_ROUTES.map(([index, , , prefix, handler]) => [index, { prefix, handler }]),
  );
  let external = 0;
  for (let index = 0; index < baselineRoutes.length; index += 1) {
    if (domain.has(index) || BASELINE_MCP_INDEX_SET.has(index)) continue;
    external += 1;
    assert.equal(
      routes[currentRouteIndex(index)].handler,
      baselineRoutes[index].handler,
      `基线 #${index} 域外 handler`,
    );
  }
  assert.equal(external, 68);
  for (const [index, method, routePath, prefix, handler] of DOMAIN_ROUTES) {
    const actual = routes[currentRouteIndex(index)];
    assert.equal(actual.method, method, `基线 #${index} method`);
    assert.equal(actual.path, routePath, `基线 #${index} path`);
    assert.equal(actual.auth, true, `基线 #${index} auth`);
    assert.equal(actual.handler, `${prefix}.${handler}`, `基线 #${index} handler`);
  }
});

test('三个域工厂各构造一次，模块导出全部 46 个 handler', async () => {
  for (const [prefix, spec] of Object.entries(DOMAIN_MODULES)) {
    assert.equal(
      (appSource.match(new RegExp(`${spec.factory}\\(handlerDeps\\)`, 'g')) || []).length,
      1,
      `${spec.factory} 必须只构造一次`,
    );
    assert.equal(
      (appSource.match(new RegExp(`const ${prefix} = ${spec.factory}`, 'g')) || []).length,
      1,
      `${prefix} 必须只赋值一次`,
    );
  }
  for (const [prefix, spec] of Object.entries(DOMAIN_MODULES)) {
    const handlers = await import(path.join(root, spec.file));
    assert.equal(typeof handlers[spec.factory], 'function', `${spec.file} 缺少 ${spec.factory}`);
    const built = handlers[spec.factory]({
      sendJson() {},
      sendText() {},
      sendError() {},
      readJson: async () => ({}),
      audit() {},
      publicBaseFor: () => '',
      mcpPublicInfo: () => ({}),
      decodeName: (value) => value,
      trackAccess() {},
      setAccessContext() {},
      logError() {},
      assertResourceSlugAvailable() {},
      assertAggregateSlugAvailable() {},
      budgetPayload: () => null,
      collectRuleFormatSourcesForAggregate: () => ({ sources: [], lastModified: null }),
    });
    for (const [index, , , routePrefix, handler] of DOMAIN_ROUTES) {
      if (routePrefix !== prefix) continue;
      assert.equal(typeof built[handler], 'function', `#${index} ${prefix}.${handler} 未导出`);
    }
    // P1a 第二轮追加路由的 handler 也必须由对应工厂导出。
    if (prefix === 'resourcesHandlers') {
      assert.equal(
        typeof built.handleReorderResourceUpstreamKeys,
        'function',
        `${prefix}.handleReorderResourceUpstreamKeys 未导出`,
      );
    }
  }
});

test('39 条 MCP 路由由 mcpHandlers 工厂承接，旧同名定义清零', async () => {
  assert.equal(
    (appSource.match(new RegExp(`${MCP_MODULE.factory}\\(handlerDeps\\)`, 'g')) || []).length,
    1,
    `${MCP_MODULE.factory} 必须只构造一次`,
  );
  assert.equal(
    (appSource.match(/const mcpHandlers = createMcpHandlers/g) || []).length,
    1,
    'mcpHandlers 必须只赋值一次',
  );
  const handlers = await import(path.join(root, MCP_MODULE.file));
  assert.equal(typeof handlers[MCP_MODULE.factory], 'function', `缺少 ${MCP_MODULE.factory}`);
  const built = handlers[MCP_MODULE.factory]({});
  assert.deepEqual(Object.keys(built).sort(), [...MCP_HANDLERS].sort());
  const seen = new Set();
  for (const index of MCP_ROUTE_INDICES) {
    const actual = routes[index];
    if (index === INSERTED_ROUTE_INDEX) {
      assert.equal(actual.handler, INSERTED_ROUTE.handler, '新增路由 handler');
    } else {
      const baseline = baselineRoutes[index > INSERTED_ROUTE_INDEX ? index - 1 : index];
      assert.equal(actual.handler, baseline.handler, `#${index} handler 标识符`);
    }
    assert.ok(MCP_HANDLERS.includes(actual.handler), `#${index} 不是 MCP 工厂 handler`);
    assert.equal(actual.auth, true, `#${index} auth`);
    seen.add(actual.handler);
  }
  assert.equal(seen.size, 37, '39 条路由必须命中 37 个唯一 handler');
  for (const handler of MCP_HANDLERS) {
    assert.ok(
      !new RegExp(`(?:async\\s+)?function\\s+${handler}\\s*\\(`).test(currentSource),
      `server.js 仍定义 ${handler}`,
    );
  }
});

const LEGACY_RESOURCE_HANDLERS = [
  'handleListResources',
  'handleValidateResources',
  'handleCreateResource',
  'handleImportResource',
  'handleGetResource',
  'handleUpdateResource',
  'handleDeleteResource',
  'handleDuplicateResource',
  'handleResourceAvailability',
  'handleListResourceVersions',
  'handleDiffResourceVersions',
  'handleRestoreResourceVersion',
  'handleSyncResource',
  'handleRevealResourceAiKey',
  'handleGetResourceAiBudget',
  'updateResourceAiBudgetHandler',
  'handleListResourceUpstreamKeys',
  'handleCreateResourceUpstreamKey',
  'handleUpdateResourceUpstreamKey',
  'handleDeleteResourceUpstreamKey',
  'handleUpdateTvboxTemplates',
  'handlePreviewTvboxTemplates',
  'handlePreviewRuleFormat',
  'handleListAggregates',
  'handleGetAggregate',
  'handlePreviewAggregate',
  'handleCreateAggregate',
  'handleUpdateAggregate',
  'handleSetAggregateEnabled',
  'handleDeleteAggregate',
  'handleProfilePreview',
  'handleProfileDownload',
  'handleProfileVersions',
  'handleProfileVersionDiff',
  'handleProfileRestore',
  'handleGetAggregateAiBudget',
  'handleUpdateAggregateAiBudget',
];

const SHARED_HELPERS = [
  'aggregateConflictsWithResource',
  'assertResourceSlugAvailable',
  'assertAggregateSlugAvailable',
  'budgetPayload',
  'collectRuleFormatSourcesForAggregate',
  'serializeResource',
  'requireAiModelResource',
  'budgetUsagePreview',
  'enrichLegacyAggregateSubscriptions',
  'handleUpdateResourceAiBudget',
];

function assertLegacyHandlersRemoved() {
  for (const name of LEGACY_RESOURCE_HANDLERS) {
    assert.equal(
      (currentSource.match(new RegExp(`function ${name}\\(`, 'g')) || []).length,
      0,
      `server.js 仍定义 ${name}`,
    );
  }
}

function assertSingleImplementations() {
  for (const name of SHARED_HELPERS) {
    assert.equal(
      countInTree(new RegExp(`function ${name}\\(`, 'g')),
      1,
      `${name} 必须全仓唯一实现`,
    );
  }
}

test('server.js 删除旧 handler 且净减少超过 600 行；共享 helper 单一实现', () => {
  const baselineLines = baselineSource.split('\n').length;
  const currentLines = currentSource.split('\n').length;
  assert.ok(
    currentLines <= baselineLines - 600,
    `server.js ${currentLines} 行，基线 ${baselineLines} 行`,
  );
  assertLegacyHandlersRemoved();
  assertSingleImplementations();
});

test('模块边界：无 server.js 反向 import、域间互不 import、无 SQL/fetch/console', () => {
  const resourcesFiles = listJsFiles(path.join(root, 'src/modules/resources'));
  const aggregateFiles = listJsFiles(path.join(root, 'src/modules/aggregates'));
  const subscriptionFiles = listJsFiles(path.join(root, 'src/modules/subscriptions'));
  assert.ok(resourcesFiles.length >= 5);
  assert.ok(aggregateFiles.length >= 4);
  assert.ok(subscriptionFiles.length >= 7);
  for (const file of resourcesFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/aggregates/, `${file} 跨域 import aggregates`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/, file);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  for (const file of aggregateFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/resources/, `${file} 跨域 import resources`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\(|trackAccess\()/, file);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  for (const file of subscriptionFiles) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /from\s+['"][^'"]*server\.js['"]/, `${file} 反向 import server.js`);
    assert.doesNotMatch(source, /modules\/(?:resources|aggregates)/, `${file} 跨域 import`);
    assert.doesNotMatch(source, /(?:node:sqlite|Database|\.prepare\()/, `${file} 直接 SQL`);
    assert.doesNotMatch(source, /(?:^|[^\w.])fetch\(/m, `${file} 直接 fetch`);
    assert.doesNotMatch(source, /\bconsole\./, `${file} 直接 console`);
  }
  // Sub-Store adapter 属于共享基础设施，不得迁入订阅模块或在此重写。
  assert.ok(fs.existsSync(path.join(root, 'src/substore.js')));
  assert.equal(
    listJsFiles(path.join(root, 'src/modules/subscriptions')).filter((file) =>
      /adapter|substore/i.test(path.basename(file)),
    ).length,
    0,
  );
});

const NODE_ENGINE = '>=26.13.0';

// R0 授权改动白名单：docs/** 其余文件（已提交 diff 或未提交/未跟踪改动）一律失败。
const DOCS_ALLOWED_CHANGES = new Set([
  // P9 2.0.0 发布明确授权：文档标题版本对齐 2.0.0（01-requirements.md §2）。
  'docs/ai-model-types.md',
  'docs/ai-assistant-mcp.md',
  'docs/coding-standards.md',
  'docs/test-data-fixture.md',
  // 2026-11-13 文档规范化（01-requirements.md AC-22 修正）：历史文档归档与索引/架构/用法新增。
  'docs/README.md',
  'docs/architecture.md',
  'docs/pipeline-artifacts.md',
  // S1 门禁整顿：新增技术债清单。
  'docs/tech-debt.md',
  'docs/reports/ui-audit-2026-11-13.md',
  // S6-8 收官核验：新增时点收官报告（任务 20261124210201-s6-8-收官核验与报告 授权）。
  'docs/reports/s6-closing-2026-11-25.md',
  // S6-Opt-1 依赖健康与性能基线：新增时点基线报告（任务 20261124214821-s6-opt-1-依赖健康与性能基线-含-opt 授权）。
  'docs/reports/s6-opt-1-baseline-2026-11-25.md',
  // S6-Opt-3 慢接口与启动优化：新增时点优化报告（任务 20261124235149-s6-opt-3-慢接口与启动优化-含-opt 授权）。
  'docs/reports/s6-opt-3-report-2026-11-25.md',
  'docs/usage.md',
  // 2026-12-01 用户要求新增代理订阅快照兜底方案草稿（draft，待研发任务）。
  'docs/subscription-content-fallback.md',
  'docs/archive/product-mcp-and-ai-tools-1.31.md',
  'docs/archive/product-mcp-gateway-next.md',
  'docs/archive/refactor-baseline.md',
  'docs/archive/refactor-plan.md',
  'docs/archive/relay-qa-review-2026-11-04.html',
  // 旧路径（更早的 BASE 上真实存在，归档 rename 后 diff 仍会列出删除）。
  'docs/product-mcp-gateway-next.md',
  'docs/refactor-plan.md',
  'docs/screenshots/resources.png',
  'docs/screenshots/aggregates.png',
  'docs/screenshots/editor.png',
  'docs/screenshots/settings.png',
  'docs/screenshots/ai.png',
  'docs/screenshots/mobile.png',
]);

function changedDocsFiles() {
  // `git diff BASE` 覆盖 BASE..HEAD 的已提交变化与工作区已跟踪文件的未提交改动。
  const tracked = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, '--', 'docs'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  // 未跟踪的新文件不会被 `git diff` 捕获，单独用 ls-files 覆盖。
  const untracked = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '--', 'docs'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function assertDocsWhitelist() {
  const unexpected = changedDocsFiles().filter((file) => !DOCS_ALLOWED_CHANGES.has(file));
  assert.deepEqual(
    unexpected,
    [],
    `docs/** 仅允许 R0 授权文件变化：${[...DOCS_ALLOWED_CHANGES].join(', ')}`,
  );
}

function dockerfileFromLines(text) {
  return text.split('\n').filter((line) => line.startsWith('FROM '));
}

const R1_SCRIPTS = new Set([
  'dev:web',
  'typecheck',
  'build:web',
  'test:web',
  'e2e',
  'test:ui',
  'gate:dev',
  'gate:test',
  // S1 门禁整顿：test 脚本默认使用临时 DATA_DIR（纵深防御），允许变化。
  'test',
  // S3-5b：lint 基线机制移除，lint:baseline 必须删除（下方单独断言）。
  'lint:baseline',
]);
// 上面放行的是字符串写法；test / gate:dev / gate:test 的实际步骤由
// assertGateScriptsContract 结构断言（S2a），不得因放行而漏掉 lint、e2e 等步骤。

function assertFrontendRemoved() {
  const changed = execFileSync(
    'git',
    [
      'status',
      '--porcelain',
      '--',
      'data',
      '.testdata',
      '.quality',
      'docker',
      'nginx',
      `:(exclude)${SIZE_EXEMPT_PATH}`,
      // 分层白名单由 lint 的分层检查约束（只减不增、过期即失败，S3-6c），不在本冻结范围内。
      ':(exclude).quality/layer-allowlist.json',
    ],
    { cwd: root, encoding: 'utf8' },
  ).trim();
  assert.equal(changed, '');
  assertSizeExemptPolicy(root);
  // R1 删除全部旧前端源文件；public/ 只保留本地构建产物（已 gitignore）。
  const trackedPublic = execFileSync('git', ['ls-files', 'public'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  assert.equal(trackedPublic, '', 'public/ 下不得再跟踪旧前端文件');
}

function baseJson(file) {
  return JSON.parse(
    execFileSync('git', ['show', `${BASE_COMMIT}:${file}`], { cwd: root, encoding: 'utf8' }),
  );
}

function assertPackageBaseline() {
  const basePackage = baseJson('package.json');
  const currentPackage = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // R1 只新增前端构建/测试脚本并移除旧的 test:ui；既有后端脚本不得变化。
  for (const [name, value] of Object.entries(basePackage.scripts)) {
    if (R1_SCRIPTS.has(name)) continue;
    assert.equal(currentPackage.scripts[name], value, `package.json scripts.${name} 不得修改`);
  }
  for (const name of ['dev:web', 'typecheck', 'build:web', 'test:web', 'e2e']) {
    assert.equal(typeof currentPackage.scripts[name], 'string', `缺少 scripts.${name}`);
  }
  assert.equal(currentPackage.scripts['test:ui'], undefined, '旧 test:ui 脚本应移除');
  assert.equal(currentPackage.scripts['lint:baseline'], undefined, 'lint:baseline 脚本应移除');
  assert.deepEqual(currentPackage.dependencies ?? {}, basePackage.dependencies ?? {});
  for (const [name, version] of Object.entries(basePackage.devDependencies ?? {})) {
    const upgrade = DEV_DEPENDENCY_UPGRADES[name];
    if (upgrade) {
      assert.equal(version, upgrade.from, `devDependencies.${name} 基线版本与升级表 from 不一致`);
      assert.equal(
        currentPackage.devDependencies?.[name],
        upgrade.to,
        `devDependencies.${name} 必须等于显式授权升级版本`,
      );
      continue;
    }
    assert.equal(
      currentPackage.devDependencies?.[name],
      version,
      `devDependencies.${name} 不得降级或漂移`,
    );
  }
  assert.equal(currentPackage.engines.node, NODE_ENGINE);
  assertDocsWhitelist();
}

function assertLockBaseline() {
  const baseLock = baseJson('package-lock.json');
  const currentLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.deepEqual(
    currentLock.packages[''].dependencies ?? {},
    baseLock.packages[''].dependencies ?? {},
  );
  for (const [name, version] of Object.entries(baseLock.packages[''].devDependencies ?? {})) {
    const upgrade = DEV_DEPENDENCY_UPGRADES[name];
    if (upgrade) {
      assert.equal(
        version,
        upgrade.from,
        `锁文件 devDependencies.${name} 基线版本与升级表 from 不一致`,
      );
      assert.equal(
        currentLock.packages[''].devDependencies?.[name],
        upgrade.to,
        `锁文件 devDependencies.${name} 必须等于显式授权升级版本`,
      );
      continue;
    }
    assert.equal(
      currentLock.packages[''].devDependencies?.[name],
      version,
      `锁文件 devDependencies.${name} 不得降级或漂移`,
    );
  }
  assert.equal(currentLock.packages[''].engines.node, NODE_ENGINE);
}

function assertDockerfileBaseline() {
  const currentDockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.deepEqual(dockerfileFromLines(currentDockerfile), [
    'FROM node:26.13.0-alpine AS substore',
    'FROM node:26.13.0-alpine AS web',
    'FROM node:26.13.0-alpine',
  ]);
  assert.match(currentDockerfile, /^RUN npm ci$/m, '前端构建阶段必须 npm ci');
  assert.match(currentDockerfile, /^RUN npm run build:web$/m, '前端构建阶段必须产出 public/');
  assert.match(
    currentDockerfile,
    /^COPY --from=web \/app\/public \.\/public$/m,
    '运行阶段必须从构建阶段复制 public/',
  );
  const runtime = currentDockerfile.slice(
    currentDockerfile.lastIndexOf('FROM node:26.13.0-alpine'),
  );
  assert.doesNotMatch(runtime, /^COPY web /m, '运行阶段不得复制前端源码');
  assert.doesNotMatch(runtime, /node_modules/, '运行阶段不得携带前端 node_modules');
}

test('R1：旧前端已从 public/ 移除，数据/质量/部署基线冻结；后端依赖与脚本不漂移', () => {
  assertFrontendRemoved();
  assertPackageBaseline();
  assertLockBaseline();
  assertDockerfileBaseline();
});

test('路由优先级与边界探测：字面量、正则、尾斜杠、错误 method、/deck 别名', async (t) => {
  const instance = await startSyntheticInstance({ preload: false });
  t.after(() => instance.dispose());
  const unauth = await instance.request('/api/resources', { auth: false });
  assert.equal(unauth.status, 401);
  assert.deepEqual(unauth.body, { error: { message: '请先登录', code: 'unauthorized' } });
  await instance.login();

  const probes = [
    ['GET', '/api/resources/validation', 200, null],
    ['GET', '/api/resources/abc', 404, '接口不存在'],
    ['GET', '/api/aggregates/abc', 404, '接口不存在'],
    ['GET', '/api/resources/abc/versions', 400, '请求参数无效'],
    ['GET', '/api/resources/abc/versions/diff', 400, '请求参数无效'],
    ['GET', '/api/resources/', 404, '接口不存在'],
    ['GET', '/api/aggregates/', 404, '接口不存在'],
    ['DELETE', '/api/resources', 404, '接口不存在'],
    ['POST', '/api/resources/validation', 404, '接口不存在'],
    ['GET', '/api/aggregates/preview', 404, '接口不存在'],
    ['GET', '/api/resources/validation?x=1', 200, null],
  ];
  for (const [method, pathname, status, message] of probes) {
    const result = await instance.request(pathname, { method });
    assert.equal(result.status, status, `${method} ${pathname} 状态`);
    if (message) assert.equal(result.body?.error?.message, message, `${method} ${pathname} 文案`);
  }

  const literal = await instance.request('/api/resources/validation');
  assert.ok(
    Array.isArray(literal.body?.items) || literal.body?.summary,
    'validation 必须命中校验路由',
  );
  const alias = await instance.request('/deck/api/resources');
  assert.equal(alias.status, 200, alias.text.slice(0, 200));
  assert.ok(Array.isArray(alias.body?.items));
});

test('S2a：scripts.test 与 gate:dev / gate:test 实际执行步骤完整', async () => {
  await assertGateScriptsContract(root);
});
