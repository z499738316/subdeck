import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';
import { assertB6aRouteManifest } from './helpers/b6a-route-manifest.js';

/*
 * P2-B handler 模块化契约（静态）+ B6a 路由集合快照。
 *
 * 生产入口已切到 Fastify：settings 运行时行为由 test/fastify-b3a-settings.test.js
 * 与 fastify-b3a-settings-actions.test.js 覆盖；本文件只保留模块边界/规模断言，
 * 以及 buildApp().routeManifest 的集合快照（不锁绝对顺序）。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');

const MODULES = {
  settingsHandlers: {
    file: 'src/modules/settings/handlers.js',
    factory: 'createSettingsHandlers',
    handlers: ['handleGetSettings', 'handleRevealAiKey', 'handleUpdateSettings'],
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
        url: route.url,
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-handler-p2b-'));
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

test('settings 3 条旧路由仍由 settingsHandlers 承接，模块导出同名 handler', () => {
  const source = fs.readFileSync(path.join(root, MODULES.settingsHandlers.file), 'utf8');
  assert.ok(source.includes(`export function ${MODULES.settingsHandlers.factory}(`));
  for (const handler of MODULES.settingsHandlers.handlers) {
    assert.ok(source.includes(`function ${handler}(`), `缺少 handler ${handler}`);
  }
  const factoryCalls = appSource.match(/createSettingsHandlers\((\w+)\)/g) || [];
  assert.deepEqual(factoryCalls, ['createSettingsHandlers(handlerDeps)']);
});

test('模块边界：无反向 import/console/trackAccess，入口不再定义迁移代码', () => {
  for (const spec of Object.values(MODULES)) {
    const source = fs.readFileSync(path.join(root, spec.file), 'utf8');
    assert.ok(
      !/from\s+['"][^'"]*server\.js['"]/.test(source),
      `${spec.file} 禁止 import server.js`,
    );
    assert.ok(!/console\.(log|error|warn|info|debug)\s*\(/.test(source), `${spec.file} 不得打日志`);
    assert.ok(!/\btrackAccess\s*\(/.test(source), `${spec.file} 不得新增 trackAccess`);
    assert.ok(
      !/\bdecodeURIComponent\s*\(/.test(source),
      `${spec.file} 不得复制 decodeURIComponent`,
    );
  }
  for (const handler of Object.values(MODULES).flatMap((spec) => spec.handlers)) {
    assert.ok(
      !new RegExp(`function\\s+${handler}\\s*\\(`).test(serverSource),
      `server.js 仍定义 ${handler}`,
    );
  }
  assert.match(appSource, /const handlerDeps = \{[\s\S]*?mcpPublicInfo,[\s\S]*?\};/);
  assert.equal((appSource.match(/createSettingsHandlers\(/g) || []).length, 1);

  // 规模：默认入口 server.js 只保留入口分发（≤300 行）；新模块 ≤400 行且不得进豁免。
  assert.ok(serverSource.split('\n').length <= 300, 'server.js 行数必须 ≤300');
  const sizeExempt = JSON.parse(
    fs.readFileSync(path.join(root, '.quality/size-exempt.json'), 'utf8'),
  );
  for (const spec of Object.values(MODULES)) {
    const lines = fs.readFileSync(path.join(root, spec.file), 'utf8').split('\n').length;
    assert.ok(lines <= 400, `${spec.file} 行数 ${lines} 超出 400`);
    assert.ok(!(spec.file in (sizeExempt.files || {})), `${spec.file} 不得新增规模豁免`);
  }
});

test('settings 版本保留清理仍在旧入口响应后按条件异步触发（静态）', () => {
  const source = fs.readFileSync(path.join(root, MODULES.settingsHandlers.file), 'utf8');
  const sendIndex = source.indexOf('sendJson(res, 200, { settings');
  const immediateIndex = source.indexOf('setImmediate(() => {');
  const cleanupIndex = source.indexOf('cleanupAllResourceVersions();');
  assert.ok(sendIndex >= 0 && immediateIndex > sendIndex, 'setImmediate 必须在响应之后');
  assert.ok(cleanupIndex > immediateIndex, 'cleanupAllResourceVersions 必须在 setImmediate 内');
  const window = source.slice(
    source.indexOf('async function handleUpdateSettings'),
    immediateIndex,
  );
  assert.ok(window.includes('versionRetentionCount !== undefined'));
  assert.ok(window.includes('versionRetentionDays !== undefined'));
});
