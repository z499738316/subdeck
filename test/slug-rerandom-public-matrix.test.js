import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { freePort, startSyntheticInstance } from './helpers/p2cd-instance.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';
import { PUBLIC_TOKEN, seedPublicFixtures } from './helpers/public-fixtures.js';

/*
 * P8-R3 公开链接矩阵：全量重随机后旧 slug 全部 404（无重定向），新 slug 按既有鉴权返回。
 * 覆盖 MCP 旧端点/旧工具名失效、受限 Token toolScope 前缀重写后仍可列出/调用。
 * 使用合成资源/订阅/桩引擎，不读取真实数据；迁移写操作只在临时 DATA_DIR。
 *
 * 隔离：aggregates/resources 会经 src/db.js 打开 DATA_DIR 下的 SQLite。
 * 先设置临时 DATA_DIR 再动态 import，避免打开仓库 data/。
 */
const moduleDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-slug-rerandom-'));
process.env.DATA_DIR = moduleDataDir;
const { aggregatePublicPath } = await import('../src/aggregates.js');
const { resourcePublicPath } = await import('../src/resources.js');
const { db: moduleDb } = await import('../src/db.js');

test.after(() => {
  try {
    moduleDb.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(moduleDataDir, { recursive: true, force: true });
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_SCRIPT = path.join(root, 'scripts', 'migrate-slug-rerandom.js');
const MOCK_HTTP = path.join(root, 'test/fixtures/mcp-mock-http.mjs');
const PASSWORD = 'matrix-slug-password-123';

let stub = null;
let mockProc = null;
let first = null;
let second = null;
let dataDir = '';
let fixtures = null;
let aiAggregate = null;
let hiddenAggregate = null;
let mcpServer = null;
let mcpAggregation = null;
let mcpMemberSlug = '';
let mcpToolNames = [];
let mcpToken = '';
let mcpFullToken = '';
let migrated = null;
let appliedReport = null;
const legacy = {
  resources: new Map(),
  aggregates: new Map(),
  mcpServer: '',
  mcpAggregation: '',
  mcpMember: '',
  family: '',
};

function waitForPort(port, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error('MCP mock 端口未就绪'));
        else setTimeout(attempt, 60);
      });
    };
    attempt();
  });
}

function runMigration(args) {
  const env = { ...process.env };
  delete env.SUBDECK_MIGRATION_TEST;
  delete env.SUBDECK_MIGRATION_DEBUG;
  return spawnSync(process.execPath, ['--no-warnings', SLUG_SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
  });
}

function privateFileFromOutput(stdout, label) {
  const match = stdout.match(new RegExp(`${label}=(\\S+)`));
  assert.ok(match, `缺少 ${label} 输出`);
  const file = match[1];
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
  return file;
}

function latestReport(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^slug-rerandom-.*\.json$/.test(name))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  assert.ok(files.length > 0, '未生成迁移报告');
  return JSON.parse(fs.readFileSync(files[files.length - 1], 'utf8'));
}

function checkpointForMigration(dbPath) {
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
}

function rewriteLegacySlugs(dbPath) {
  const db = new Database(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('BEGIN IMMEDIATE');
    const updateResource = db.prepare('UPDATE resources SET slug = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id FROM resources').all()) {
      const slug = `legacy-r-${row.id}`;
      legacy.resources.set(Number(row.id), slug);
      updateResource.run(slug, row.id);
    }
    const updateAggregate = db.prepare('UPDATE aggregates SET slug = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id FROM aggregates').all()) {
      const slug = `legacy-a-${row.id}`;
      legacy.aggregates.set(Number(row.id), slug);
      updateAggregate.run(slug, row.id);
    }
    legacy.mcpServer = 'legacy-mcp-s';
    db.prepare('UPDATE mcp_servers SET slug = ?').run(legacy.mcpServer);
    legacy.mcpAggregation = 'legacy-mcp-g';
    db.prepare('UPDATE mcp_aggregations SET slug = ?').run(legacy.mcpAggregation);
    const member = db.prepare('SELECT id FROM mcp_aggregation_servers ORDER BY id LIMIT 1').get();
    legacy.mcpMember = 'legacy-mcp-m';
    db.prepare('UPDATE mcp_aggregation_servers SET slug = ? WHERE id = ?').run(
      legacy.mcpMember,
      member.id,
    );
    const updateScope = db.prepare('UPDATE mcp_tokens SET tool_scope = ? WHERE id = ?');
    for (const token of db.prepare('SELECT id, tool_scope FROM mcp_tokens').all()) {
      const scope = JSON.parse(token.tool_scope || '[]');
      const next = scope.map((item) =>
        typeof item === 'string' && item.startsWith(`${mcpMemberSlug}__`)
          ? `${legacy.mcpMember}__${item.slice(`${mcpMemberSlug}__`.length)}`
          : item,
      );
      updateScope.run(JSON.stringify(next), token.id);
    }
    legacy.family = 'legacy-status';
    db.prepare("UPDATE settings SET value = ? WHERE key = 'family_status_page_slug'").run(
      legacy.family,
    );
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务已结束 */
    }
    throw err;
  } finally {
    db.close();
  }
}

function readMigratedState(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const slugs = (table) =>
      new Map(
        db
          .prepare(`SELECT id, slug FROM ${table} ORDER BY id`)
          .all()
          .map((row) => [Number(row.id), row.slug]),
      );
    const member = db.prepare('SELECT id, slug FROM mcp_aggregation_servers ORDER BY id').get();
    return {
      resources: slugs('resources'),
      aggregates: slugs('aggregates'),
      mcpServer: db.prepare('SELECT slug FROM mcp_servers ORDER BY id').get().slug,
      mcpAggregation: db.prepare('SELECT slug FROM mcp_aggregations ORDER BY id').get().slug,
      mcpMember: member.slug,
      family: db.prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'").get()
        .value,
    };
  } finally {
    db.close();
  }
}

function resourcePath(resource, slug) {
  return resourcePublicPath({ ...resource, slug });
}

function aggregatePath(aggregate, slug) {
  return aggregatePublicPath({ ...aggregate, slug });
}

async function publicGet(pathname, options = {}) {
  return second.request(pathname, { auth: false, ...options });
}

function expectNotFound(result, label) {
  assert.equal(result.status, 404, `${label}: ${result.text}`);
  assert.equal(result.text, 'Not Found', label);
  assert.equal(result.headers['cache-control'], 'no-store', label);
  assert.equal(result.headers.location, undefined, `${label} 不应重定向`);
}

function expectStatus404(result, label) {
  assert.equal(result.status, 404, `${label}: ${result.text}`);
  assert.equal(result.headers.location, undefined, `${label} 不应重定向`);
}

function expectPublicOk(result, label, contentType) {
  assert.equal(result.status, 200, `${label}: ${result.text}`);
  assert.ok(
    String(result.headers['content-type']).includes(contentType),
    `${label} content-type=${result.headers['content-type']}`,
  );
  assert.equal(result.headers['cache-control'], 'no-cache', `${label} cache-control`);
  assert.equal(result.headers['access-control-allow-origin'], '*', `${label} CORS`);
  assert.equal(result.headers['x-content-type-options'], 'nosniff', `${label} nosniff`);
  assert.match(String(result.headers.etag), /^"[0-9a-f]{40}"$/, `${label} etag`);
  assert.equal(Number(result.headers['content-length']), result.buffer.length, `${label} length`);
}

function oldNewResource(key, contentType) {
  const resource = fixtures.resources[key];
  const oldSlug = legacy.resources.get(Number(resource.id));
  const newSlug = migrated.resources.get(Number(resource.id));
  return {
    resource,
    oldPath: resourcePath(resource, oldSlug),
    newPath: resourcePath(resource, newSlug),
    contentType,
  };
}

function oldNewAggregate(key, contentType) {
  const aggregate = fixtures.aggregates[key] || (key === 'ai' ? aiAggregate : hiddenAggregate);
  const oldSlug = legacy.aggregates.get(Number(aggregate.id));
  const newSlug = migrated.aggregates.get(Number(aggregate.id));
  return {
    aggregate,
    oldPath: aggregatePath(aggregate, oldSlug),
    newPath: aggregatePath(aggregate, newSlug),
    contentType,
  };
}

async function rpc(payload, { token = '', pathName } = {}) {
  return second.request(pathName, {
    method: 'POST',
    auth: false,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: payload,
  });
}

async function startStubAndFirstInstance() {
  stub = await startSubstoreStub();
  const mockPort = await freePort();
  mockProc = spawn(process.execPath, [MOCK_HTTP, String(mockPort), 'http', '2'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await waitForPort(mockPort);
  first = await startSyntheticInstance({
    preload: false,
    cleanup: false,
    password: PASSWORD,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  dataDir = first.dataDir;
  await first.login();
  fixtures = await seedPublicFixtures(first, stub);
  return mockPort;
}

async function seedAiAndSubscription(mockPort) {
  const aiModel = await first.request('/api/resources', {
    method: 'POST',
    body: {
      name: '矩阵 AI 模型',
      slug: 'matrix-ai-model',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}/v1`,
        model: 'mock-model',
        auth: 'x-api-key',
        allowPrivate: true,
        apiKey: 'synthetic-key',
      },
    },
  });
  assert.equal(aiModel.status, 201, aiModel.text);
  const ai = await first.request('/api/aggregates', {
    method: 'POST',
    body: {
      name: '矩阵 AI 聚合',
      slug: 'matrix-ai',
      kind: 'ai',
      enabled: true,
      accessToken: PUBLIC_TOKEN,
      config: { modelIds: [aiModel.body.resource.id], strategy: 'first', failover: false },
    },
  });
  assert.equal(ai.status, 201, ai.text);
  aiAggregate = ai.body.aggregate;

  const hidden = await first.request('/api/aggregates', {
    method: 'POST',
    body: {
      name: '矩阵隐藏订阅',
      slug: 'matrix-hidden',
      kind: 'substore',
      hidden: true,
      subscriptions: ['sub-source-a'],
      accessToken: PUBLIC_TOKEN,
    },
  });
  assert.equal(hidden.status, 201, hidden.text);
  hiddenAggregate = hidden.body.aggregate;
}

async function seedMcpServer(mockPort) {
  mcpServer = (
    await first.request('/api/mcp/servers', {
      method: 'POST',
      body: {
        name: '矩阵 MCP 资源',
        transport: 'http',
        url: `http://127.0.0.1:${mockPort}/mcp`,
        allowPrivate: true,
        directEnabled: false,
        timeout: 3,
      },
    })
  ).body.server;
  const serverTools = await first.request(`/api/mcp/servers/${mcpServer.id}/tools`);
  assert.equal(serverTools.status, 200, serverTools.text);
  const serverDraft = Object.fromEntries(serverTools.body.tools.map((tool) => [tool.name, true]));
  const serverSaved = await first.request(`/api/mcp/servers/${mcpServer.id}/tools`, {
    method: 'PUT',
    body: { tools: serverDraft },
  });
  assert.equal(serverSaved.status, 200, serverSaved.text);
}

async function seedMcpAggregation(mockPort) {
  mcpAggregation = (
    await first.request('/api/mcp/aggregations', {
      method: 'POST',
      body: { name: '矩阵 MCP 聚合' },
    })
  ).body.aggregation;
  const member = await first.request(`/api/mcp/aggregations/${mcpAggregation.id}/servers`, {
    method: 'POST',
    body: {
      name: '矩阵 MCP 成员',
      transport: 'http',
      url: `http://127.0.0.1:${mockPort}/mcp`,
      allowPrivate: true,
      timeout: 3,
    },
  });
  assert.equal(member.status, 201, member.text);
  mcpMemberSlug = member.body.server.slug;
  const aggTools = await first.request(
    `/api/mcp/aggregations/${mcpAggregation.id}/tools?refresh=1`,
  );
  assert.equal(aggTools.status, 200, aggTools.text);
  mcpToolNames = aggTools.body.tools.map((tool) => tool.name);
  const aggDraft = Object.fromEntries(aggTools.body.tools.map((tool) => [tool.name, true]));
  const aggSaved = await first.request(`/api/mcp/aggregations/${mcpAggregation.id}/tools`, {
    method: 'PUT',
    body: { tools: aggDraft },
  });
  assert.equal(aggSaved.status, 200, aggSaved.text);
  const token = await first.request(`/api/mcp/aggregations/${mcpAggregation.id}/tokens`, {
    method: 'POST',
    body: {
      name: 'matrix-token',
      profile: 'full',
      rateLimit: 600,
      toolScope: [mcpToolNames[0]],
    },
  });
  assert.equal(token.status, 201, token.text);
  mcpToken = token.body.token;
  const full = await first.request(`/api/mcp/aggregations/${mcpAggregation.id}/tokens`, {
    method: 'POST',
    body: { name: 'matrix-full-token', profile: 'full', rateLimit: 600 },
  });
  assert.equal(full.status, 201, full.text);
  mcpFullToken = full.body.token;
}

async function migrateAndRestart() {
  await first.dispose();
  first = null;

  const dbPath = path.join(dataDir, 'subdeck.db');
  checkpointForMigration(dbPath);
  rewriteLegacySlugs(dbPath);
  const reportRun = runMigration(['--report', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(reportRun.status, 0, reportRun.stderr);
  const planFile = privateFileFromOutput(reportRun.stdout, 'report');
  const applyRun = runMigration([
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
    '--plan',
    planFile,
  ]);
  assert.equal(applyRun.status, 0, applyRun.stderr);
  const reportFile = privateFileFromOutput(applyRun.stdout, 'report');
  appliedReport = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(appliedReport.mode, 'apply');
  assert.equal(latestReport(dataDir).entries.length, appliedReport.entries.length);

  migrated = readMigratedState(dbPath);
  second = await startSyntheticInstance({
    preload: false,
    password: PASSWORD,
    dataDir,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await second.login();
}

test.before(async () => {
  const mockPort = await startStubAndFirstInstance();
  await seedAiAndSubscription(mockPort);
  await seedMcpServer(mockPort);
  await seedMcpAggregation(mockPort);
  await migrateAndRestart();
});

test.after(async () => {
  if (first) await first.dispose();
  if (second) await second.dispose();
  if (mockProc && mockProc.exitCode === null) mockProc.kill('SIGKILL');
  if (dataDir && fs.existsSync(dataDir)) fs.rmSync(dataDir, { recursive: true, force: true });
  if (stub) await stub.close();
});

const RESOURCE_MATRIX = [
  ['ruleProxy', 'text/plain'],
  ['ruleReplace', 'application/json'],
  ['ruleToc', 'application/json'],
  ['tvboxResource', 'application/json'],
  ['bookResource', 'application/json'],
  ['opmlResource', 'application/xml'],
  ['rawResource', 'text/plain'],
];

const AGGREGATE_MATRIX = [
  ['rulesProxyAgg', 'text/plain'],
  ['rulesReplaceAgg', 'application/json'],
  ['rulesTocAgg', 'application/json'],
  ['subOpen', 'text/yaml'],
  ['tvboxAgg', 'application/json'],
  ['bookAgg', 'application/json'],
];

async function expectMatrix(matrix, resolver) {
  for (const [key, contentType] of matrix) {
    const item = resolver(key, contentType);
    expectNotFound(await publicGet(item.oldPath), `${key} 旧链接`);
    expectPublicOk(await publicGet(item.newPath), `${key} 新链接`, contentType);
  }
}

/* 资源直链全部停用：旧 slug、新 slug、带旧 token 一律 404，且不区分资源状态。 */
async function expectResourceMatrix(matrix, resolver) {
  for (const [key] of matrix) {
    const item = resolver(key, '');
    expectNotFound(await publicGet(item.oldPath), `${key} 旧资源链接`);
    expectNotFound(await publicGet(item.newPath), `${key} 新资源链接`);
    expectNotFound(
      await publicGet(
        `${item.newPath}${item.newPath.includes('?') ? '&' : '?'}token=${encodeURIComponent(PUBLIC_TOKEN)}`,
      ),
      `${key} 新资源链接旧 token`,
    );
    const head = await publicGet(item.oldPath, { method: 'HEAD' });
    expectStatus404(head, `${key} 旧资源链接 HEAD`);
    assert.equal(head.headers['cache-control'], 'no-store', `${key} HEAD no-store`);
  }
}

async function assertResourceTokenMatrix() {
  // 资源 token 不再被公开路由读取：缺失/错误/正确 token 都是 404。
  for (const key of ['ruleToken', 'rawToken']) {
    const tokenResource = oldNewResource(key, 'text/plain');
    expectNotFound(await publicGet(tokenResource.oldPath), `${key} 旧链接`);
    expectNotFound(await publicGet(tokenResource.newPath), `${key} 缺失 token`);
    expectNotFound(
      await publicGet(`${tokenResource.newPath}?token=wrong-token`),
      `${key} 错误 token`,
    );
    expectNotFound(
      await publicGet(`${tokenResource.newPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
      `${key} 旧 token`,
    );
  }

  for (const key of ['ruleDisabled', 'rawDisabled']) {
    const item = oldNewResource(key, 'text/plain');
    expectNotFound(await publicGet(item.newPath), `${key} 停用`);
    expectNotFound(await publicGet(item.oldPath), `${key} 旧链接`);
  }
}

async function assertAggregateTokenMatrix() {
  const subToken = oldNewAggregate('subToken', 'text/yaml');
  expectNotFound(await publicGet(subToken.oldPath), '订阅 Token 旧链接');
  expectNotFound(await publicGet(subToken.newPath), '订阅 Token 缺失');
  expectNotFound(await publicGet(`${subToken.newPath}?token=wrong-token`), '订阅 Token 错误');
  expectPublicOk(
    await publicGet(`${subToken.newPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    '订阅 Token 正确',
    'text/yaml',
  );

  const subDisabled = oldNewAggregate('subDisabled', 'text/yaml');
  expectNotFound(await publicGet(subDisabled.newPath), '订阅停用');

  const profile = oldNewAggregate('profileAgg', 'text/yaml');
  expectNotFound(await publicGet(profile.oldPath), 'profile 旧链接');
  expectNotFound(await publicGet(profile.newPath), 'profile 缺失 Token');
  expectNotFound(await publicGet(`${profile.newPath}?token=wrong-token`), 'profile 错误 Token');
  expectPublicOk(
    await publicGet(`${profile.newPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    'profile 正确 Token',
    'text/yaml',
  );

  const hidden = oldNewAggregate('hidden', 'text/yaml');
  expectNotFound(await publicGet(hidden.oldPath), '隐藏订阅旧链接');
  expectNotFound(await publicGet(hidden.newPath), '隐藏订阅缺失 Token');
  expectPublicOk(
    await publicGet(`${hidden.newPath}?token=${encodeURIComponent(PUBLIC_TOKEN)}`),
    '隐藏订阅正确 Token',
    'text/yaml',
  );
}

async function assertAiAndUnknownSlugs() {
  const ai = oldNewAggregate('ai', 'application/json');
  expectStatus404(await publicGet(ai.oldPath), 'AI 旧链接');
  const aiNew = await publicGet(ai.newPath);
  assert.ok([401, 403].includes(aiNew.status), `AI 新链接鉴权状态=${aiNew.status}`);

  const oldBase = ai.oldPath;
  const newBase = ai.newPath;
  const subpaths = ['/v1/models', '/v1/messages', '/v1/chat/completions'];
  for (const subpath of subpaths) {
    expectStatus404(await publicGet(`${oldBase}${subpath}`), `AI 旧前缀 ${subpath}`);
    const unauthorized = await publicGet(`${newBase}${subpath}`);
    assert.equal(unauthorized.status, 401, `AI 新前缀 ${subpath} 缺失 Token`);
  }
  const models = await publicGet(`${newBase}/v1/models?token=${encodeURIComponent(PUBLIC_TOKEN)}`);
  assert.equal(models.status, 200, models.text);
  assert.equal(Array.isArray(models.body.data), true, 'AI /v1/models 响应结构');
  assert.ok(models.body.data.length > 0, 'AI /v1/models 为空');
  const modelId = models.body.data[0].id;
  const one = await publicGet(
    `${newBase}/v1/models/${encodeURIComponent(modelId)}?token=${encodeURIComponent(PUBLIC_TOKEN)}`,
  );
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.id, modelId);
  expectStatus404(
    await publicGet(`${oldBase}/v1/models/${encodeURIComponent(modelId)}?token=x`),
    'AI 旧前缀单模型',
  );
  expectNotFound(await publicGet(`/sub/unknown-slug`), '未知聚合');
  expectNotFound(await publicGet(`/sub/unknown-slug.yaml`), '未知聚合旧 .yaml');
  expectNotFound(await publicGet(`/rules/proxy/unknown-slug.list`), '未知资源');
}

test('资源直链全部 404；聚合旧链接 404、新链接 200/401/404，停用与错误 Token 404', async () => {
  await expectResourceMatrix(RESOURCE_MATRIX, oldNewResource);
  await assertResourceTokenMatrix();
  await expectMatrix(AGGREGATE_MATRIX, oldNewAggregate);
  await assertAggregateTokenMatrix();
  await assertAiAndUnknownSlugs();
});

test('HEAD/家庭状态页：旧 404、新 200，CSP/缓存头与长度一致', async () => {
  // 资源直链 HEAD 也 404；公开内容的 HEAD 语义用聚合（book_source）验证。
  const raw = oldNewResource('rawResource', 'text/plain');
  const rawHead = await publicGet(raw.newPath, { method: 'HEAD' });
  expectStatus404(rawHead, 'raw 资源 HEAD');
  assert.equal(rawHead.headers['cache-control'], 'no-store', 'raw HEAD no-store');
  const book = oldNewAggregate('bookAgg', 'application/json');
  const get = await publicGet(book.newPath);
  expectPublicOk(get, 'book GET', 'application/json');
  const head = await publicGet(book.newPath, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.buffer.length, 0);
  assert.equal(Number(head.headers['content-length']), get.buffer.length);
  assert.equal(head.headers.etag, get.headers.etag);
  assert.equal(head.headers['cache-control'], get.headers['cache-control']);

  const oldStatus = `/status/${legacy.family}`;
  const newStatus = `/status/${migrated.family}`;
  expectNotFound(await publicGet(oldStatus), '状态页旧链接');
  expectNotFound(await publicGet(newStatus), '状态页缺失 Token');
  expectNotFound(await publicGet(`${newStatus}?token=wrong-token`), '状态页错误 Token');
  const statusGet = await publicGet(
    `${newStatus}?token=${encodeURIComponent(fixtures.statusToken)}`,
  );
  assert.equal(statusGet.status, 200, statusGet.text);
  assert.match(String(statusGet.headers['content-security-policy']), /default-src 'none'/);
  assert.equal(statusGet.headers['referrer-policy'], 'no-referrer');
  assert.equal(statusGet.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(statusGet.headers['cache-control'], 'no-cache');
  const statusHead = await publicGet(
    `${newStatus}?token=${encodeURIComponent(fixtures.statusToken)}`,
    {
      method: 'HEAD',
    },
  );
  assert.equal(statusHead.status, 200);
  assert.equal(statusHead.buffer.length, 0);
  assert.equal(Number(statusHead.headers['content-length']), statusGet.buffer.length);
  assert.equal(
    statusHead.headers['content-security-policy'],
    statusGet.headers['content-security-policy'],
  );
  expectNotFound(await publicGet(`/status/unknown-status?token=x`), '未知状态页');
});

async function assertMcpRefreshAndFullList(newServerPath, newAggPath) {
  assert.equal(
    (await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { pathName: newServerPath })).status,
    401,
  );
  assert.equal(
    (await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { pathName: newAggPath })).status,
    401,
  );
  const refreshed = await second.request(
    `/api/mcp/aggregations/${mcpAggregation.id}/tools?refresh=1`,
  );
  assert.equal(refreshed.status, 200, refreshed.text);
  const draft = Object.fromEntries(refreshed.body.tools.map((tool) => [tool.name, true]));
  const saved = await second.request(`/api/mcp/aggregations/${mcpAggregation.id}/tools`, {
    method: 'PUT',
    body: { tools: draft },
  });
  assert.equal(saved.status, 200, saved.text);
  const fullListed = await rpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { token: mcpFullToken, pathName: newAggPath },
  );
  assert.equal(fullListed.status, 200, fullListed.text);
  const names = fullListed.body.result.tools.map((tool) => tool.name);
  assert.equal(names.length, mcpToolNames.length, 'MCP 工具总数变化');
  for (const name of names) {
    assert.equal(name.startsWith(`${migrated.mcpMember}__`), true, '工具名未使用新成员前缀');
    assert.equal(name.startsWith(`${legacy.mcpMember}__`), false, '工具名仍使用旧成员前缀');
  }
  return names;
}

async function assertMcpRestrictedScope(newAggPath) {
  const suffix = mcpToolNames[0].slice(`${mcpMemberSlug}__`.length);
  const expectedScoped = `${migrated.mcpMember}__${suffix}`;
  const limited = await rpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { token: mcpToken, pathName: newAggPath },
  );
  assert.equal(limited.status, 200, limited.text);
  assert.deepEqual(
    limited.body.result.tools.map((tool) => tool.name),
    [expectedScoped],
    '受限 Token 前缀未重写或工具数变化',
  );
  const called = await rpc(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: expectedScoped, arguments: {} },
    },
    { token: mcpToken, pathName: newAggPath },
  );
  assert.equal(called.status, 200, called.text);
  assert.equal(called.body.result !== undefined || called.body.error !== undefined, true);
  const oldCalled = await rpc(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: `${legacy.mcpMember}__${suffix}`, arguments: {} },
    },
    { token: mcpToken, pathName: newAggPath },
  );
  assert.equal(oldCalled.status, 200, oldCalled.text);
  assert.equal(oldCalled.body.error?.code, -32602);
  assert.match(String(oldCalled.body.error?.message), /tool_not_found|未知工具|tool not found/i);
}

function assertMcpReport(names) {
  const changes = appliedReport.mcp_tool_prefix_changes;
  const memberChange = changes.find((change) => change.old_prefix === `${legacy.mcpMember}__`);
  assert.ok(memberChange, '报告缺少成员工具前缀变化');
  assert.equal(memberChange.aggregation_id, Number(mcpAggregation.id));
  assert.equal(memberChange.new_prefix, `${migrated.mcpMember}__`);
  assert.equal(
    names.every((name) => name.startsWith(memberChange.new_prefix)),
    true,
    'tools/list 与报告前缀不一致',
  );
  const scopeChanges = appliedReport.mcp_tool_scope_rewrites;
  assert.equal(scopeChanges.length, 1);
  assert.equal(scopeChanges[0].token_id > 0, true);
  assert.equal(scopeChanges[0].old_prefix, `${legacy.mcpMember}__`);
  assert.equal(scopeChanges[0].new_prefix, `${migrated.mcpMember}__`);
  assert.equal(scopeChanges[0].rewritten, 1);
  assert.equal(scopeChanges[0].unmatched, 0);
}

test('MCP：旧端点/旧工具名失效，受限 Token toolScope 前缀重写后仍可列出/调用', async () => {
  const oldServerPath = `/mcp/s/${legacy.mcpServer}`;
  const newServerPath = `/mcp/s/${migrated.mcpServer}`;
  const oldAggPath = `/mcp/g/${legacy.mcpAggregation}`;
  const newAggPath = `/mcp/g/${migrated.mcpAggregation}`;
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  expectStatus404(await rpc(ping, { pathName: oldServerPath }), 'MCP 资源旧端点');
  expectStatus404(await rpc(ping, { pathName: oldAggPath }), 'MCP 聚合旧端点');
  expectStatus404(await rpc(ping, { pathName: '/mcp/s/unknown-mcp' }), 'MCP 未知端点');
  assert.equal((await rpc(ping, { token: mcpToken, pathName: oldAggPath })).status, 404);
  assert.equal((await rpc(ping, { token: mcpToken, pathName: newAggPath })).status, 200);
  const mismatch = await rpc(ping, { token: mcpToken, pathName: newServerPath });
  assert.equal(mismatch.status, 403, mismatch.text);
  assert.equal(mismatch.body.error.data.error_code, 'token_endpoint_mismatch');

  const aggregationOff = await second.request(`/api/mcp/aggregations/${mcpAggregation.id}`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(aggregationOff.status, 200, aggregationOff.text);
  const disabled = await rpc(ping, { token: mcpToken, pathName: newAggPath });
  assert.equal(disabled.status, 403, disabled.text);
  assert.equal(disabled.body.error.data.error_code, 'endpoint_disabled');
  const aggregationOn = await second.request(`/api/mcp/aggregations/${mcpAggregation.id}`, {
    method: 'PUT',
    body: { enabled: true },
  });
  assert.equal(aggregationOn.status, 200, aggregationOn.text);
  assert.equal((await rpc(ping, { token: mcpToken, pathName: newAggPath })).status, 200);

  const names = await assertMcpRefreshAndFullList(newServerPath, newAggPath);
  await assertMcpRestrictedScope(newAggPath);
  assertMcpReport(names);
});
