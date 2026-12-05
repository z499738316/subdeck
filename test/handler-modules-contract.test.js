import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as espree from 'espree';
import { initDb } from '../src/platform/db.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';
import { assertB6aRouteManifest } from './helpers/b6a-route-manifest.js';

/*
 * P2-A handler 模块化契约测试（静态部分）+ B6a 路由集合快照。
 *
 * 生产入口已切到 Fastify：路由快照改为 buildApp().routeManifest 的
 * {method,path,auth} 集合（不锁绝对顺序）；旧 apiRoutes 只保留模块边界/
 * 审计 action 等存量断言，直到 B7 删除旧层。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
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
};

/* ------------------------------ B6a 路由集合 ------------------------------ */

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const PUBLIC_FAMILIES = [
  '/sub/*',
  '/profile/*',
  '/rules/*',
  '/tvbox/*',
  '/booksource/*',
  '/opml/*',
  '/raw/*',
];

function stripConstraint(url) {
  return url.replace(/\([^)]*\)/g, '');
}

function tuplesOf(app) {
  const tuples = [];
  for (const route of app.routeManifest) {
    for (const method of route.methods) {
      tuples.push({
        method,
        path: stripConstraint(route.url),
        auth: route.config?.auth,
        accessLog: route.config?.accessLog === true,
        external: route.config?.external === true,
      });
    }
  }
  return tuples;
}

function keyOf(item) {
  return `${item.method} ${item.path}`;
}

function expand(methods, paths) {
  return methods.flatMap((method) => paths.map((item) => `${method} ${item}`)).sort();
}

async function withBuiltApp(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-handler-contract-'));
  const { db } = initDb({ dataDir });
  try {
    const app = await buildApp({ db, dataDir });
    try {
      return await fn(app);
    } finally {
      await app.close();
    }
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test('路由集合：157 条 /api/v1 操作 + /deck 副本 + 外部面 + 公开订阅 + 静态', async () => {
  await withBuiltApp((app) =>
    assertB6aRouteManifest(tuplesOf(app), {
      API_ROUTES,
      keyOf,
      expand,
      HTTP_METHODS,
      PUBLIC_FAMILIES,
    }),
  );
});

/* ------------------------------ 存量模块边界 ------------------------------ */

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
  assert.ok(init, `src/composition/app.js 必须定义 ${variableName}`);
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

test('32 个迁移 handler 仍由 5 个模块工厂导出，旧入口工厂只构造一次', () => {
  const expectedCounts = Object.fromEntries(
    Object.entries(MODULES).map(([name, spec]) => [name, spec.handlers.length]),
  );
  assert.deepEqual(
    Object.values(expectedCounts).reduce((sum, n) => sum + n, 0),
    32,
  );

  for (const spec of Object.values(MODULES)) {
    const source = fs.readFileSync(path.join(root, spec.file), 'utf8');
    assert.ok(
      source.includes(`export function ${spec.factory}(`),
      `${spec.file} 必须导出 ${spec.factory}`,
    );
    for (const handler of spec.handlers) {
      assert.ok(source.includes(`function ${handler}(`), `${spec.file} 缺少 handler ${handler}`);
    }
    assert.deepEqual(
      appSource.match(new RegExp(`${spec.factory}\\((\\w+)\\)`, 'g')) || [],
      [`${spec.factory}(handlerDeps)`],
      `${spec.factory} 必须在旧 createApp() 只构造一次并注入 handlerDeps`,
    );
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

  // P3 起 decodeName 是共享 helper：入口不再定义，src/ 只允许一份实现。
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
    'src/composition/app.js 必须从共享 helper 导入 decodeName',
  );
});

test('server.js 不再定义迁移的 32 个 handler 与 3 个私有 helper', () => {
  const movedHandlers = Object.values(MODULES).flatMap((spec) => spec.handlers);
  assert.equal(movedHandlers.length, 32);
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
];

function auditSourceWindow(moduleKey, action) {
  const source = fs.readFileSync(path.join(root, MODULES[moduleKey].file), 'utf8');
  const index = source.indexOf(`'${action}'`);
  assert.ok(index >= 0, `${moduleKey} 缺少审计 action ${action}`);
  return { source, window: source.slice(Math.max(0, index - 200), index + 400) };
}

test('审计 action 与 targetType 在模块内逐字保留（14 处）', () => {
  assert.equal(AUDIT_EXPECTATIONS.length, 14);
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
