import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-client-guide-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
const MIHOMO_UA = 'clash-verge/v2.4.2 unique-mihomo-agent';
const SINGBOX_UA = 'SFA/1.10.0 unique-singbox-agent';
const TVBOX_UA = 'FongMi-TVBox/1.0 unique-tvbox-agent';
const CLAUDE_UA = 'claude-code/2.0 unique-claude-agent';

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

async function api(pathname, { method = 'GET', body, auth = true, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  if (auth && cookie) requestHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function openDb() {
  const database = new Database(dbPath);
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

function insertAccessLog(
  db,
  {
    at = new Date().toISOString(),
    kind = 'subscription',
    targetType = 'aggregate',
    status = 200,
    userAgent,
    ip = '203.0.113.77',
  },
) {
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, status, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(at, kind, targetType, status, ip, userAgent);
}

test.before(async () => {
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
      ADMIN_PASSWORD: '',
      PROXY_SECRET: '',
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
    body: { username: 'clienttest', password: 'client-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
});

test.after(async () => {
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
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createResource(body) {
  const result = await api('/api/resources', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.resource;
}

async function createAggregate(body) {
  const result = await api('/api/aggregates', { method: 'POST', body });
  assert.equal(result.response.status, 201, result.text);
  return result.json.aggregate;
}

test('D7 客户端状态只返回 UA 家族，不返回 IP / 完整 UA / 查询串', async () => {
  const now = Date.now();
  const db = openDb();
  try {
    insertAccessLog(db, { userAgent: MIHOMO_UA, status: 200 });
    for (const targetType of ['subscription', 'rules', 'tvbox', 'booksource', 'ai', 'raw']) {
      insertAccessLog(db, { userAgent: MIHOMO_UA, targetType, kind: targetType });
    }
    insertAccessLog(db, { userAgent: MIHOMO_UA, status: 401, targetType: 'rules' });
    insertAccessLog(db, { userAgent: TVBOX_UA, status: 500, targetType: 'tvbox', kind: 'tvbox' });
    insertAccessLog(db, { userAgent: CLAUDE_UA, status: 200, targetType: 'ai', kind: 'ai' });
    insertAccessLog(db, {
      userAgent: SINGBOX_UA,
      at: new Date(now - 20 * 24 * 3600 * 1000).toISOString(),
    });
  } finally {
    db.close();
  }

  const week = await api('/api/clients/status?days=7');
  assert.equal(week.response.status, 200, week.text);
  const mihomo = week.json.entries.find((item) => item.family === 'mihomo');
  assert.ok(mihomo, week.text);
  assert.ok(mihomo.requestCount >= 8);
  assert.equal(mihomo.displayName, 'mihomo / Clash');
  assert.equal(mihomo.lastStatus, 401);
  assert.equal(mihomo.statusClass, 'auth');
  assert.ok(mihomo.targetTypes.length <= 5);
  assert.ok(mihomo.targetTypes.length >= 5);
  assert.ok(
    !week.json.entries.some((item) => item.family === 'singbox'),
    '7 天应排除 20 天前的记录',
  );
  assert.ok(week.json.entries.some((item) => item.family === 'tvbox'));
  assert.ok(week.json.entries.some((item) => item.family === 'claude'));

  for (const raw of [MIHOMO_UA, SINGBOX_UA, TVBOX_UA, CLAUDE_UA, '203.0.113.77']) {
    assert.ok(!week.text.includes(raw), `响应不能包含 ${raw}`);
  }
  assert.ok(!week.text.includes('"userAgent"'));
  assert.ok(!week.text.includes('"user_agent"'));
  assert.ok(!week.text.includes('"ip"'));
  assert.ok(!week.text.includes('targetName'));

  const month = await api('/api/clients/status?days=30');
  assert.equal(month.response.status, 200, month.text);
  assert.ok(month.json.entries.some((item) => item.family === 'singbox'));

  const invalid = await api('/api/clients/status?days=90');
  assert.equal(invalid.response.status, 400, invalid.text);
});

test('D7 客户端显示名可配置，数量与长度受限，审计不记录日志内容', async () => {
  const initial = await api('/api/clients/labels');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.json.labels.length, 7);

  const saved = await api('/api/clients/labels', {
    method: 'PUT',
    body: {
      labels: [
        { family: 'mihomo', label: '客厅路由', confirmed: true },
        { family: 'singbox', label: '手机', confirmed: false },
      ],
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
  const mihomo = saved.json.labels.find((item) => item.family === 'mihomo');
  assert.equal(mihomo.label, '客厅路由');
  assert.equal(mihomo.confirmed, true);

  const status = await api('/api/clients/status?days=30');
  assert.equal(
    status.json.entries.find((item) => item.family === 'mihomo').displayName,
    '客厅路由',
  );

  const cleared = await api('/api/clients/labels', { method: 'PUT', body: { labels: [] } });
  assert.equal(cleared.response.status, 200, cleared.text);
  const restored = cleared.json.labels.find((item) => item.family === 'mihomo');
  assert.equal(restored.label, 'mihomo / Clash');
  assert.equal(restored.customized, false);

  const tooMany = Array.from({ length: 21 }, (_, index) => ({
    family: 'mihomo',
    label: `label-${index}`,
  }));
  const tooManyResult = await api('/api/clients/labels', {
    method: 'PUT',
    body: { labels: tooMany },
  });
  assert.equal(tooManyResult.response.status, 400, tooManyResult.text);

  const tooLong = await api('/api/clients/labels', {
    method: 'PUT',
    body: { labels: [{ family: 'mihomo', label: 'x'.repeat(21) }] },
  });
  assert.equal(tooLong.response.status, 400, tooLong.text);

  const unknown = await api('/api/clients/labels', {
    method: 'PUT',
    body: { labels: [{ family: 'router-x', label: '未知' }] },
  });
  assert.equal(unknown.response.status, 400, unknown.text);

  const audit = await api('/api/logs/audit?range=7d&q=client');
  assert.equal(audit.response.status, 200, audit.text);
  assert.ok(audit.text.includes('client.labels.update'));
  for (const raw of [MIHOMO_UA, SINGBOX_UA]) {
    assert.ok(!audit.text.includes(raw));
  }
});

async function createClientGuideFixtures() {
  const rules = await createResource({
    name: '代理规则',
    slug: 'guide-rules',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,example.com,REJECT',
    accessToken: 'rule-secret-token-123',
  });
  const raw = await createResource({
    name: '通用文件',
    slug: 'guide-raw',
    kind: 'raw',
    format: 'text',
    content: 'hello',
  });
  const model = await createResource({
    name: 'AI 模型',
    slug: 'guide-model',
    kind: 'ai_model',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.example.com',
      model: 'claude-test',
      auth: 'x-api-key',
      apiKey: 'model-secret-key-123',
      allowPrivate: false,
    },
  });
  return { rules, raw, model };
}

const RESOURCE_NOTICE = '资源不直接发布，请在聚合中创建。';

function assertResourceGuideClosed(guide, label) {
  assert.equal(guide.available, false, `${label} available`);
  assert.equal(guide.notice, RESOURCE_NOTICE, label);
  assert.equal(guide.clientType, '', `${label} clientType`);
  assert.equal(guide.publicPath, '', `${label} publicPath`);
  assert.equal(guide.hasAccessToken, false, `${label} hasAccessToken`);
  assert.equal(guide.maskedUrl, '', `${label} maskedUrl`);
  assert.equal(guide.snippetMasked, '', `${label} snippetMasked`);
  assert.deepEqual(guide.steps, [], `${label} steps`);
}

async function assertResourceGuides(rules, raw, model) {
  const cases = [
    [rules, 'rules', 'rule-secret-token-123'],
    [raw, 'raw', null],
    [model, 'ai_model', 'model-secret-key-123'],
  ];
  for (const [resource, label, secret] of cases) {
    const guide = await api(`/api/clients/guide?type=resource&id=${resource.id}`);
    assert.equal(guide.response.status, 200, guide.text);
    assertResourceGuideClosed(guide.json.guide, label);
    assert.ok(!guide.text.includes('/rules/proxy/'), label);
    if (secret) assert.ok(!guide.text.includes(secret), label);
  }
}

async function assertRulesAggregateGuide(rules) {
  const rulesAggregate = await createAggregate({
    name: '规则聚合',
    slug: 'guide-rules-agg',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rules.id],
    accessToken: 'guide-agg-token-123',
  });
  const guide = await api(`/api/clients/guide?type=aggregate&id=${rulesAggregate.id}`);
  assert.equal(guide.response.status, 200, guide.text);
  assert.equal(guide.json.guide.clientType, 'mihomo');
  assert.equal(guide.json.guide.publicPath, '/rules/proxy/guide-rules-agg.list');
  assert.equal(guide.json.guide.hasAccessToken, true);
  assert.ok(guide.json.guide.maskedUrl.endsWith('token=****'));
  assert.ok(!guide.text.includes('guide-agg-token-123'));
  assert.ok(!guide.text.includes('/rules/proxy/guide-rules.list'));
}

async function assertAiAndBookGuides(model) {
  const aiAggregate = await createAggregate({
    name: 'AI 聚合',
    slug: 'guide-ai',
    kind: 'ai',
    modelIds: [model.id],
  });
  const aiGuide = await api(`/api/clients/guide?type=aggregate&id=${aiAggregate.id}`);
  assert.equal(aiGuide.response.status, 200, aiGuide.text);
  assert.equal(aiGuide.json.guide.clientType, 'claude');
  assert.equal(aiGuide.json.guide.publicPath, '/cc/guide-ai');
  assert.equal(aiGuide.json.guide.hasAccessToken, true);
  assert.ok(!aiGuide.text.includes(aiAggregate.accessToken));

  const bookSource = await createAggregate({
    name: '书源聚合',
    slug: 'guide-books',
    kind: 'book_source',
    config: { mode: 'all', healthFilter: 'all' },
  });
  const bookGuide = await api(`/api/clients/guide?type=aggregate&id=${bookSource.id}`);
  assert.equal(bookGuide.response.status, 200, bookGuide.text);
  assert.equal(bookGuide.json.guide.clientType, 'legado');
  assert.equal(bookGuide.json.guide.publicPath, '/booksource/guide-books.json');
  assert.ok(
    bookGuide.json.guide.steps.includes('回到书架，确认书源启用且可以搜索。'),
    '书源接入步骤使用「启用」口径',
  );
}

async function assertClientGuideResponses(rules, raw, model) {
  // 资源实体不再有客户端接入：所有 kind 都返回 available=false 的提示，无路径/token。
  await assertResourceGuides(rules, raw, model);
  await assertRulesAggregateGuide(rules);
  await assertAiAndBookGuides(model);

  const missing = await api('/api/clients/guide?type=resource&id=999999');
  assert.equal(missing.response.status, 404, missing.text);
  const badType = await api('/api/clients/guide?type=other&id=1');
  assert.equal(badType.response.status, 400, badType.text);
}

test('D7 接入向导按实体类型映射客户端，地址掩码且 token 不进入向导响应', async () => {
  const { rules, raw, model } = await createClientGuideFixtures();
  await assertClientGuideResponses(rules, raw, model);
});

async function assertResourceCopyDenied(rules) {
  for (const kind of ['link', 'token', 'snippet']) {
    const denied = await api('/api/clients/guide/copy', {
      method: 'POST',
      body: { type: 'resource', id: rules.id, kind },
    });
    assert.equal(denied.response.status, 400, `${kind}: ${denied.text}`);
    assert.equal(denied.json.error.message, RESOURCE_NOTICE, kind);
    assert.ok(!denied.text.includes('copy-secret-token-123'), kind);
    assert.ok(!denied.text.includes('/rules/proxy/'), kind);
  }
}

async function createCopyAggregate(rules) {
  return createAggregate({
    name: '复制规则聚合',
    slug: 'copy-rules-agg',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rules.id],
    accessToken: 'copy-agg-token-456',
  });
}

async function assertAggregateCopyValues(aggregate) {
  const link = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'aggregate', id: aggregate.id, kind: 'link' },
  });
  assert.equal(link.response.status, 200, link.text);
  assert.match(link.response.headers.get('cache-control') || '', /no-store/);
  assert.ok(
    link.json.value.endsWith('/rules/proxy/copy-rules-agg.list?token=copy-agg-token-456'),
    link.json.value,
  );

  const token = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'aggregate', id: aggregate.id, kind: 'token' },
  });
  assert.equal(token.response.status, 200, token.text);
  assert.equal(token.json.value, 'copy-agg-token-456');

  const snippet = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'aggregate', id: aggregate.id, kind: 'snippet' },
  });
  assert.equal(snippet.response.status, 200, snippet.text);
  assert.ok(snippet.json.value.includes('copy-agg-token-456'));

  const audit = await api('/api/logs/audit?range=7d&q=guide_copy');
  assert.equal(audit.response.status, 200, audit.text);
  assert.ok(audit.text.includes('client.guide_copy'));
  assert.ok(!audit.text.includes('copy-agg-token-456'));
  assert.ok(!audit.text.includes('/rules/proxy/'));
}

async function assertDisabledAggregateCopy(rules) {
  const disabledAggregate = await createAggregate({
    name: '停用规则聚合',
    slug: 'copy-disabled-agg',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [rules.id],
    enabled: false,
  });
  const disabled = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'aggregate', id: disabledAggregate.id, kind: 'link' },
  });
  assert.equal(disabled.response.status, 400, disabled.text);
  assert.match(disabled.text, /对象停用，请先启用/);
}

test('D7 资源复制拒绝，聚合一次性复制返回完整链接 / token / 片段且不进入审计', async () => {
  const rules = await createResource({
    name: '复制规则',
    slug: 'copy-rules',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN,example.com,REJECT',
    // 提交的资源 accessToken 会被忽略；资源不再可直接复制发布。
    accessToken: 'copy-secret-token-123',
  });
  await assertResourceCopyDenied(rules);
  const aggregate = await createCopyAggregate(rules);
  await assertAggregateCopyValues(aggregate);
  await assertDisabledAggregateCopy(rules);
});
