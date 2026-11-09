import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as espree from 'espree';
import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

/*
 * P2-B handler 模块化契约/冒烟测试：family 12 条 + 核心 settings 3 条。
 *
 * 静态部分直接解析 server.js 的 apiRoutes，锁定 method/path/auth/绝对顺序；
 * 运行时部分在临时 DATA_DIR + 随机端口启动独立实例，不读写仓库 data/，
 * 家庭探测只打 127.0.0.1 假端点。AI Key 使用哨兵假值，断言失败也不打印真实密钥。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'server.js');
const serverSource = fs.readFileSync(serverPath, 'utf8');

const MODULES = {
  familyHandlers: {
    file: 'src/modules/family/handlers.js',
    factory: 'createFamilyHandlers',
    handlers: [
      'handleListFamilyServices',
      'handleCreateFamilyService',
      'handleFamilyStatus',
      'handleCheckAllFamilyServices',
      'handleUpdateFamilyStatusPage',
      'handleFamilyStatusPageLink',
      'handleFamilyStatusPageClear',
      'handleUpdateFamilyProbe',
      'handleFamilyChecks',
      'handleCheckFamilyService',
      'handleUpdateFamilyService',
      'handleDeleteFamilyService',
    ],
  },
  settingsHandlers: {
    file: 'src/modules/settings/handlers.js',
    factory: 'createSettingsHandlers',
    handlers: ['handleGetSettings', 'handleRevealAiKey', 'handleUpdateSettings'],
  },
};

// 相对 base commit 5460bce 的绝对位置快照：15 条路由不得移动。
const EXPECTED_ROUTES = [
  { index: 47, method: 'GET', path: '/api/family/services', handler: 'handleListFamilyServices' },
  { index: 48, method: 'POST', path: '/api/family/services', handler: 'handleCreateFamilyService' },
  { index: 49, method: 'GET', path: '/api/family/status', handler: 'handleFamilyStatus' },
  {
    index: 50,
    method: 'POST',
    path: '/api/family/check-all',
    handler: 'handleCheckAllFamilyServices',
  },
  {
    index: 51,
    method: 'PUT',
    path: '/api/family/status-page',
    handler: 'handleUpdateFamilyStatusPage',
  },
  {
    index: 52,
    method: 'POST',
    path: '/api/family/status-page/link',
    handler: 'handleFamilyStatusPageLink',
  },
  {
    index: 53,
    method: 'POST',
    path: '/api/family/status-page/clear',
    handler: 'handleFamilyStatusPageClear',
  },
  { index: 54, method: 'PUT', path: '/api/family/probe', handler: 'handleUpdateFamilyProbe' },
  {
    index: 55,
    method: 'GET',
    path: 're:^\\/api\\/family\\/services\\/(\\d+)\\/checks$',
    handler: 'handleFamilyChecks',
  },
  {
    index: 56,
    method: 'POST',
    path: 're:^\\/api\\/family\\/services\\/(\\d+)\\/check$',
    handler: 'handleCheckFamilyService',
  },
  {
    index: 57,
    method: 'PUT',
    path: 're:^\\/api\\/family\\/services\\/(\\d+)$',
    handler: 'handleUpdateFamilyService',
  },
  {
    index: 58,
    method: 'DELETE',
    path: 're:^\\/api\\/family\\/services\\/(\\d+)$',
    handler: 'handleDeleteFamilyService',
  },
  { index: 136, method: 'GET', path: '/api/settings', handler: 'handleGetSettings' },
  { index: 137, method: 'GET', path: '/api/settings/ai-key', handler: 'handleRevealAiKey' },
  { index: 138, method: 'PUT', path: '/api/settings', handler: 'handleUpdateSettings' },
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
      if (value.type === 'Literal')
        props[key] = value.regex ? `re:${value.regex.pattern}` : value.value;
      else if (value.type === 'Identifier') props[key] = value.name;
      else if (value.type === 'MemberExpression') {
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

const routes = parseApiRoutes(serverSource);

test('apiRoutes 快照：总数 152，15 条迁移路由的 method/path/auth/绝对顺序不变', () => {
  assert.equal(routes.length, 152);
  assert.equal(EXPECTED_ROUTES.length, 15);
  assert.equal(routes.filter((route) => route.auth === false).length, 4);
  for (const expected of EXPECTED_ROUTES) {
    const actual = routes[expected.index];
    assert.ok(actual, `缺少第 ${expected.index} 条路由`);
    assert.equal(actual.method, expected.method, `#${expected.index} method`);
    assert.equal(actual.path, expected.path, `#${expected.index} path`);
    assert.equal(actual.auth, true, `#${expected.index} auth`);
    const prefix = expected.index < 100 ? 'familyHandlers' : 'settingsHandlers';
    assert.equal(actual.handler, `${prefix}.${expected.handler}`, `#${expected.index} handler`);
  }
  // family 12 条连续占据 47-58，settings 3 条连续占据 136-138。
  assert.deepEqual(
    routes.slice(47, 59).map((route) => route.method),
    ['GET', 'POST', 'GET', 'POST', 'PUT', 'POST', 'POST', 'PUT', 'GET', 'POST', 'PUT', 'DELETE'],
  );
  // literal 路由必须排在能匹配同一路径的正则之前，否则字面量会被正则抢先命中。
  const shadowed = [];
  for (const [index, route] of routes.entries()) {
    if (typeof route.path !== 'string') continue;
    for (const later of routes.slice(index + 1)) {
      if (later.method !== route.method || typeof later.path === 'string') continue;
      if (new RegExp(later.path.slice(3)).test(route.path)) {
        shadowed.push(`${route.method} ${route.path} 被 #${later.index} 正则覆盖`);
      }
    }
  }
  assert.deepEqual(shadowed, []);
});

test('15 条路由由 2 个模块工厂承接，模块确实导出同名 handler', () => {
  const counts = { familyHandlers: 0, settingsHandlers: 0 };
  for (const route of routes) {
    const prefix = String(route.handler).split('.')[0];
    if (counts[prefix] !== undefined) counts[prefix] += 1;
  }
  assert.deepEqual(counts, { familyHandlers: 12, settingsHandlers: 3 });
  for (const [prefix, spec] of Object.entries(MODULES)) {
    const source = fs.readFileSync(path.join(root, spec.file), 'utf8');
    assert.ok(source.includes(`export function ${spec.factory}(`), `${spec.file} 缺少工厂`);
    for (const handler of spec.handlers) {
      assert.ok(source.includes(`function ${handler}(`), `${spec.file} 缺少 ${handler}`);
      assert.ok(routes.some((route) => route.handler === `${prefix}.${handler}`));
    }
  }
});

test('模块边界：无反向 import/console/trackAccess，server.js 不再定义迁移代码', () => {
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
  const movedHandlers = Object.values(MODULES).flatMap((spec) => spec.handlers);
  for (const handler of movedHandlers) {
    assert.ok(
      !new RegExp(`function\\s+${handler}\\s*\\(`).test(serverSource),
      `server.js 仍定义 ${handler}`,
    );
  }
  assert.ok(
    !/function\s+parseFamilyId\s*\(/.test(serverSource),
    'server.js 不得保留 parseFamilyId',
  );
  const familySource = fs.readFileSync(path.join(root, MODULES.familyHandlers.file), 'utf8');
  assert.equal((familySource.match(/function\s+parseFamilyId\s*\(/g) || []).length, 1);
  assert.ok(familySource.includes('家庭服务 ID 无效'));
  const srcDir = path.join(root, 'src');
  const parseDefs = fs
    .readdirSync(srcDir, { recursive: true })
    .filter((name) => String(name).endsWith('.js'))
    .filter((name) =>
      /function\s+parseFamilyId\s*\(/.test(
        fs.readFileSync(path.join(srcDir, String(name)), 'utf8'),
      ),
    )
    .map((name) => String(name).split(path.sep).join('/'));
  assert.deepEqual(parseDefs, ['modules/family/handlers.js'], 'parseFamilyId 全仓只能有 1 份实现');
  assert.match(serverSource, /const handlerDeps = \{[\s\S]*?mcpPublicInfo,[\s\S]*?\};/);
  assert.equal((serverSource.match(/createFamilyHandlers\(/g) || []).length, 1);
  assert.equal((serverSource.match(/createSettingsHandlers\(/g) || []).length, 1);

  // 规模：server.js 必须低于 base 5460bce 的 5535 行；新模块 ≤400 行且不得进豁免。
  assert.ok(serverSource.split('\n').length < 5535, 'server.js 行数必须净减少');
  const sizeExempt = JSON.parse(
    fs.readFileSync(path.join(root, '.quality/size-exempt.json'), 'utf8'),
  );
  for (const spec of Object.values(MODULES)) {
    const lines = fs.readFileSync(path.join(root, spec.file), 'utf8').split('\n').length;
    assert.ok(lines <= 400, `${spec.file} 行数 ${lines} 超出 400`);
    assert.ok(!(spec.file in (sizeExempt.files || {})), `${spec.file} 不得新增规模豁免`);
  }
});

test('settings 版本保留清理仍在响应后按条件异步触发（静态）', () => {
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

/* ------------------------------ 运行时部分 ------------------------------ */

const AI_KEY_SENTINEL = 'sk-P2B-SENTINEL-NOT-REAL-0001';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-handler-p2b-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');

let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let db = null;
let fake = null;
let familyServiceId = 0;
let statusPageToken = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

function parseJsonText(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function api(pathname, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { response, text, json: parseJsonText(text) };
}

function count(table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

function latestAudit(action) {
  return db
    .prepare(
      'SELECT action, target_type, target_id, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1',
    )
    .get(action);
}

function auditDetail(row) {
  return JSON.parse(row.detail || '{}');
}

function settingsHash() {
  const rows = db.prepare('SELECT key, value FROM settings ORDER BY key').all();
  return createHash('sha1').update(JSON.stringify(rows)).digest('hex');
}

test.before(async () => {
  fake = await startFakeServer((req, res) => sendJson(res, 200, { ok: true }));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: 'p2btest', password: 'p2b-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
});

test.after(async () => {
  try {
    db?.close();
  } catch {
    /* ignore */
  }
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await fake?.close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 保留临时目录即可 */
  }
});

const UNAUTH_CASES = [
  ['GET', '/api/family/services'],
  ['POST', '/api/family/services'],
  ['GET', '/api/family/status'],
  ['POST', '/api/family/check-all'],
  ['PUT', '/api/family/status-page'],
  ['POST', '/api/family/status-page/link'],
  ['POST', '/api/family/status-page/clear'],
  ['PUT', '/api/family/probe'],
  ['GET', '/api/family/services/1/checks'],
  ['POST', '/api/family/services/1/check'],
  ['PUT', '/api/family/services/1'],
  ['DELETE', '/api/family/services/1'],
  ['GET', '/api/settings'],
  ['GET', '/api/settings/ai-key'],
  ['PUT', '/api/settings'],
];

test('15 条迁移路由未登录一律 401，且无审计/业务/设置/网络副作用', async () => {
  assert.equal(UNAUTH_CASES.length, 15);
  const before = {
    audit: count('audit_logs'),
    family: count('family_services'),
    settings: settingsHash(),
    probes: fake.requests.length,
  };
  for (const [method, pathname] of UNAUTH_CASES) {
    const result = await api(pathname, { method, auth: false });
    assert.equal(result.response.status, 401, `${method} ${pathname} -> ${result.text}`);
    assert.deepEqual(result.json, { error: { message: '请先登录', code: 'unauthorized' } });
    assert.equal(result.response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(result.response.headers.get('cache-control'), 'no-store');
    assert.equal(result.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      result.response.headers.get('content-length'),
      String(Buffer.byteLength(result.text)),
    );
  }
  assert.deepEqual(
    {
      audit: count('audit_logs'),
      family: count('family_services'),
      settings: settingsHash(),
      probes: fake.requests.length,
    },
    before,
  );
});

test('未登录不读请求体，/deck/api 同入口鉴权，未知 API 仍 404', async () => {
  // auth 在 readJson 之前：非法 JSON 也必须先返回 401，不能变成 400。
  for (const [method, pathname] of [
    ['PUT', '/api/settings'],
    ['POST', '/api/family/check-all'],
  ]) {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(response.status, 401, `${method} ${pathname} 未登录应先 401`);
    assert.deepEqual(await response.json(), {
      error: { message: '请先登录', code: 'unauthorized' },
    });
  }
  for (const pathname of ['/deck/api/settings', '/deck/api/family/services']) {
    const unauth = await api(pathname, { auth: false });
    assert.equal(unauth.response.status, 401, `${pathname} 未登录应 401`);
  }
  const deckSettings = await api('/deck/api/settings');
  assert.equal(deckSettings.response.status, 200, deckSettings.text);
  assert.equal(deckSettings.json.settings.aiApiKeySet, false);
  assert.deepEqual(Object.keys(deckSettings.json.settings).sort(), [...SETTINGS_KEYS].sort());
  for (const pathname of ['/api/p2b-unknown', '/deck/api/p2b-unknown']) {
    const missing = await api(pathname, { auth: false });
    assert.equal(missing.response.status, 404, `${pathname} 应 404`);
    assert.deepEqual(missing.json, { error: { message: '接口不存在' } });
  }
});

test('family 写接口：创建/更新成功与审计，非法入参 400', async () => {
  const created = await api('/api/family/services', {
    method: 'POST',
    body: { name: 'P2B 家庭服务', group: '客厅', url: `${fake.url}/ok`, allowPrivate: true },
  });
  assert.equal(created.response.status, 201, created.text);
  assert.deepEqual(Object.keys(created.json), ['service']);
  familyServiceId = created.json.service.id;
  assert.ok(familyServiceId > 0);
  const createAudit = latestAudit('family.service.create');
  assert.equal(createAudit.target_type, 'family_service');
  assert.equal(createAudit.target_id, familyServiceId);
  assert.equal(createAudit.target_name, 'P2B 家庭服务');
  assert.deepEqual(Object.keys(auditDetail(createAudit)).sort(), [
    'allowPrivate',
    'enabled',
    'group',
    'host',
    'intervalSeconds',
  ]);

  const updated = await api(`/api/family/services/${familyServiceId}`, {
    method: 'PUT',
    body: { name: 'P2B 家庭服务 B', group: '书房' },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.json.service.name, 'P2B 家庭服务 B');
  const updateAudit = latestAudit('family.service.update');
  assert.equal(updateAudit.target_id, familyServiceId);
  assert.equal(auditDetail(updateAudit).group, '书房');

  // 前导零路径命中同一服务：parseFamilyId 只 Number() 一次，不二次解析。
  const leadingZero = await api(`/api/family/services/000${familyServiceId}`, {
    method: 'PUT',
    body: { name: 'P2B 家庭服务 B' },
  });
  assert.equal(leadingZero.response.status, 200, leadingZero.text);
  assert.equal(leadingZero.json.service.id, familyServiceId);

  const badName = await api('/api/family/services', {
    method: 'POST',
    body: { name: '', url: `${fake.url}/ok` },
  });
  assert.equal(badName.response.status, 400);
  assert.equal(badName.json.error.message, '名称不能为空');
  assert.equal(badName.json.error.field, 'name');

  const badId = await api('/api/family/services/0', { method: 'PUT', body: { name: 'x' } });
  assert.equal(badId.response.status, 400);
  assert.equal(badId.json.error.message, '家庭服务 ID 无效');
});

test('family 探测：单服务 check 与 checks 历史不写审计', async () => {
  const checked = await api(`/api/family/services/${familyServiceId}/check`, { method: 'POST' });
  assert.equal(checked.response.status, 200, checked.text);
  assert.deepEqual(Object.keys(checked.json), ['result', 'service']);
  assert.equal(checked.json.result.status, 'online');
  assert.equal(checked.json.service.id, familyServiceId);
  const checkAudit = latestAudit('family.service.check');
  assert.equal(checkAudit.target_id, familyServiceId);
  assert.equal(checkAudit.target_name, 'P2B 家庭服务 B');
  assert.deepEqual(Object.keys(auditDetail(checkAudit)).sort(), [
    'elapsedMs',
    'httpStatus',
    'status',
  ]);

  const auditBeforeChecks = count('audit_logs');
  const checks = await api(`/api/family/services/${familyServiceId}/checks?limit=1`);
  assert.equal(checks.response.status, 200, checks.text);
  assert.ok(Array.isArray(checks.json.items));
  assert.ok(checks.json.items.length <= 1);
  assert.equal(count('audit_logs'), auditBeforeChecks, 'checks 查询不得写审计');
});

test('family 探测：probe 审计、check-all 与 60 秒冷却', async () => {
  const missing = await api('/api/family/probe', { method: 'PUT', body: {} });
  assert.equal(missing.response.status, 400);
  assert.equal(missing.json.error.message, '缺少 enabled 字段');
  assert.equal(missing.json.error.field, 'enabled');

  const disabled = await api('/api/family/probe', { method: 'PUT', body: { enabled: false } });
  assert.equal(disabled.response.status, 200, disabled.text);
  assert.deepEqual(disabled.json, { probeEnabled: false });
  const probeAudit = latestAudit('family.probe.update');
  assert.equal(probeAudit.target_type, 'family_service');
  assert.deepEqual(auditDetail(probeAudit), { enabled: false });
  const blocked = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(blocked.response.status, 400);
  assert.equal(blocked.json.error.message, '全局探测开关已关闭');
  await api('/api/family/probe', { method: 'PUT', body: { enabled: true } });

  const all = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(all.response.status, 200, all.text);
  assert.deepEqual(Object.keys(all.json).sort(), [
    'at',
    'auth',
    'checked',
    'error',
    'offline',
    'online',
  ]);
  assert.ok(all.json.checked >= 1);
  const allAudit = latestAudit('family.check_all');
  assert.equal(allAudit.target_type, 'family_service');
  assert.deepEqual(Object.keys(auditDetail(allAudit)).sort(), [
    'auth',
    'checked',
    'error',
    'offline',
    'online',
  ]);

  // 60 秒进程内冷却：紧接着的第二次手动 check-all 必须 429 且不写审计。
  const auditAfterAll = count('audit_logs');
  const tooSoon = await api('/api/family/check-all', { method: 'POST' });
  assert.equal(tooSoon.response.status, 429, tooSoon.text);
  assert.equal(tooSoon.json.error.message, '全部检查过于频繁，请稍后再试');
  assert.ok(Number.isInteger(tooSoon.json.error.retryAfterSeconds));
  assert.ok(tooSoon.json.error.retryAfterSeconds >= 1);
  assert.ok(tooSoon.json.error.retryAfterSeconds <= 60);
  assert.equal(count('audit_logs'), auditAfterAll, '限频 429 不得写审计');
});

test('family 状态页：token 只在 update/link 出现，列表与审计不含 token', async () => {
  const beforeEnable = await api('/api/family/status-page/link', { method: 'POST' });
  assert.equal(beforeEnable.response.status, 400);
  assert.equal(beforeEnable.json.error.message, '公开状态页未启用');

  const enabled = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'p2b-status' },
  });
  assert.equal(enabled.response.status, 200, enabled.text);
  assert.deepEqual(Object.keys(enabled.json.statusPage).sort(), [
    'enabled',
    'hasToken',
    'maskedToken',
    'publicPath',
    'slug',
  ]);
  assert.ok(typeof enabled.json.token === 'string' && enabled.json.token.length > 0);
  statusPageToken = enabled.json.token;
  assert.ok(enabled.json.statusPage.maskedToken !== statusPageToken);
  const updateAudit = latestAudit('family.status_page.update');
  assert.equal(updateAudit.target_type, 'family_status');
  assert.equal(updateAudit.target_name, 'p2b-status');
  assert.deepEqual(auditDetail(updateAudit), { enabled: true, hasToken: true, rotated: true });
  assert.ok(!JSON.stringify(updateAudit).includes(statusPageToken), '更新审计不得含 token');

  const list = await api('/api/family/services');
  assert.equal(list.response.status, 200, list.text);
  assert.ok(list.json.statusPage.hasToken);
  assert.ok(list.json.statusPage.maskedToken.length > 0);
  assert.ok(!('token' in list.json.statusPage));
  assert.ok(!list.text.includes(statusPageToken), '列表不得含 token 明文');

  const link = await api('/api/family/status-page/link', { method: 'POST' });
  assert.equal(link.response.status, 200, link.text);
  assert.ok(link.json.url.includes(statusPageToken));
  assert.equal(link.response.headers.get('pragma'), 'no-cache');
  assert.equal(link.response.headers.get('expires'), '0');
  const linkAudit = latestAudit('family.status_page.link');
  assert.equal(linkAudit.target_name, 'p2b-status');
  assert.deepEqual(auditDetail(linkAudit), { hasToken: true });
  assert.ok(!JSON.stringify(linkAudit).includes(statusPageToken), '链接审计不得含 token');
});

test('family 状态页：非法 slug 400、不轮换不发 token、轮换后旧 token 失效', async () => {
  // 非法 slug：400 逐字文案、不写审计、现有配置不变。
  const auditBeforeBadSlug = count('audit_logs');
  const badSlug = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'bad/slug' },
  });
  assert.equal(badSlug.response.status, 400);
  assert.equal(badSlug.json.error.message, '状态页路径只能包含字母、数字、点、下划线和短横线');
  assert.equal(count('audit_logs'), auditBeforeBadSlug, '非法 slug 不得写审计');
  const afterBadSlug = await api('/api/family/services');
  assert.equal(afterBadSlug.json.statusPage.slug, 'p2b-status');
  assert.equal(afterBadSlug.json.statusPage.hasToken, true);

  const unchanged = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, slug: 'p2b-status' },
  });
  assert.equal(unchanged.response.status, 200, unchanged.text);
  assert.ok(!('token' in unchanged.json));
  assert.equal(auditDetail(latestAudit('family.status_page.update')).rotated, false);

  // 显式轮换：新 token 一次性返回，旧 token 立即失效。
  const rotated = await api('/api/family/status-page', {
    method: 'PUT',
    body: { enabled: true, rotateToken: true },
  });
  assert.equal(rotated.response.status, 200, rotated.text);
  assert.ok(typeof rotated.json.token === 'string' && rotated.json.token.length > 0);
  assert.notEqual(rotated.json.token, statusPageToken);
  assert.equal(auditDetail(latestAudit('family.status_page.update')).rotated, true);
  const oldToken = statusPageToken;
  statusPageToken = rotated.json.token;
  const oldAccess = await fetch(`${base}/status/p2b-status?token=${encodeURIComponent(oldToken)}`);
  assert.equal(oldAccess.status, 404, '旧 token 轮换后必须 404');
  const newAccess = await fetch(
    `${base}/status/p2b-status?token=${encodeURIComponent(statusPageToken)}`,
  );
  assert.equal(newAccess.status, 200, '新 token 必须可访问公开状态页');
});

test('family 状态页清理：响应无 token/密文/掩码，无 token 时不再写审计', async () => {
  const cleared = await api('/api/family/status-page/clear', { method: 'POST' });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.deepEqual(Object.keys(cleared.json).sort(), ['cleared', 'ok', 'statusPage']);
  assert.equal(cleared.json.cleared, true);
  assert.equal(cleared.json.statusPage.hasToken, false);
  assert.equal(cleared.json.statusPage.maskedToken, '');
  assert.ok(!cleared.text.includes(statusPageToken), 'clear 响应不得含 token');

  const clearAudit = latestAudit('family.status_page.clear');
  assert.equal(clearAudit.target_type, 'family_status');
  assert.equal(clearAudit.target_name, 'p2b-status');
  assert.deepEqual(auditDetail(clearAudit), {
    slug: 'p2b-status',
    enabled: true,
    hadToken: true,
  });
  assert.ok(!JSON.stringify(clearAudit).includes(statusPageToken), '清理审计不得含 token');

  // E1：token 明文不得出现在服务日志或任何审计行。
  const allAuditText = JSON.stringify(db.prepare('SELECT detail FROM audit_logs').all());
  assert.ok(!allAuditText.includes(statusPageToken), '审计表不得含状态页 token');
  assert.ok(!serverLog.includes(statusPageToken), '服务日志不得含状态页 token');

  const auditCount = count('audit_logs');
  const again = await api('/api/family/status-page/clear', { method: 'POST' });
  assert.equal(again.response.status, 200, again.text);
  assert.equal(again.json.cleared, false);
  assert.equal(count('audit_logs'), auditCount, '无 token 时 clear 不得写审计');
});

test('family 删除：200 + 审计，再次访问 404', async () => {
  const removed = await api(`/api/family/services/${familyServiceId}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 200, removed.text);
  assert.deepEqual(removed.json, { ok: true });
  const deleteAudit = latestAudit('family.service.delete');
  assert.equal(deleteAudit.target_id, familyServiceId);
  assert.deepEqual(Object.keys(auditDetail(deleteAudit)).sort(), ['group', 'host']);

  const again = await api(`/api/family/services/${familyServiceId}`, { method: 'DELETE' });
  assert.equal(again.response.status, 404);
  assert.equal(again.json.error.message, '家庭服务不存在');
  const checks = await api(`/api/family/services/${familyServiceId}/checks`);
  assert.equal(checks.response.status, 404);
  assert.equal(checks.json.error.message, '家庭服务不存在');
});

const SETTINGS_KEYS = [
  'aiApiKeyMask',
  'aiApiKeySet',
  'aiBaseUrl',
  'aiBudgetEnforcement',
  'aiModel',
  'aiThinkingMinMaxTokens',
  'aiThinkingMode',
  'aiThinkingOverride',
  'autoEnabled',
  'bookSourceCheckAutoEnabled',
  'bookSourceCheckIntervalHours',
  'expireDays',
  'flowThreshold',
  'icpNumber',
  'intervalHours',
  'logRetentionDays',
  'notificationDedupeMinutes',
  'policeNumber',
  'publicBaseUrl',
  'versionRetentionCount',
  'versionRetentionDays',
];

const SETTINGS_ENVELOPE_KEYS = [
  'baseUrl',
  'configuredInvalid',
  'publicUrlAvailable',
  'settings',
  'urlSource',
  'warning',
];

test('settings GET：响应字段快照完整，未设置 Key 时不回显', async () => {
  const result = await api('/api/settings');
  assert.equal(result.response.status, 200, result.text);
  assert.deepEqual(Object.keys(result.json).sort(), [...SETTINGS_ENVELOPE_KEYS].sort());
  assert.deepEqual(Object.keys(result.json.settings).sort(), [...SETTINGS_KEYS].sort());
  assert.equal(typeof result.json.settings.aiApiKeySet, 'boolean');
  assert.equal(result.json.settings.aiApiKeySet, false);
  assert.equal(result.json.settings.aiApiKeyMask, '');
  // mcpPublicInfo 五字段（经 handlerDeps 注入）默认按请求推导公开地址。
  assert.equal(result.json.baseUrl, base);
  assert.equal(result.json.urlSource, 'request');
  assert.equal(result.json.publicUrlAvailable, true);
  assert.equal(result.json.warning, null);
  assert.equal(result.json.configuredInvalid, false);

  const auditBeforeReveal = count('audit_logs');
  const reveal = await api('/api/settings/ai-key');
  assert.equal(reveal.response.status, 200, reveal.text);
  assert.deepEqual(reveal.json, { apiKey: '' });
  assert.equal(count('audit_logs'), auditBeforeReveal + 1, '每次揭示恰写 1 条审计');
  const revealAudit = latestAudit('ai.key_reveal');
  assert.equal(revealAudit.target_type, 'settings');
  assert.equal(revealAudit.target_name, 'AI 助手');
  assert.deepEqual(auditDetail(revealAudit), {});
});

test('settings PUT：AI Key set/cleared 审计只记状态，响应与日志不含 Key', async () => {
  const set = await api('/api/settings', { method: 'PUT', body: { aiApiKey: AI_KEY_SENTINEL } });
  assert.equal(set.response.status, 200, set.text);
  assert.deepEqual(Object.keys(set.json).sort(), [...SETTINGS_ENVELOPE_KEYS].sort());
  assert.equal(set.json.settings.aiApiKeySet, true);
  assert.ok(!set.text.includes(AI_KEY_SENTINEL), '设置响应不得含 Key 明文');
  assert.ok(set.json.settings.aiApiKeyMask.length > 0, '已保存 Key 必须返回掩码');
  assert.ok(!set.json.settings.aiApiKeyMask.includes(AI_KEY_SENTINEL), '掩码不得含完整 Key');

  const setAudit = auditDetail(latestAudit('settings.update'));
  const keyChange = setAudit.changes.find((entry) => entry.field === 'aiApiKey');
  assert.equal(keyChange.change, 'set');
  assert.equal(setAudit.aiKeyChanged, true);
  assert.deepEqual(setAudit.fields, ['aiApiKey']);
  assert.ok(!JSON.stringify(setAudit).includes(AI_KEY_SENTINEL), '审计不得含 Key 明文');

  const reveal = await api('/api/settings/ai-key');
  assert.equal(reveal.response.status, 200);
  assert.ok(reveal.json.apiKey === AI_KEY_SENTINEL, '揭示接口必须返回已保存的 Key');

  // 同值重复保存：aiKeyChanged 仍为 true（请求带字段），但 change 列表不记变化。
  const same = await api('/api/settings', { method: 'PUT', body: { aiApiKey: AI_KEY_SENTINEL } });
  assert.equal(same.response.status, 200, same.text);
  assert.ok(!same.text.includes(AI_KEY_SENTINEL), '同值保存响应不得含 Key 明文');
  const sameAudit = auditDetail(latestAudit('settings.update'));
  assert.equal(sameAudit.aiKeyChanged, true);
  assert.deepEqual(sameAudit.fields, ['aiApiKey']);
  assert.equal(
    sameAudit.changes.some((entry) => entry.field === 'aiApiKey'),
    false,
  );

  const cleared = await api('/api/settings', { method: 'PUT', body: { aiApiKey: '' } });
  assert.equal(cleared.response.status, 200, cleared.text);
  assert.equal(cleared.json.settings.aiApiKeySet, false);
  assert.ok(!cleared.text.includes(AI_KEY_SENTINEL));
  const clearAudit = auditDetail(latestAudit('settings.update'));
  assert.equal(clearAudit.changes.find((entry) => entry.field === 'aiApiKey').change, 'cleared');
  assert.equal(clearAudit.aiKeyChanged, true);

  const emptyReveal = await api('/api/settings/ai-key');
  assert.equal(emptyReveal.response.status, 200);
  assert.deepEqual(emptyReveal.json, { apiKey: '' });

  const allAuditJson = JSON.stringify(db.prepare('SELECT detail FROM audit_logs').all());
  assert.ok(!allAuditJson.includes(AI_KEY_SENTINEL), '审计表不得含 Key 明文');
  assert.ok(!serverLog.includes(AI_KEY_SENTINEL), '服务日志不得含 Key 明文');
});

test('settings PUT 错误：invalid_retention 整单不生效且不写审计', async () => {
  const auditBefore = count('audit_logs');
  const result = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 5, logRetentionDays: '31' },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.equal(result.json.error.code, 'invalid_retention');
  assert.equal(result.json.error.message, '保留版本数需为 10–200 的整数');
  assert.equal(count('audit_logs'), auditBefore, '非法保留策略不得写 settings.update 审计');
  const settings = await api('/api/settings');
  assert.equal(settings.json.settings.versionRetentionCount, 50);
  assert.notEqual(settings.json.settings.logRetentionDays, '31');

  // 非法 JSON：400 请求体不是合法 JSON，不写审计。
  const invalidJson = await fetch(`${base}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie },
    body: '{not-json',
  });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.message, '请求体不是合法 JSON');
  assert.equal(count('audit_logs'), auditBefore, '非法 JSON 不得写审计');
});

test('settings PUT 错误：invalid_public_base_url 保留既有部分写入顺序', async () => {
  const result = await api('/api/settings', {
    method: 'PUT',
    body: { aiBaseUrl: 'https://api.p2b.example/v1', publicBaseUrl: 'https://p2b.example/?x=1' },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.equal(result.json.error.code, 'invalid_public_base_url');
  assert.equal(result.json.error.field, 'publicBaseUrl');
  const settings = await api('/api/settings');
  // 既有语义：报错前已写入的字段不回滚，不新增事务。
  assert.equal(settings.json.settings.aiBaseUrl, 'https://api.p2b.example/v1');
  assert.equal(settings.json.settings.publicBaseUrl, '');
});

test('settings PUT 成功：保留策略、公开地址与审计 detail', async () => {
  const result = await api('/api/settings', {
    method: 'PUT',
    body: {
      versionRetentionCount: '30',
      versionRetentionDays: '60',
      logRetentionDays: '30',
      publicBaseUrl: 'https://p2b.example/',
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.deepEqual(Object.keys(result.json).sort(), [...SETTINGS_ENVELOPE_KEYS].sort());
  assert.equal(result.json.settings.versionRetentionCount, 30);
  assert.equal(result.json.settings.versionRetentionDays, 60);
  // logRetentionDays 的客户端契约一直是字符串，保持现状。
  assert.equal(result.json.settings.logRetentionDays, '30');
  // 保存合法公开地址后，mcpPublicInfo 的公开地址三态切换为 configured。
  assert.equal(result.json.settings.publicBaseUrl, 'https://p2b.example');
  assert.equal(result.json.baseUrl, 'https://p2b.example');
  assert.equal(result.json.urlSource, 'configured');
  assert.equal(result.json.publicUrlAvailable, true);
  assert.equal(result.json.configuredInvalid, false);
  const detail = auditDetail(latestAudit('settings.update'));
  assert.equal(detail.aiKeyChanged, false);
  assert.deepEqual(detail.fields.sort(), [
    'logRetentionDays',
    'publicBaseUrl',
    'versionRetentionCount',
    'versionRetentionDays',
  ]);
  assert.ok(
    detail.changes.some((entry) => entry.field === 'versionRetentionCount' && entry.to === 30),
  );
});
