import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as espree from 'espree';
import { parseApiRoutes } from './helpers/route-registry.js';

/*
 * P2-A handler 模块化契约测试（静态部分）。
 *
 * 迁移只改变 handler 的代码位置，不改变路由表。这里直接解析 server.js 的
 * apiRoutes 字面量，对 37 条迁移路由做 method/path/auth/绝对顺序快照，
 * 并校验模块边界（无反向 import、无 console、decodeName 单一实现）。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'server.js');
const serverSource = fs.readFileSync(serverPath, 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');

const MODULES = {
  logsHandlers: {
    file: 'src/modules/logs/handlers.js',
    factory: 'createLogsHandlers',
    handlers: ['handleTrafficStats', 'handleAccessLogs', 'handleAuditLogs'],
  },
  notificationHandlers: {
    file: 'src/modules/notifications/handlers.js',
    factory: 'createNotificationsHandlers',
    handlers: [
      'handleListNotificationChannels',
      'handleCreateNotificationChannel',
      'handleTestNotificationDraft',
      'handleTestNotificationChannel',
      'handleSetNotificationChannelEnabled',
      'handleUpdateNotificationChannel',
      'handleDeleteNotificationChannel',
      'handleListNotificationDeliveries',
    ],
  },
  subscriptionCheckHandlers: {
    file: 'src/modules/subscription-checks/handlers.js',
    factory: 'createSubscriptionChecksHandlers',
    handlers: [
      'handleSubscriptionCheckOverview',
      'handleRunAllSubscriptionChecks',
      'handleGetSubscriptionCheckRun',
      'handleRunSubscriptionCheck',
      'handleSubscriptionCheckDetail',
    ],
  },
  bookSourceCheckHandlers: {
    file: 'src/modules/book-source-checks/handlers.js',
    factory: 'createBookSourceChecksHandlers',
    handlers: [
      'handleBookSourceCheckOverview',
      'handleEstimateBookSourceCheck',
      'handlePreviewBookSourceHealthAggregate',
      'handleListBookSourceCheckRuns',
      'handleStartBookSourceCheckRun',
      'handleExportBookSourceCheckRun',
      'handleGetBookSourceCheckRun',
      'handleCancelBookSourceCheckRun',
      'handleRecheckBookSource',
      'handleBookSourceCheckDetail',
    ],
  },
  tvboxCheckHandlers: {
    file: 'src/modules/tvbox-checks/handlers.js',
    factory: 'createTvboxChecksHandlers',
    handlers: [
      'handleTvboxCheckSummary',
      'handleListTvboxCheckRuns',
      'handleStartTvboxCheckRun',
      'handleCancelTvboxCheckRun',
      'handleGetTvboxCheckDetail',
      'handlePreviewTvbox',
    ],
  },
  clientHandlers: {
    file: 'src/modules/clients/handlers.js',
    factory: 'createClientsHandlers',
    handlers: [
      'handleClientStatus',
      'handleClientLabels',
      'handleUpdateClientLabels',
      'handleClientGuide',
      'handleCopyClientGuide',
    ],
  },
};

const EXPECTED_TOTAL_ROUTES = 156;

// 历史版本 2.5.0 在 MCP server 块 #21 追加 POST /api/mcp/servers/:id/test-call，
// 基线 #21 起的迁移路由整体后移 1 位；P1a 第二轮在资源版本域末尾追加
// PUT /api/resources/:id/ai-upstream-keys/order（当前 #76），其后路由再后移 1 位。
const ROUTE_INSERT_INDEX = 21;
const APPENDED_ROUTE_INDEX = 76;
// 2.6.6 功能批：单密钥测试路由（当前 #77），其后路由再后移 1 位。
const KEY_TEST_ROUTE_INDEX = 77;
// P1a 1a：新增 POST /api/ai/models/fetch（当前 #85），其后路由再后移 1 位。
const FETCH_ROUTE_INDEX = 85;
const currentRouteIndex = (baseIndex) => {
  let shifted = baseIndex >= ROUTE_INSERT_INDEX ? baseIndex + 1 : baseIndex;
  if (shifted >= APPENDED_ROUTE_INDEX) shifted += 1;
  if (shifted >= KEY_TEST_ROUTE_INDEX) shifted += 1;
  if (shifted >= FETCH_ROUTE_INDEX) shifted += 1;
  return shifted;
};

// 相对 base commit 29c737f 的绝对位置快照：37 条迁移路由不得移动。
const EXPECTED_ROUTES = [
  {
    index: 59,
    method: 'GET',
    path: '/api/clients/status',
    auth: true,
    handler: 'clientHandlers.handleClientStatus',
  },
  {
    index: 60,
    method: 'GET',
    path: '/api/clients/labels',
    auth: true,
    handler: 'clientHandlers.handleClientLabels',
  },
  {
    index: 61,
    method: 'PUT',
    path: '/api/clients/labels',
    auth: true,
    handler: 'clientHandlers.handleUpdateClientLabels',
  },
  {
    index: 62,
    method: 'GET',
    path: '/api/clients/guide',
    auth: true,
    handler: 'clientHandlers.handleClientGuide',
  },
  {
    index: 63,
    method: 'POST',
    path: '/api/clients/guide/copy',
    auth: true,
    handler: 'clientHandlers.handleCopyClientGuide',
  },
  {
    index: 80,
    method: 'POST',
    path: '/api/tvbox/preview',
    auth: true,
    handler: 'tvboxCheckHandlers.handlePreviewTvbox',
  },
  {
    index: 106,
    method: 'GET',
    path: '/api/subscription-checks',
    auth: true,
    handler: 'subscriptionCheckHandlers.handleSubscriptionCheckOverview',
  },
  {
    index: 107,
    method: 'POST',
    path: '/api/subscription-checks/run-all',
    auth: true,
    handler: 'subscriptionCheckHandlers.handleRunAllSubscriptionChecks',
  },
  {
    index: 108,
    method: 'GET',
    path: 're:^\\/api\\/subscription-checks\\/run\\/([^/]+)$',
    auth: true,
    handler: 'subscriptionCheckHandlers.handleGetSubscriptionCheckRun',
  },
  {
    index: 109,
    method: 'POST',
    path: 're:^\\/api\\/subscription-checks\\/([^/]+)\\/run$',
    auth: true,
    handler: 'subscriptionCheckHandlers.handleRunSubscriptionCheck',
  },
  {
    index: 110,
    method: 'GET',
    path: 're:^\\/api\\/subscription-checks\\/([^/]+)$',
    auth: true,
    handler: 'subscriptionCheckHandlers.handleSubscriptionCheckDetail',
  },
  {
    index: 111,
    method: 'GET',
    path: '/api/book-source-checks',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleBookSourceCheckOverview',
  },
  {
    index: 112,
    method: 'GET',
    path: '/api/book-source-checks/estimate',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleEstimateBookSourceCheck',
  },
  {
    index: 113,
    method: 'GET',
    path: '/api/book-source-checks/aggregate-preview',
    auth: true,
    handler: 'bookSourceCheckHandlers.handlePreviewBookSourceHealthAggregate',
  },
  {
    index: 114,
    method: 'GET',
    path: '/api/book-source-checks/runs',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleListBookSourceCheckRuns',
  },
  {
    index: 115,
    method: 'POST',
    path: '/api/book-source-checks/runs',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleStartBookSourceCheckRun',
  },
  {
    index: 116,
    method: 'GET',
    path: 're:^\\/api\\/book-source-checks\\/runs\\/([^/]+)\\/export$',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleExportBookSourceCheckRun',
  },
  {
    index: 117,
    method: 'GET',
    path: 're:^\\/api\\/book-source-checks\\/runs\\/([^/]+)$',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleGetBookSourceCheckRun',
  },
  {
    index: 118,
    method: 'POST',
    path: 're:^\\/api\\/book-source-checks\\/runs\\/([^/]+)\\/cancel$',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleCancelBookSourceCheckRun',
  },
  {
    index: 119,
    method: 'POST',
    path: 're:^\\/api\\/book-source-checks\\/([^/]+)\\/check$',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleRecheckBookSource',
  },
  {
    index: 120,
    method: 'GET',
    path: 're:^\\/api\\/book-source-checks\\/([^/]+)$',
    auth: true,
    handler: 'bookSourceCheckHandlers.handleBookSourceCheckDetail',
  },
  {
    index: 121,
    method: 'GET',
    path: '/api/tvbox-checks/summary',
    auth: true,
    handler: 'tvboxCheckHandlers.handleTvboxCheckSummary',
  },
  {
    index: 122,
    method: 'GET',
    path: '/api/tvbox-checks/runs',
    auth: true,
    handler: 'tvboxCheckHandlers.handleListTvboxCheckRuns',
  },
  {
    index: 123,
    method: 'POST',
    path: '/api/tvbox-checks/runs',
    auth: true,
    handler: 'tvboxCheckHandlers.handleStartTvboxCheckRun',
  },
  {
    index: 124,
    method: 'POST',
    path: 're:^\\/api\\/tvbox-checks\\/runs\\/([^/]+)\\/cancel$',
    auth: true,
    handler: 'tvboxCheckHandlers.handleCancelTvboxCheckRun',
  },
  {
    index: 125,
    method: 'GET',
    path: 're:^\\/api\\/tvbox-checks\\/runs\\/([^/]+)$',
    auth: true,
    handler: 'tvboxCheckHandlers.handleGetTvboxCheckDetail',
  },
  {
    index: 128,
    method: 'GET',
    path: '/api/notification-channels',
    auth: true,
    handler: 'notificationHandlers.handleListNotificationChannels',
  },
  {
    index: 129,
    method: 'POST',
    path: '/api/notification-channels',
    auth: true,
    handler: 'notificationHandlers.handleCreateNotificationChannel',
  },
  {
    index: 130,
    method: 'POST',
    path: '/api/notification-channels/test',
    auth: true,
    handler: 'notificationHandlers.handleTestNotificationDraft',
  },
  {
    index: 131,
    method: 'POST',
    path: 're:^\\/api\\/notification-channels\\/(\\d+)\\/test$',
    auth: true,
    handler: 'notificationHandlers.handleTestNotificationChannel',
  },
  {
    index: 132,
    method: 'PATCH',
    path: 're:^\\/api\\/notification-channels\\/(\\d+)\\/enabled$',
    auth: true,
    handler: 'notificationHandlers.handleSetNotificationChannelEnabled',
  },
  {
    index: 133,
    method: 'PUT',
    path: 're:^\\/api\\/notification-channels\\/(\\d+)$',
    auth: true,
    handler: 'notificationHandlers.handleUpdateNotificationChannel',
  },
  {
    index: 134,
    method: 'DELETE',
    path: 're:^\\/api\\/notification-channels\\/(\\d+)$',
    auth: true,
    handler: 'notificationHandlers.handleDeleteNotificationChannel',
  },
  {
    index: 135,
    method: 'GET',
    path: '/api/notification-deliveries',
    auth: true,
    handler: 'notificationHandlers.handleListNotificationDeliveries',
  },
  {
    index: 149,
    method: 'GET',
    path: '/api/stats/traffic',
    auth: true,
    handler: 'logsHandlers.handleTrafficStats',
  },
  {
    index: 150,
    method: 'GET',
    path: '/api/logs/access',
    auth: true,
    handler: 'logsHandlers.handleAccessLogs',
  },
  {
    index: 151,
    method: 'GET',
    path: '/api/logs/audit',
    auth: true,
    handler: 'logsHandlers.handleAuditLogs',
  },
];

// 顺序无关地读取对象字面量的键名；允许对象定义在 createApp() 内部。
function findVariableInit(node, variableName) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'VariableDeclarator') {
    if (node.id?.type === 'Identifier' && node.id.name === variableName) return node.init;
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) {
        const found = findVariableInit(child, variableName);
        if (found) return found;
      }
    } else if (value && typeof value === 'object') {
      const found = findVariableInit(value, variableName);
      if (found) return found;
    }
  }
  return null;
}

function parseObjectKeys(source, variableName) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const init = findVariableInit(ast, variableName);
  assert.ok(init, `src/app.js 必须定义 ${variableName}`);
  assert.equal(init.type, 'ObjectExpression', `${variableName} 必须是对象字面量`);
  return init.properties.map((property) => property.key.name || property.key.value);
}

function listScriptFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listScriptFiles(full);
    return /\.[cm]?js$/.test(entry.name) ? [full] : [];
  });
}

const routes = parseApiRoutes(root);

test('apiRoutes 快照：总数 156，37 条迁移路由的 method/path/auth/绝对顺序不变', () => {
  assert.equal(routes.length, EXPECTED_TOTAL_ROUTES);
  for (const expected of EXPECTED_ROUTES) {
    const index = currentRouteIndex(expected.index);
    const actual = routes[index];
    assert.ok(actual, `缺少第 ${index} 条路由（基线 #${expected.index}）`);
    assert.equal(actual.method, expected.method, `#${index} method`);
    assert.equal(actual.path, expected.path, `#${index} path`);
    assert.equal(actual.auth, expected.auth, `#${index} auth`);
    assert.equal(actual.handler, expected.handler, `#${index} handler`);
  }
});

test('37 条迁移路由由 6 个模块工厂承接，且模块确实导出同名 handler', () => {
  const expectedCounts = Object.fromEntries(
    Object.entries(MODULES).map(([name, spec]) => [name, spec.handlers.length]),
  );
  const actualCounts = {};
  for (const route of routes) {
    const prefix = String(route.handler).split('.')[0];
    if (!MODULES[prefix]) continue;
    actualCounts[prefix] = (actualCounts[prefix] || 0) + 1;
  }
  assert.deepEqual(actualCounts, expectedCounts);
  assert.equal(
    Object.values(actualCounts).reduce((sum, count) => sum + count, 0),
    37,
  );

  for (const [prefix, spec] of Object.entries(MODULES)) {
    const source = fs.readFileSync(path.join(root, spec.file), 'utf8');
    assert.ok(
      source.includes(`export function ${spec.factory}(`),
      `${spec.file} 必须导出 ${spec.factory}`,
    );
    for (const handler of spec.handlers) {
      assert.ok(source.includes(`function ${handler}(`), `${spec.file} 缺少 handler ${handler}`);
      const routerRef = `${prefix}.${handler}`;
      assert.ok(
        routes.some((route) => route.handler === routerRef),
        `apiRoutes 必须引用 ${routerRef}`,
      );
    }
  }
});

test('模块边界：无反向 import、无新增 console、decodeName 单一实现', () => {
  for (const spec of Object.values(MODULES)) {
    const source = fs.readFileSync(path.join(root, spec.file), 'utf8');
    assert.ok(
      !/from\s+['"][^'"]*server\.js['"]/.test(source),
      `${spec.file} 禁止 import server.js`,
    );
    assert.ok(
      !/console\.(log|error|warn|info|debug)\s*\(/.test(source),
      `${spec.file} 不得新增日志输出`,
    );
    assert.ok(!/function\s+decodeName\s*\(/.test(source), `${spec.file} 不得复制 decodeName`);
    assert.ok(!/\btrackAccess\s*\(/.test(source), `${spec.file} 不得新增 trackAccess`);
  }

  // P3 起 decodeName 是共享 helper：server.js 不再定义，src/ 只允许一份实现。
  assert.equal(
    (serverSource.match(/function\s+decodeName\s*\(/g) || []).length,
    0,
    'server.js 不再定义 decodeName',
  );
  const handlerDepsKeys = parseObjectKeys(appSource, 'handlerDeps');
  assert.ok(handlerDepsKeys.includes('decodeName'), 'handlerDeps 必须注入 decodeName');
  assert.equal(
    handlerDepsKeys.filter((key) => key === 'decodeName').length,
    1,
    'handlerDeps 不得重复注入 decodeName',
  );

  const decodeNameFiles = listScriptFiles(path.join(root, 'src')).filter((file) =>
    /function\s+decodeName\s*\(/.test(fs.readFileSync(file, 'utf8')),
  );
  assert.deepEqual(
    decodeNameFiles.map((file) => path.relative(root, file)),
    ['src/http/route-params.js'],
    'src/ 只允许 src/http/route-params.js 定义 decodeName',
  );
  assert.match(
    appSource,
    /import\s+\{\s*decodeName\s*\}\s+from\s+['"]\.\.\/http\/route-params\.js['"]/,
    'src/app.js 必须从共享 helper 导入 decodeName',
  );

  for (const spec of Object.values(MODULES)) {
    const factoryCalls = appSource.match(new RegExp(`${spec.factory}\\((\\w+)\\)`, 'g')) || [];
    assert.deepEqual(
      factoryCalls,
      [`${spec.factory}(handlerDeps)`],
      `${spec.factory} 必须在 createApp() 只构造一次并注入 handlerDeps`,
    );
  }
});

test('server.js 不再定义迁移的 37 个 handler 与 3 个私有 helper', () => {
  const movedHandlers = Object.values(MODULES).flatMap((spec) => spec.handlers);
  assert.equal(movedHandlers.length, 37);
  for (const handler of movedHandlers) {
    assert.ok(
      !new RegExp(`function\\s+${handler}\\s*\\(`).test(serverSource),
      `server.js 仍定义了 ${handler}`,
    );
  }
  for (const helper of ['parseIdList', 'readBookSourceScope', 'parseGuideTarget']) {
    assert.ok(
      !new RegExp(`function\\s+${helper}\\s*\\(`).test(serverSource),
      `server.js 仍定义了私有 helper ${helper}`,
    );
  }
});

// 审计契约矩阵：action、targetType（字面量或表达式）与 detail 关键字段。
const AUDIT_EXPECTATIONS = [
  ['subscriptionCheckHandlers', 'subscription.check', 'subscription', ['result.check?.status']],
  [
    'subscriptionCheckHandlers',
    'subscription.check_all',
    'subscription',
    ['run.total', 'run.skippedRecent'],
  ],
  [
    'bookSourceCheckHandlers',
    'book_source.check_run',
    'book_source',
    ['run.runId', 'run.total', 'run.remaining'],
  ],
  ['bookSourceCheckHandlers', 'book_source.check_cancel', 'book_source', ['result.runId']],
  ['bookSourceCheckHandlers', 'book_source.check_single', 'book_source', ['result.check?.status']],
  [
    'bookSourceCheckHandlers',
    'book_source.export',
    'book_source',
    ['result.runId', 'result.rowCount', 'result.filterHash'],
  ],
  ['tvboxCheckHandlers', 'tvbox.check_run', 'tvbox', ['run.runId', 'run.total', 'run.resources']],
  ['tvboxCheckHandlers', 'tvbox.check_cancel', 'tvbox', ['result.runId']],
  [
    'notificationHandlers',
    'notification.create',
    'notification_channel',
    ['channelAuditState(channel.id)'],
  ],
  [
    'notificationHandlers',
    'notification.update',
    'notification_channel',
    ['channelAuditState(id)'],
  ],
  [
    'notificationHandlers',
    'notification.delete',
    'notification_channel',
    ['notificationDeleteAudit(before)'],
  ],
  [
    'notificationHandlers',
    'notification.enable',
    'notification_channel',
    ['channelAuditState(channel.id)'],
  ],
  [
    'notificationHandlers',
    'notification.disable',
    'notification_channel',
    ['channelAuditState(channel.id)'],
  ],
  [
    'notificationHandlers',
    'notification.test',
    'notification_channel',
    ['result.ok', 'result.errorKind'],
  ],
  // guide_copy 的 targetType 是请求里的 type（resource / aggregate），不是字面量 client。
  ['clientHandlers', 'client.guide_copy', 'type', ['result.kind']],
  ['clientHandlers', 'client.labels.update', 'client', ['families', 'count']],
];

function auditSourceWindow(moduleKey, action) {
  const source = fs.readFileSync(path.join(root, MODULES[moduleKey].file), 'utf8');
  const index = source.indexOf(`'${action}'`);
  assert.ok(index >= 0, `${moduleKey} 缺少审计 action ${action}`);
  return { source, window: source.slice(Math.max(0, index - 200), index + 400) };
}

test('审计 action 与 targetType 在模块内逐字保留（16 处）', () => {
  assert.equal(AUDIT_EXPECTATIONS.length, 16);
  for (const [moduleKey, action, targetType] of AUDIT_EXPECTATIONS) {
    const { window } = auditSourceWindow(moduleKey, action);
    assert.ok(
      window.includes(`targetType: '${targetType}'`) ||
        window.includes(`targetType: ${targetType},`),
      `${action} 的 targetType 必须保持 ${targetType}`,
    );
  }
});

test('审计 detail 关键字段保留，通知模块不得写入密钥字段', () => {
  for (const [moduleKey, action, , detailTokens] of AUDIT_EXPECTATIONS) {
    const { window } = auditSourceWindow(moduleKey, action);
    for (const token of detailTokens) {
      assert.ok(window.includes(token), `${action} 的 detail 缺少 ${token}`);
    }
  }
  const notificationSource = fs.readFileSync(
    path.join(root, MODULES.notificationHandlers.file),
    'utf8',
  );
  assert.ok(notificationSource.includes('unsaved: true'), '草稿测试审计必须保留 unsaved: true');
  assert.ok(
    !/headerValue|signingSecret|config\.url/.test(notificationSource),
    '通知模块不得把密钥字段写入审计',
  );
});
