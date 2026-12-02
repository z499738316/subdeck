import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  freePort,
  requestFailureMessage,
  startSyntheticInstance,
} from './helpers/p2cd-instance.js';

/*
 * P4：38 条 MCP 管理路由逐条契约测试。
 *
 * 覆盖每条路由的未登录 401、成功状态/关键字段、需求标注的错误分支、
 * 写路由审计/只读路由不审计、Token 明文仅在创建/轮换响应、全局掩码。
 * 上游使用 127.0.0.1 回环 mock，绝无真实外呼。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mockScript = path.join(root, 'test', 'fixtures', 'mcp-mock-http.mjs');
const suffix = crypto.randomBytes(3).toString('hex');
const TOKEN_RE = /sk-[A-Za-z0-9]{48}/;
const TOKEN_ANCHORED = /^sk-[A-Za-z0-9]{48}$/;
const CONFIG_SECRET = `p4-config-secret-${suffix}`;
const HEADER_SECRET = `Bearer p4-header-secret-${suffix}`;

let instance = null;
let mock = null;
let origin = '';
const responses = [];
const ids = {
  resource: 0,
  resourceB: 0,
  aggregation: 0,
  member: 0,
  tokenBuiltin: 0,
  slugs: { resource: '', resourceB: '', aggregation: '', member: '' },
};
const plain = {};

async function waitForPort(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const ok = await new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`mock 端口 ${port} 未就绪`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

function record(entry) {
  responses.push(entry);
  return entry;
}

async function call(pathname, { method = 'GET', body, auth = true } = {}) {
  const result = await instance.request(pathname, { method, body, auth });
  return record({ pathname, method, body, ...result });
}

function expectJson(result, status, label) {
  assert.equal(result.status, status, `${label} status`);
  assert.match(result.headers['content-type'] || '', /^application\/json; charset=utf-8$/, label);
  assert.equal(result.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(Number(result.headers['content-length']), result.buffer.length, `${label} length`);
}

function expectError(result, status, code, label) {
  expectJson(result, status, label);
  assert.equal(result.body?.error?.code, code, `${label} code`);
}

function expectErrorMessage(result, status, message, label) {
  expectJson(result, status, label);
  assert.equal(result.body?.error?.message, message, `${label} message`);
}

function auditCount() {
  return Number(instance.query.get('SELECT COUNT(*) AS n FROM audit_logs').n);
}

function latestAudit(action) {
  return instance.query.get(
    'SELECT action, target_type, target_id, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1',
    [action],
  );
}

function assertAudit(action, label) {
  const row = latestAudit(action);
  assert.ok(row, `${label} 应有审计 ${action}`);
  assert.notEqual(row.target_type, '', `${label} target_type`);
  return row;
}

async function expectNoAudit(fn, label) {
  const beforeCount = auditCount();
  const result = await fn();
  assert.equal(auditCount(), beforeCount, `${label} 不应产生审计`);
  return result;
}

function expectFields(value, fields, label) {
  assert.ok(value && typeof value === 'object', `${label} 应为对象`);
  for (const field of fields) assert.ok(field in value, `${label} 缺少字段 ${field}`);
}

async function createResource(name, extra = {}) {
  const result = await call('/api/mcp/servers', {
    method: 'POST',
    body: {
      name,
      slug: `p4-res-${crypto.randomBytes(3).toString('hex')}`,
      transport: 'http',
      url: `${origin}/mcp`,
      allowPrivate: true,
      directEnabled: true,
      timeout: 2,
      ...extra,
    },
  });
  expectJson(result, 201, '创建资源');
  return result.body.server;
}

async function createAggregation(name, extra = {}) {
  const result = await call('/api/mcp/aggregations', {
    method: 'POST',
    body: { name, slug: `p4-agg-${crypto.randomBytes(3).toString('hex')}`, ...extra },
  });
  expectJson(result, 201, '创建聚合');
  return result.body.aggregation;
}

async function createMember(aggregationId, name, extra = {}) {
  const result = await call(`/api/mcp/aggregations/${aggregationId}/servers`, {
    method: 'POST',
    body: {
      name,
      slug: `p4-mem-${crypto.randomBytes(3).toString('hex')}`,
      transport: 'http',
      url: `${origin}/mcp`,
      allowPrivate: true,
      timeout: 2,
      ...extra,
    },
  });
  expectJson(result, 201, '创建成员');
  return result.body.server;
}

async function createToken(pathname, name, extra = {}) {
  const result = await call(pathname, { method: 'POST', body: { name, ...extra } });
  expectJson(result, 201, `创建 Token ${name}`);
  return result.body;
}

function assertClean(entry) {
  const label = `${entry.method} ${entry.pathname}`;
  const text = entry.text;
  assert.doesNotMatch(text, /token_hash|config_cipher/, `${label} 泄露内部字段`);
  for (const row of instance.query.all('SELECT token_hash FROM mcp_tokens')) {
    assert.equal(text.includes(row.token_hash), false, `${label} 泄露 token_hash`);
  }
  const isTokenWrite =
    /^\/api\/mcp\/(servers\/\d+\/tokens|aggregations\/\d+\/tokens|tokens)$/.test(entry.pathname) ||
    /^\/api\/mcp\/tokens\/\d+\/rotate$/.test(entry.pathname);
  const allowToken = isTokenWrite && entry.method === 'POST';
  const allowConfig =
    entry.pathname.startsWith('/api/mcp/export') && String(entry.pathname).includes('plaintext=1');
  if (!allowToken) assert.doesNotMatch(text, TOKEN_RE, `${label} 泄露 Token 明文`);
  if (!allowConfig) {
    assert.equal(text.includes(CONFIG_SECRET), false, `${label} 泄露 env 值`);
    assert.equal(text.includes(HEADER_SECRET), false, `${label} 泄露 header 值`);
  }
}

before(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  mock = spawn(process.execPath, [mockScript, String(port), 'http', '2'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  await waitForPort(port);
  instance = await startSyntheticInstance({
    env: { SUBDECK_SYNTHETIC_ALLOW_ORIGIN: origin },
  });
  await instance.login();
  const resource = await createResource(`P4 资源 ${suffix}`, {
    env: { P4_CONFIG_SECRET: CONFIG_SECRET },
    headers: { Authorization: HEADER_SECRET },
  });
  ids.resource = resource.id;
  ids.slugs.resource = resource.slug;
  const resourceB = await createResource(`P4 资源 B ${suffix}`);
  ids.resourceB = resourceB.id;
  ids.slugs.resourceB = resourceB.slug;
  const check = await call(`/api/mcp/servers/${ids.resource}/check`, { method: 'POST' });
  expectJson(check, 200, '资源检查');
  const aggregation = await createAggregation(`P4 聚合 ${suffix}`);
  ids.aggregation = aggregation.id;
  ids.slugs.aggregation = aggregation.slug;
  const member = await createMember(ids.aggregation, `P4 成员 ${suffix}`);
  ids.member = member.id;
  ids.slugs.member = member.slug;
  const memberCheck = await call(
    `/api/mcp/aggregations/${ids.aggregation}/servers/${ids.member}/check`,
    { method: 'POST' },
  );
  expectJson(memberCheck, 200, '成员检查');
  const builtinToken = await createToken('/api/mcp/tokens', 'p4-builtin-token');
  ids.tokenBuiltin = builtinToken.item.id;
  plain.builtin = builtinToken.plaintext;
  await createToken(`/api/mcp/servers/${ids.resource}/tokens`, 'p4-resource-token');
  await createToken(`/api/mcp/aggregations/${ids.aggregation}/tokens`, 'p4-aggregation-token');
});

after(async () => {
  if (instance) await instance.dispose();
  if (mock) {
    mock.kill('SIGKILL');
    await new Promise((resolve) => {
      if (mock.exitCode !== null) resolve();
      else mock.once('exit', resolve);
    });
  }
});

test('#10 GET /api/mcp/servers：401 + 列表字段 + 不审计', async () => {
  const unauth = await call('/api/mcp/servers', { auth: false });
  expectJson(unauth, 401, 'servers 未登录');
  const result = await expectNoAudit(() => call('/api/mcp/servers'), 'servers 列表');
  expectJson(result, 200, 'servers 列表');
  expectFields(result.body, ['items', 'builtin', 'builtinCount', 'serverCount', 'baseUrl'], 'list');
  assert.equal(result.body.items[0].id, 0);
  assert.equal(result.body.builtinCount, 1);
  assert.equal(result.body.serverCount, result.body.items.length);
});

test('#11 POST /api/mcp/servers：401 + 201 + 400/409 + 审计', async () => {
  const unauth = await call('/api/mcp/servers', { method: 'POST', body: {}, auth: false });
  expectJson(unauth, 401, 'create server 未登录');
  const invalidName = await call('/api/mcp/servers', {
    method: 'POST',
    body: { name: '', transport: 'http', url: `${origin}/mcp` },
  });
  // 基线把“名称为空”归入 invalid_config（聚合才是 invalid_name）；P4 不改语义。
  expectError(invalidName, 400, 'invalid_config', 'create server 空名');
  const invalidConfig = await call('/api/mcp/servers', {
    method: 'POST',
    body: { name: `bad-${suffix}`, transport: 'bogus' },
  });
  expectError(invalidConfig, 400, 'invalid_config', 'create server 配置');
  const invalidField = await call('/api/mcp/servers', {
    method: 'POST',
    body: { name: `bad-${suffix}`, transport: 'http', aggregationId: 1 },
  });
  expectError(invalidField, 400, 'invalid_field', 'create server 跨层字段');
  const conflict = await call('/api/mcp/servers', {
    method: 'POST',
    body: {
      name: `dup-${suffix}`,
      slug: ids.slugs.resource,
      transport: 'http',
      url: `${origin}/mcp`,
      allowPrivate: true,
    },
  });
  expectError(conflict, 409, 'slug_conflict', 'create server slug 冲突');
  const created = await createResource(`P4 新建 ${suffix}`);
  expectFields(created, ['id', 'name', 'slug', 'transport', 'directPath', 'tokenCount'], 'server');
  const row = assertAudit('mcp.create', 'create server');
  assert.equal(row.target_type, 'mcp');
  assert.equal(row.target_id, created.id);
});

test('#12 GET /api/mcp/export：401 + 200 + 400/404 + 审计', async () => {
  const unauth = await call('/api/mcp/export', { auth: false });
  expectJson(unauth, 401, 'export 未登录');
  const ok = await call('/api/mcp/export');
  expectJson(ok, 200, 'export 默认');
  expectFields(
    ok.body,
    ['target', 'format', 'serverCount', 'variables', 'warnings', 'config'],
    'export',
  );
  assert.equal(ok.body.format, 'claude');
  assert.ok(ok.body.config.mcpServers.subdeck);
  const builtin = await call('/api/mcp/export?builtinOnly=1');
  expectJson(builtin, 200, 'export builtinOnly');
  assert.equal(builtin.body.target, 'resource');
  const invalidFormat = await call('/api/mcp/export?format=bad');
  expectError(invalidFormat, 400, 'invalid_format', 'export 格式');
  const confirm = await call('/api/mcp/export?plaintext=1');
  expectError(confirm, 400, 'confirmation_required', 'export 明文确认');
  const invalidTarget = await call('/api/mcp/export?target=bad');
  expectError(invalidTarget, 400, 'invalid_target', 'export target');
  const invalidId = await call('/api/mcp/export?target=resource&id=abc');
  expectJson(invalidId, 400, 'export id');
  const missing = await call('/api/mcp/export?target=resource&id=999999');
  expectError(missing, 404, 'not_found', 'export 不存在');
  assertAudit('mcp.export', 'export 审计');
});

test('#13 GET /api/mcp/public-url：401 + 200 + 不审计', async () => {
  const unauth = await call('/api/mcp/public-url', { auth: false });
  expectJson(unauth, 401, 'public-url 未登录');
  const result = await expectNoAudit(() => call('/api/mcp/public-url'), 'public-url');
  expectJson(result, 200, 'public-url');
  expectFields(result.body, ['baseUrl', 'urlSource', 'publicUrlAvailable'], 'public-url');
});

test('#14 GET /api/mcp/servers/:id/tools：401 + 内置/外部 + 404', async () => {
  const unauth = await call('/api/mcp/servers/0/tools', { auth: false });
  expectJson(unauth, 401, 'server tools 未登录');
  const builtin = await expectNoAudit(() => call('/api/mcp/servers/0/tools'), '内置工具');
  expectJson(builtin, 200, '内置工具');
  expectFields(
    builtin.body,
    ['tools', 'categories', 'profiles', 'toolCount', 'enabledCount'],
    'tools',
  );
  const external = await call(`/api/mcp/servers/${ids.resource}/tools`);
  expectJson(external, 200, '外部工具');
  assert.ok(external.body.toolCount >= 2, '外部工具数量');
  const missing = await call('/api/mcp/servers/999999/tools');
  expectError(missing, 404, 'not_found', '工具不存在服务器');
});

test('#15 PUT /api/mcp/servers/:id/tools：401 + 200 + 400 + 审计', async () => {
  const unauth = await call('/api/mcp/servers/0/tools', { method: 'PUT', body: {}, auth: false });
  expectJson(unauth, 401, 'update tools 未登录');
  const ok = await call('/api/mcp/servers/0/tools', {
    method: 'PUT',
    body: { tools: { list_resources: false } },
  });
  expectJson(ok, 200, 'update tools');
  expectFields(ok.body, ['changed', 'tools', 'listChangedSent', 'config'], 'update tools');
  assert.equal(ok.body.changed, 1);
  const unknown = await call('/api/mcp/servers/0/tools', {
    method: 'PUT',
    body: { tools: { not_a_tool: true } },
  });
  expectError(unknown, 400, 'unknown_tool', '未知工具');
  const unknownCategory = await call('/api/mcp/servers/0/tools', {
    method: 'PUT',
    body: { categories: { nope: true } },
  });
  expectError(unknownCategory, 400, 'unknown_category', '未知分类');
  const invalid = await call('/api/mcp/servers/0/tools', { method: 'PUT', body: {} });
  expectError(invalid, 400, 'invalid_params', '缺参数');
  const row = assertAudit('mcp.tools_update', 'update tools');
  assert.equal(row.target_type, 'mcp');
});

test('#16 GET /api/mcp/servers/:id/tokens：401 + 200 仅前缀', async () => {
  const unauth = await call(`/api/mcp/servers/${ids.resource}/tokens`, { auth: false });
  expectJson(unauth, 401, 'server tokens 未登录');
  const result = await expectNoAudit(
    () => call(`/api/mcp/servers/${ids.resource}/tokens`),
    'server tokens',
  );
  expectJson(result, 200, 'server tokens');
  expectFields(
    result.body,
    ['items', 'summary', 'endpointType', 'endpointId', 'profiles'],
    'tokens',
  );
  assert.equal(result.body.endpointType, 'resource');
  assert.equal(result.body.endpointId, ids.resource);
  for (const item of result.body.items) {
    assert.equal(item.tokenPrefix.length, 12);
    assert.equal('token' in item, false);
    assert.equal('plaintext' in item, false);
  }
});

test('#17 POST /api/mcp/servers/:id/tokens：401 + 201 明文一次 + 400/404 + 审计', async () => {
  const unauth = await call(`/api/mcp/servers/${ids.resource}/tokens`, {
    method: 'POST',
    body: {},
    auth: false,
  });
  expectJson(unauth, 401, 'create server token 未登录');
  const ok = await createToken(`/api/mcp/servers/${ids.resource}/tokens`, 'p4-route17');
  assert.match(ok.plaintext, TOKEN_ANCHORED);
  assert.equal(ok.token, ok.plaintext);
  const invalidName = await call(`/api/mcp/servers/${ids.resource}/tokens`, {
    method: 'POST',
    body: { name: '' },
  });
  expectError(invalidName, 400, 'invalid_name', 'token 空名');
  const invalidProfile = await call(`/api/mcp/servers/${ids.resource}/tokens`, {
    method: 'POST',
    body: { name: 'bad-profile', profile: 'root' },
  });
  expectError(invalidProfile, 400, 'invalid_profile', 'token profile');
  const missing = await call('/api/mcp/servers/999999/tokens', {
    method: 'POST',
    body: { name: 'missing-server' },
  });
  expectErrorMessage(missing, 404, 'MCP 服务器不存在', 'token 服务器不存在');
  const row = assertAudit('mcp.token_create', 'create server token');
  assert.equal(row.target_type, 'mcp_token');
  assert.doesNotMatch(row.detail, TOKEN_RE);
});

test('#18 GET /api/mcp/servers/:id：401 + 内置/外部 + 404', async () => {
  const unauth = await call(`/api/mcp/servers/${ids.resource}`, { auth: false });
  expectJson(unauth, 401, 'get server 未登录');
  const builtin = await call('/api/mcp/servers/0');
  expectJson(builtin, 200, '内置服务器');
  assert.equal(builtin.body.server.builtin, true);
  const external = await expectNoAudit(
    () => call(`/api/mcp/servers/${ids.resource}`),
    'get server',
  );
  expectJson(external, 200, '外部服务器');
  assert.equal(external.body.server.id, ids.resource);
  const missing = await call('/api/mcp/servers/999999');
  expectErrorMessage(missing, 404, 'MCP 服务器不存在', '服务器不存在');
});

test('#19 PUT /api/mcp/servers/:id：401 + 200 + 400/404/409 + 审计', async () => {
  const unauth = await call(`/api/mcp/servers/${ids.resource}`, {
    method: 'PUT',
    body: { name: 'x' },
    auth: false,
  });
  expectJson(unauth, 401, 'update server 未登录');
  const builtinLocked = await call('/api/mcp/servers/0', { method: 'PUT', body: { name: 'x' } });
  expectError(builtinLocked, 400, 'builtin_locked', '内置锁定');
  const ok = await call(`/api/mcp/servers/${ids.resource}`, {
    method: 'PUT',
    body: { name: `P4 资源 ${suffix} 改名` },
  });
  expectJson(ok, 200, 'update server');
  assert.equal(ok.body.server.name, `P4 资源 ${suffix} 改名`);
  const conflict = await call(`/api/mcp/servers/${ids.resource}`, {
    method: 'PUT',
    body: { slug: ids.slugs.resourceB },
  });
  expectError(conflict, 409, 'slug_conflict', 'update server slug 冲突');
  const missing = await call('/api/mcp/servers/999999', { method: 'PUT', body: { name: 'x' } });
  expectError(missing, 404, 'not_found', '更新不存在服务器');
  assertAudit('mcp.update', 'update server');
});

test('#20 DELETE /api/mcp/servers/:id：401 + 200 + 400/404 + 审计', async () => {
  const target = await createResource(`P4 待删 ${suffix}`);
  const unauth = await call(`/api/mcp/servers/${target.id}`, { method: 'DELETE', auth: false });
  expectJson(unauth, 401, 'delete server 未登录');
  const builtinLocked = await call('/api/mcp/servers/0', { method: 'DELETE' });
  expectError(builtinLocked, 400, 'builtin_locked', '删除内置');
  const ok = await call(`/api/mcp/servers/${target.id}`, { method: 'DELETE' });
  expectJson(ok, 200, 'delete server');
  assert.equal(ok.body.ok, true);
  const again = await call(`/api/mcp/servers/${target.id}`, { method: 'DELETE' });
  expectErrorMessage(again, 404, 'MCP 服务器不存在', '重复删除');
  assertAudit('mcp.delete', 'delete server');
});

test('#21 POST /api/mcp/servers/:id/check：401 + 200 + 404 + 审计', async () => {
  const unauth = await call(`/api/mcp/servers/${ids.resource}/check`, {
    method: 'POST',
    auth: false,
  });
  expectJson(unauth, 401, 'check server 未登录');
  const builtin = await call('/api/mcp/servers/0/check', { method: 'POST' });
  expectJson(builtin, 200, '内置检查');
  expectFields(
    builtin.body.result,
    ['status', 'httpStatus', 'toolCount', 'errorCode'],
    'builtin check',
  );
  const external = await call(`/api/mcp/servers/${ids.resource}/check`, { method: 'POST' });
  expectJson(external, 200, '外部检查');
  assert.equal(external.body.result.status, 'on');
  const missing = await call('/api/mcp/servers/999999/check', { method: 'POST' });
  expectError(missing, 404, 'not_found', '检查不存在服务器');
  assertAudit('mcp.check', 'check server');
});

test('#22 GET /api/mcp/aggregations：401 + 200 + 不审计', async () => {
  const unauth = await call('/api/mcp/aggregations', { auth: false });
  expectJson(unauth, 401, 'aggregations 未登录');
  const result = await expectNoAudit(() => call('/api/mcp/aggregations'), '聚合列表');
  expectJson(result, 200, '聚合列表');
  expectFields(result.body, ['items', 'aggregationCount', 'baseUrl', 'urlSource'], 'aggregations');
  assert.ok(result.body.aggregationCount >= 1);
});

test('#23 POST /api/mcp/aggregations：401 + 201 + 400/409 + 审计', async () => {
  const unauth = await call('/api/mcp/aggregations', { method: 'POST', body: {}, auth: false });
  expectJson(unauth, 401, 'create aggregation 未登录');
  const invalidName = await call('/api/mcp/aggregations', { method: 'POST', body: { name: '' } });
  expectError(invalidName, 400, 'invalid_name', '聚合空名');
  const invalidField = await call('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'x', resourceId: 1 },
  });
  expectError(invalidField, 400, 'invalid_field', '聚合跨层字段');
  const conflict = await call('/api/mcp/aggregations', {
    method: 'POST',
    body: { name: 'dup', slug: ids.slugs.aggregation },
  });
  expectError(conflict, 409, 'slug_conflict', '聚合 slug 冲突');
  const created = await createAggregation(`P4 新聚合 ${suffix}`);
  expectFields(created, ['id', 'name', 'slug', 'path', 'serverCount'], 'aggregation');
  const row = assertAudit('mcp.aggregation_create', 'create aggregation');
  assert.equal(row.target_type, 'mcp_aggregation');
});

test('#24 GET /api/mcp/aggregations/:id/tools：401 + 200 + 404', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/tools`, { auth: false });
  expectJson(unauth, 401, 'agg tools 未登录');
  const ok = await expectNoAudit(
    () => call(`/api/mcp/aggregations/${ids.aggregation}/tools`),
    'agg tools',
  );
  expectJson(ok, 200, 'agg tools');
  expectFields(ok.body, ['aggregation', 'tools', 'toolCount', 'enabledCount'], 'agg tools');
  const missing = await call('/api/mcp/aggregations/999999/tools');
  expectError(missing, 404, 'not_found', '聚合工具不存在');
});

test('#25 PUT /api/mcp/aggregations/:id/tools：401 + 200 + 400/404 + 审计', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/tools`, {
    method: 'PUT',
    body: {},
    auth: false,
  });
  expectJson(unauth, 401, 'update agg tools 未登录');
  const member = instance.query.get('SELECT slug FROM mcp_aggregation_servers WHERE id = ?', [
    ids.member,
  ]);
  const ok = await call(`/api/mcp/aggregations/${ids.aggregation}/tools`, {
    method: 'PUT',
    body: { tools: { [`${member.slug}__echo`]: true } },
  });
  expectJson(ok, 200, 'update agg tools');
  expectFields(ok.body, ['changed', 'aggregationId', 'updatedAt', 'config'], 'agg tools update');
  const unknown = await call(`/api/mcp/aggregations/${ids.aggregation}/tools`, {
    method: 'PUT',
    body: { tools: { nope__echo: true } },
  });
  expectError(unknown, 400, 'unknown_tool', '聚合未知工具');
  const invalid = await call(`/api/mcp/aggregations/${ids.aggregation}/tools`, {
    method: 'PUT',
    body: {},
  });
  expectError(invalid, 400, 'invalid_params', '聚合缺参数');
  const missing = await call('/api/mcp/aggregations/999999/tools', {
    method: 'PUT',
    body: { tools: { x__echo: true } },
  });
  expectError(missing, 404, 'not_found', '聚合不存在工具更新');
  assertAudit('mcp.tools_update', 'agg tools audit');
});

test('#26 GET /api/mcp/aggregations/:id/tokens：401 + 200 仅前缀', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/tokens`, { auth: false });
  expectJson(unauth, 401, 'agg tokens 未登录');
  const ok = await expectNoAudit(
    () => call(`/api/mcp/aggregations/${ids.aggregation}/tokens`),
    'agg tokens',
  );
  expectJson(ok, 200, 'agg tokens');
  assert.equal(ok.body.endpointType, 'aggregation');
  assert.equal(ok.body.endpointId, ids.aggregation);
  for (const item of ok.body.items) assert.equal(item.tokenPrefix.length, 12);
});

test('#27 POST /api/mcp/aggregations/:id/tokens：401 + 201 + 400/404 + 审计', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/tokens`, {
    method: 'POST',
    body: {},
    auth: false,
  });
  expectJson(unauth, 401, 'create agg token 未登录');
  const ok = await createToken(`/api/mcp/aggregations/${ids.aggregation}/tokens`, 'p4-route27');
  assert.match(ok.plaintext, TOKEN_ANCHORED);
  const invalidProfile = await call(`/api/mcp/aggregations/${ids.aggregation}/tokens`, {
    method: 'POST',
    body: { name: 'bad', profile: 'root' },
  });
  expectError(invalidProfile, 400, 'invalid_profile', 'agg token profile');
  const missing = await call('/api/mcp/aggregations/999999/tokens', {
    method: 'POST',
    body: { name: 'missing' },
  });
  expectErrorMessage(missing, 404, '聚合不存在', 'agg token 聚合不存在');
  assertAudit('mcp.token_create', 'create agg token');
});

test('#28 POST /api/mcp/aggregations/:id/check：401 + 200 + 404 + 审计', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/check`, {
    method: 'POST',
    auth: false,
  });
  expectJson(unauth, 401, 'agg check 未登录');
  const ok = await call(`/api/mcp/aggregations/${ids.aggregation}/check`, { method: 'POST' });
  expectJson(ok, 200, 'agg check');
  expectFields(ok.body, ['results', 'aggregation'], 'agg check');
  assert.ok(Array.isArray(ok.body.results));
  const missing = await call('/api/mcp/aggregations/999999/check', { method: 'POST' });
  expectError(missing, 404, 'not_found', '聚合检查不存在');
  assertAudit('mcp.aggregation_check', 'agg check 审计');
});

test('#29 POST /api/mcp/aggregations/:id/servers：401 + 201 + 400/404/409 + 审计', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}/servers`, {
    method: 'POST',
    body: {},
    auth: false,
  });
  expectJson(unauth, 401, 'create member 未登录');
  const invalidConfig = await call(`/api/mcp/aggregations/${ids.aggregation}/servers`, {
    method: 'POST',
    body: { name: 'bad', transport: 'http' },
  });
  expectError(invalidConfig, 400, 'invalid_config', '成员配置');
  const missing = await call('/api/mcp/aggregations/999999/servers', {
    method: 'POST',
    body: { name: 'x', transport: 'http', url: `${origin}/mcp`, allowPrivate: true },
  });
  expectError(missing, 404, 'not_found', '聚合不存在创建成员');
  const member = await createMember(ids.aggregation, `P4 新成员 ${suffix}`);
  expectFields(member, ['id', 'aggregationId', 'name', 'slug'], 'member');
  const conflict = await call(`/api/mcp/aggregations/${ids.aggregation}/servers`, {
    method: 'POST',
    body: {
      name: 'dup',
      slug: member.slug,
      transport: 'http',
      url: `${origin}/mcp`,
      allowPrivate: true,
    },
  });
  expectError(conflict, 409, 'slug_conflict', '成员 slug 冲突');
  const row = assertAudit('mcp.member_create', 'create member');
  assert.equal(row.target_type, 'mcp_aggregation_member');
});

test('#30 PUT /api/mcp/aggregations/:id/servers/:serverId：401 + 200 + 404 + 审计', async () => {
  const pathName = `/api/mcp/aggregations/${ids.aggregation}/servers/${ids.member}`;
  const unauth = await call(pathName, { method: 'PUT', body: { name: 'x' }, auth: false });
  expectJson(unauth, 401, 'update member 未登录');
  const ok = await call(pathName, { method: 'PUT', body: { name: `P4 成员 ${suffix} 改名` } });
  expectJson(ok, 200, 'update member');
  assert.equal(ok.body.server.name, `P4 成员 ${suffix} 改名`);
  const missing = await call(`/api/mcp/aggregations/${ids.aggregation}/servers/999999`, {
    method: 'PUT',
    body: { name: 'x' },
  });
  expectError(missing, 404, 'not_found', '成员不存在');
  assertAudit('mcp.member_update', 'update member');
});

test('#31 DELETE /api/mcp/aggregations/:id/servers/:serverId：401 + 200 + 404 + 审计', async () => {
  const member = await createMember(ids.aggregation, `P4 待删成员 ${suffix}`);
  const pathName = `/api/mcp/aggregations/${ids.aggregation}/servers/${member.id}`;
  const unauth = await call(pathName, { method: 'DELETE', auth: false });
  expectJson(unauth, 401, 'delete member 未登录');
  const ok = await call(pathName, { method: 'DELETE' });
  expectJson(ok, 200, 'delete member');
  assert.equal(ok.body.ok, true);
  const again = await call(pathName, { method: 'DELETE' });
  expectError(again, 404, 'not_found', '重复删除成员');
  assertAudit('mcp.member_delete', 'delete member');
});

test('#32 POST /api/mcp/aggregations/:id/servers/:serverId/check：401 + 200 + 404 + 审计', async () => {
  const pathName = `/api/mcp/aggregations/${ids.aggregation}/servers/${ids.member}/check`;
  const unauth = await call(pathName, { method: 'POST', auth: false });
  expectJson(unauth, 401, 'member check 未登录');
  const ok = await call(pathName, { method: 'POST' });
  expectJson(ok, 200, 'member check');
  expectFields(ok.body, ['member', 'result'], 'member check');
  const missing = await call(`/api/mcp/aggregations/${ids.aggregation}/servers/999999/check`, {
    method: 'POST',
  });
  expectError(missing, 404, 'not_found', '成员检查不存在');
  assertAudit('mcp.member_check', 'member check 审计');
});

test('#33 GET /api/mcp/aggregations/:id：401 + 200 + 404', async () => {
  const unauth = await call(`/api/mcp/aggregations/${ids.aggregation}`, { auth: false });
  expectJson(unauth, 401, 'get aggregation 未登录');
  const ok = await expectNoAudit(
    () => call(`/api/mcp/aggregations/${ids.aggregation}`),
    'get aggregation',
  );
  expectJson(ok, 200, 'get aggregation');
  assert.equal(ok.body.aggregation.id, ids.aggregation);
  const missing = await call('/api/mcp/aggregations/999999');
  expectErrorMessage(missing, 404, '聚合不存在', '聚合不存在');
});

test('#34 PUT /api/mcp/aggregations/:id：401 + 200 + 404 + 审计', async () => {
  const pathName = `/api/mcp/aggregations/${ids.aggregation}`;
  const unauth = await call(pathName, { method: 'PUT', body: { name: 'x' }, auth: false });
  expectJson(unauth, 401, 'update aggregation 未登录');
  const ok = await call(pathName, { method: 'PUT', body: { name: `P4 聚合 ${suffix} 改名` } });
  expectJson(ok, 200, 'update aggregation');
  assert.equal(ok.body.aggregation.name, `P4 聚合 ${suffix} 改名`);
  const missing = await call('/api/mcp/aggregations/999999', {
    method: 'PUT',
    body: { name: 'x' },
  });
  expectErrorMessage(missing, 404, '聚合不存在', '更新不存在聚合');
  assertAudit('mcp.aggregation_update', 'update aggregation');
});

test('#35 DELETE /api/mcp/aggregations/:id：401 + 400 确认 + 200 + 404 + 审计', async () => {
  const target = await createAggregation(`P4 待删聚合 ${suffix}`);
  const pathName = `/api/mcp/aggregations/${target.id}`;
  const unauth = await call(pathName, { method: 'DELETE', auth: false });
  expectJson(unauth, 401, 'delete aggregation 未登录');
  const noConfirm = await call(pathName, { method: 'DELETE' });
  expectError(noConfirm, 400, 'confirmation_required', '删除聚合确认');
  const ok = await call(`${pathName}?confirm=1`, { method: 'DELETE' });
  expectJson(ok, 200, 'delete aggregation');
  assert.equal(ok.body.ok, true);
  const again = await call(`${pathName}?confirm=1`, { method: 'DELETE' });
  expectErrorMessage(again, 404, '聚合不存在', '重复删除聚合');
  assertAudit('mcp.aggregation_delete', 'delete aggregation');
});

test('#36 GET /api/mcp/tools：401 + 200 注册表口径 + 不审计', async () => {
  const unauth = await call('/api/mcp/tools', { auth: false });
  expectJson(unauth, 401, 'get tools 未登录');
  const ok = await expectNoAudit(() => call('/api/mcp/tools'), 'get tools');
  expectJson(ok, 200, 'get tools');
  expectFields(ok.body, ['tools', 'categories', 'profiles', 'effectiveCount'], 'tools');
  assert.equal(ok.body.tools.length, 26);
  assert.equal(ok.body.categories.length, 7);
  assert.equal(ok.body.profiles.length, 4);
});

test('#37 PUT /api/mcp/tools：401 + 200 + 400 + 审计', async () => {
  const unauth = await call('/api/mcp/tools', { method: 'PUT', body: {}, auth: false });
  expectJson(unauth, 401, 'update tools 未登录');
  const ok = await call('/api/mcp/tools', {
    method: 'PUT',
    body: { tools: { list_resources: false } },
  });
  expectJson(ok, 200, 'update global tools');
  expectFields(
    ok.body,
    ['changed', 'affectedTokens', 'version', 'listChangedSent'],
    'tools update',
  );
  const unknown = await call('/api/mcp/tools', {
    method: 'PUT',
    body: { categories: { nope: true } },
  });
  expectError(unknown, 400, 'unknown_category', '全局未知分类');
  const invalid = await call('/api/mcp/tools', { method: 'PUT', body: {} });
  expectError(invalid, 400, 'invalid_params', '全局缺参数');
  assertAudit('mcp.tools_update', 'global tools audit');
});

test('#38 POST /api/mcp/tools/reset：401 + 200 + 审计', async () => {
  const unauth = await call('/api/mcp/tools/reset', { method: 'POST', auth: false });
  expectJson(unauth, 401, 'reset tools 未登录');
  const ok = await call('/api/mcp/tools/reset', { method: 'POST' });
  expectJson(ok, 200, 'reset tools');
  expectFields(ok.body, ['changed', 'version', 'listChangedSent', 'config'], 'reset tools');
  assertAudit('mcp.tools_update', 'reset tools audit');
});

test('#39 GET /api/mcp/profiles：401 + 200 + 不审计', async () => {
  const unauth = await call('/api/mcp/profiles', { auth: false });
  expectJson(unauth, 401, 'profiles 未登录');
  const ok = await expectNoAudit(() => call('/api/mcp/profiles'), 'profiles');
  expectJson(ok, 200, 'profiles');
  assert.deepEqual(
    ok.body.profiles.map((item) => item.key),
    ['readonly', 'builder', 'full', 'admin'],
  );
});

test('#40 GET /api/mcp/tokens：401 + 200 仅前缀 + 不审计', async () => {
  const unauth = await call('/api/mcp/tokens', { auth: false });
  expectJson(unauth, 401, 'tokens 未登录');
  const ok = await expectNoAudit(() => call('/api/mcp/tokens'), 'tokens');
  expectJson(ok, 200, 'tokens');
  assert.equal(ok.body.endpointType, 'resource');
  assert.equal(ok.body.endpointId, 0);
  for (const item of ok.body.items) {
    assert.equal(item.tokenPrefix.length, 12);
    assert.match(item.tokenPrefix, /^sk-[A-Za-z0-9]{9}$/);
  }
});

test('#41 POST /api/mcp/tokens：401 + 201 明文一次 + 400 + 审计', async () => {
  const unauth = await call('/api/mcp/tokens', { method: 'POST', body: {}, auth: false });
  expectJson(unauth, 401, 'create token 未登录');
  const ok = await createToken('/api/mcp/tokens', `p4-route41-${suffix}`);
  assert.match(ok.plaintext, TOKEN_ANCHORED);
  assert.equal(ok.item.tokenPrefix, ok.plaintext.slice(0, 12));
  const invalidName = await call('/api/mcp/tokens', { method: 'POST', body: { name: '' } });
  expectError(invalidName, 400, 'invalid_name', '全局 token 空名');
  const invalidProfile = await call('/api/mcp/tokens', {
    method: 'POST',
    body: { name: 'x', profile: 'root' },
  });
  expectError(invalidProfile, 400, 'invalid_profile', '全局 token profile');
  assertAudit('mcp.token_create', 'create token audit');
});

test('#42 GET /api/mcp/tokens/preview：401 + 200 + 400 + 不审计', async () => {
  const unauth = await call('/api/mcp/tokens/preview', { auth: false });
  expectJson(unauth, 401, 'preview 未登录');
  const ok = await expectNoAudit(() => call('/api/mcp/tokens/preview?profile=full'), 'preview');
  expectJson(ok, 200, 'preview');
  expectFields(ok.body, ['profile', 'scope', 'count', 'toolCount', 'tools', 'notice'], 'preview');
  assert.equal(ok.body.profile, 'full');
  const bad = await call('/api/mcp/tokens/preview?profile=root');
  expectJson(bad, 400, '未知 Profile');
});

test('#43 GET /api/mcp/tokens/:id/tools：401 + 200 + 404 + 不审计', async () => {
  const pathName = `/api/mcp/tokens/${ids.tokenBuiltin}/tools`;
  const unauth = await call(pathName, { auth: false });
  expectJson(unauth, 401, 'token tools 未登录');
  const ok = await expectNoAudit(() => call(pathName), 'token tools');
  expectJson(ok, 200, 'token tools');
  expectFields(ok.body, ['profile', 'count', 'tools', 'token'], 'token tools');
  assert.equal(ok.body.token.id, ids.tokenBuiltin);
  assert.equal(ok.body.token.tokenPrefix.length, 12);
  const missing = await call('/api/mcp/tokens/999999/tools');
  expectErrorMessage(missing, 404, 'Token 不存在', 'token tools 不存在');
});

test('#44 POST /api/mcp/tokens/:id/rotate：401 + 200 明文一次 + 400/404 + 审计', async () => {
  const token = await createToken('/api/mcp/tokens', `p4-route44-${suffix}`);
  const pathName = `/api/mcp/tokens/${token.item.id}/rotate`;
  const unauth = await call(pathName, { method: 'POST', auth: false });
  expectJson(unauth, 401, 'rotate 未登录');
  const ok = await call(pathName, { method: 'POST' });
  expectJson(ok, 200, 'rotate');
  assert.match(ok.body.plaintext, TOKEN_ANCHORED);
  assert.equal(ok.body.previousPrefix.length, 12);
  const revoke = await call(`/api/mcp/tokens/${token.item.id}/revoke`, { method: 'POST' });
  expectJson(revoke, 200, 'revoke for rotate');
  const revoked = await call(pathName, { method: 'POST' });
  expectError(revoked, 400, 'token_revoked', '已撤销轮换');
  const missing = await call('/api/mcp/tokens/999999/rotate', { method: 'POST' });
  expectError(missing, 404, 'token_not_found', '轮换不存在');
  assertAudit('mcp.token_rotate', 'rotate audit');
});

test('#45 POST /api/mcp/tokens/:id/revoke：401 + 200 + 404 + 审计', async () => {
  const token = await createToken('/api/mcp/tokens', `p4-route45-${suffix}`);
  const pathName = `/api/mcp/tokens/${token.item.id}/revoke`;
  const unauth = await call(pathName, { method: 'POST', auth: false });
  expectJson(unauth, 401, 'revoke 未登录');
  const ok = await call(pathName, { method: 'POST' });
  expectJson(ok, 200, 'revoke');
  assert.equal(ok.body.item.status, 'revoked');
  assert.equal(ok.body.item.tokenPrefix.length, 12);
  const again = await call(pathName, { method: 'POST' });
  expectJson(again, 200, 'revoke 幂等');
  const missing = await call('/api/mcp/tokens/999999/revoke', { method: 'POST' });
  expectError(missing, 404, 'token_not_found', '撤销不存在');
  assertAudit('mcp.token_revoke', 'revoke audit');
});

test('#46 DELETE /api/mcp/tokens/:id：401 + 200 + 404 + 审计', async () => {
  const token = await createToken('/api/mcp/tokens', `p4-route46-${suffix}`);
  const pathName = `/api/mcp/tokens/${token.item.id}`;
  const unauth = await call(pathName, { method: 'DELETE', auth: false });
  expectJson(unauth, 401, 'delete token 未登录');
  const ok = await call(pathName, { method: 'DELETE' });
  expectJson(ok, 200, 'delete token');
  assert.equal(ok.body.item.status, 'revoked');
  const again = await call(pathName, { method: 'DELETE' });
  expectJson(again, 200, 'delete token 幂等');
  const missing = await call('/api/mcp/tokens/999999', { method: 'DELETE' });
  expectError(missing, 404, 'token_not_found', '删除不存在 Token');
  assertAudit('mcp.token_revoke', 'delete token audit');
});

test('#47 GET /api/mcp/preview：401 + 200 + 400 + 不审计', async () => {
  const unauth = await call('/api/mcp/preview', { auth: false });
  expectJson(unauth, 401, 'preview alias 未登录');
  const ok = await expectNoAudit(() => call('/api/mcp/preview?profile=readonly'), 'preview alias');
  expectJson(ok, 200, 'preview alias');
  assert.equal(ok.body.profile, 'readonly');
  const bad = await call('/api/mcp/preview?profile=nope');
  expectJson(bad, 400, 'preview alias 未知 Profile');
});

test('/deck/api/mcp/* 与 /api/mcp/* 命中同一 handler（#10/#12/#18/#42 抽样）', async () => {
  for (const pathname of [
    '/api/mcp/servers',
    '/api/mcp/export',
    '/api/mcp/servers/0',
    '/api/mcp/tokens/preview',
  ]) {
    const direct = await call(pathname);
    const deck = await call(`/deck${pathname}`);
    expectJson(direct, 200, `${pathname} 直连`);
    expectJson(deck, 200, `${pathname} deck 别名`);
    assert.deepEqual(deck.body, direct.body, `${pathname} deck 响应`);
  }
});

test('全局掩码：所有响应与审计详情不含 Token 明文/hash/env/header 值', async () => {
  for (const entry of responses) assertClean(entry);
  for (const row of instance.query.all('SELECT action, detail FROM audit_logs')) {
    const detail = String(row.detail || '');
    assert.doesNotMatch(detail, TOKEN_RE, `审计 ${row.action} 泄露 Token`);
    assert.equal(detail.includes(CONFIG_SECRET), false, `审计 ${row.action} 泄露 env`);
    assert.equal(detail.includes(HEADER_SECRET), false, `审计 ${row.action} 泄露 header`);
  }
});

test('请求失败消息不包含真实 slug/token', () => {
  const message = requestFailureMessage('GET', new Error('boom'));
  assert.equal(message.includes('p4-'), false);
  assert.equal(message.includes('sk-'), false);
});
