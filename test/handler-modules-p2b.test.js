import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sendJson, startFakeServer } from './helpers/fake-http-server.js';
import { parseApiRoutes } from './helpers/route-registry.js';

/*
 * P2-B handler 模块化契约/冒烟测试：家庭服务下线后保留核心 settings 3 条。
 *
 * 静态部分直接解析 server.js 的 apiRoutes，锁定 method/path/auth/绝对顺序；
 * 运行时部分在临时 DATA_DIR + 随机端口启动独立实例，不读写仓库 data/，
 * AI Key 使用哨兵假值，断言失败也不打印真实密钥。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = path.join(root, 'server.js');
const serverSource = fs.readFileSync(serverPath, 'utf8');
const appSource = fs.readFileSync(path.join(root, 'src/composition/app.js'), 'utf8');

const MODULES = {
  settingsHandlers: {
    file: 'src/modules/settings/handlers.js',
    factory: 'createSettingsHandlers',
    handlers: ['handleGetSettings', 'handleRevealAiKey', 'handleUpdateSettings'],
  },
};

// 家庭服务下线后仅保留核心 settings 3 条迁移路由；按 handler 匹配，不锁绝对位置。
const EXPECTED_ROUTES = [
  { method: 'GET', path: '/api/settings', handler: 'handleGetSettings' },
  { method: 'GET', path: '/api/settings/ai-key', handler: 'handleRevealAiKey' },
  { method: 'PUT', path: '/api/settings', handler: 'handleUpdateSettings' },
];

const routes = parseApiRoutes(root);

// 历史版本 2.5.0 在 MCP server 块 #21 追加试调用路由，基线 #21 起的路由后移 1 位；
// P1a 第二轮在资源版本域末尾追加密钥排序路由（当前 #76），其后路由再后移 1 位。
// 2.6.6 功能批：单密钥测试路由（当前 #77），其后路由再后移 1 位。
// P1a 1a：新增 POST /api/ai/models/fetch（当前 #85），其后路由再后移 1 位。
test('apiRoutes 快照：总数 174，settings 迁移路由 handler 不变', () => {
  assert.equal(routes.length, 174);
  for (const expected of EXPECTED_ROUTES) {
    const actual = routes.find((route) => route.handler === `settingsHandlers.${expected.handler}`);
    assert.ok(actual, `缺少 ${expected.handler}`);
    assert.equal(actual.method, expected.method, `${expected.handler} method`);
    assert.equal(actual.path, expected.path, `${expected.handler} path`);
    assert.equal(actual.auth, true, `${expected.handler} auth`);
  }
});

test('settings 3 条路由由 settingsHandlers 承接，模块导出同名 handler', () => {
  const counts = { settingsHandlers: 0 };
  for (const route of routes) {
    const prefix = String(route.handler).split('.')[0];
    if (prefix in counts) counts[prefix] += 1;
  }
  assert.deepEqual(counts, { settingsHandlers: 3 });

  const source = fs.readFileSync(path.join(root, MODULES.settingsHandlers.file), 'utf8');
  assert.ok(source.includes(`export function ${MODULES.settingsHandlers.factory}(`));
  for (const handler of MODULES.settingsHandlers.handlers) {
    assert.ok(source.includes(`function ${handler}(`), `缺少 handler ${handler}`);
    assert.ok(
      routes.some((route) => route.handler === `settingsHandlers.${handler}`),
      `apiRoutes 必须引用 settingsHandlers.${handler}`,
    );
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
  assert.match(appSource, /const handlerDeps = \{[\s\S]*?mcpPublicInfo,[\s\S]*?\};/);
  assert.equal((appSource.match(/createSettingsHandlers\(/g) || []).length, 1);

  // 规模：P6 收口后 server.js 只能保留入口装配（≤300 行）；新模块 ≤400 行且不得进豁免。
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
  db = new Database(dbPath);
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
  ['GET', '/api/settings'],
  ['GET', '/api/settings/ai-key'],
  ['PUT', '/api/settings'],
];

test('settings 迁移路由未登录一律 401，且无审计/设置/网络副作用', async () => {
  assert.equal(UNAUTH_CASES.length, 3);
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
    ['POST', '/api/hosts'],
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
  for (const pathname of ['/deck/api/settings', '/deck/api/hosts']) {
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
