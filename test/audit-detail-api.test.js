import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-audit-api-test-'));

let child = null;
let engine = null;
let base = '';
let engineBase = '';
let cookie = '';
let serverLog = '';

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

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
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
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, data, text };
}

async function auditRows(query = '') {
  const result = await api(
    `/api/logs/audit?range=30d&pageSize=100${query ? `&q=${encodeURIComponent(query)}` : ''}`,
  );
  assert.equal(result.response.status, 200, result.text);
  return result.data.items;
}

function latest(rows, action, targetName = '') {
  return rows.find(
    (row) => row.action === action && (!targetName || row.targetName === targetName),
  );
}

function assertNoSecrets(detail, markers) {
  const text = JSON.stringify(detail);
  for (const marker of markers) {
    assert.ok(!text.includes(marker), `审计明细泄漏敏感值：${marker}`);
  }
}

async function startAuditFakeEngine() {
  const enginePort = await freePort();
  engineBase = `http://127.0.0.1:${enginePort}`;
  const subscriptions = [];
  engine = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      if (req.method === 'GET' && pathname === '/api/subs') {
        json(res, 200, { status: 'success', data: subscriptions });
        return;
      }
      if (req.method === 'POST' && pathname === '/api/subs') {
        const body = await readBody(req);
        subscriptions.push(body);
        json(res, 200, { status: 'success', data: body });
        return;
      }
      if (req.method === 'PATCH' && pathname.startsWith('/api/sub/')) {
        const name = pathname.slice('/api/sub/'.length);
        const body = await readBody(req);
        const item = subscriptions.find((entry) => entry.name === name);
        if (!item) {
          json(res, 404, { status: 'failed', error: { message: 'not found' } });
          return;
        }
        Object.assign(item, body);
        if (body.name) item.name = body.name;
        json(res, 200, { status: 'success', data: item });
        return;
      }
      if (req.method === 'DELETE' && pathname.startsWith('/api/sub/')) {
        const name = pathname.slice('/api/sub/'.length);
        const index = subscriptions.findIndex((entry) => entry.name === name);
        if (index >= 0) subscriptions.splice(index, 1);
        json(res, 200, { status: 'success', data: {} });
        return;
      }
      json(res, 404, {
        status: 'failed',
        error: { message: `unhandled ${req.method} ${pathname}` },
      });
    } catch (err) {
      json(res, 500, { status: 'failed', error: { message: err.message } });
    }
  });
  await new Promise((resolve) => engine.listen(enginePort, '127.0.0.1', resolve));
}

async function startAuditServerProcess() {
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
      SUBSTORE_API_URL: engineBase,
      ADMIN_PASSWORD: '',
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
    body: { username: 'audittest', password: 'audit-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
}

test.before(async () => {
  await startAuditFakeEngine();
  await startAuditServerProcess();
});

test.after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  if (engine) await new Promise((resolve) => engine.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('初始化日志写入创建快照', async () => {
  const rows = await auditRows();
  const row = latest(rows, 'auth.setup');
  assert.ok(row);
  assert.equal(row.detail.v, 1);
  assert.equal(row.detail.snapshot, true);
  assert.equal(row.detail.changes.find((entry) => entry.field === 'username').to, 'audittest');
});

async function createAuditRuleResource() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '审计规则',
      slug: 'audit-rule',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      interval: 86400,
      content: 'DOMAIN-SUFFIX,audit.example,PROXY\n# BODY_SECRET_MARKER_ONE\n',
      accessToken: 'RESOURCE_TOKEN_SECRET_MARKER_ONE',
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.resource.id;

  let rows = await auditRows();
  const createDetail = latest(rows, 'resource.create', '审计规则').detail;
  assert.equal(createDetail.v, 1);
  assert.equal(createDetail.snapshot, true);
  assert.equal(createDetail.content.versionNo, 1);
  // 资源不再有访问密钥：提交的 accessToken 被忽略，审计也不记录该字段。
  assert.equal(
    createDetail.changes.find((entry) => entry.field === 'accessToken'),
    undefined,
  );
  assertNoSecrets(createDetail, ['BODY_SECRET_MARKER_ONE', 'RESOURCE_TOKEN_SECRET_MARKER_ONE']);
  return { created, resourceId };
}

async function updateAuditRuleResource(created, resourceId) {
  const updated = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: {
      name: '审计规则 2',
      slug: 'audit-rule',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'domain',
      format: 'text',
      interval: 3600,
      content: 'DOMAIN-SUFFIX,audit.example,PROXY\n# BODY_SECRET_MARKER_TWO\n',
      accessToken: 'RESOURCE_TOKEN_SECRET_MARKER_TWO',
      enabled: false,
      revision: created.data.resource.revision,
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  let rows = await auditRows();
  const updateDetail = latest(rows, 'resource.update', '审计规则 2').detail;
  const byField = (field) => updateDetail.changes.find((entry) => entry.field === field);
  assert.equal(byField('name').from, '审计规则');
  assert.equal(byField('name').to, '审计规则 2');
  assert.equal(byField('behavior').from, 'classical');
  assert.equal(byField('behavior').to, 'domain');
  assert.equal(byField('enabled').from, true);
  assert.equal(byField('enabled').to, false);
  assert.equal(byField('interval').from, 86400);
  assert.equal(byField('interval').to, 3600);
  assert.equal(byField('accessToken'), undefined, '资源访问密钥已下线，不产生审计字段');
  assert.equal(updateDetail.content.versionNo, 2);
  assert.equal(updateDetail.content.previousVersionNo, 1);
  assertNoSecrets(updateDetail, ['BODY_SECRET_MARKER_TWO', 'RESOURCE_TOKEN_SECRET_MARKER_TWO']);
  return updated;
}

async function duplicateAndRestoreAuditRule(resourceId, updated) {
  const duplicate = await api(`/api/resources/${resourceId}/duplicate`, { method: 'POST' });
  assert.equal(duplicate.response.status, 201, duplicate.text);
  let rows = await auditRows();
  const duplicateDetail = latest(rows, 'resource.duplicate').detail;
  assert.equal(duplicateDetail.snapshot, true);
  assert.equal(duplicateDetail.copiedFrom, resourceId);
  assert.equal(
    duplicateDetail.changes.find((entry) => entry.field === 'copiedFrom').to,
    `#${resourceId} 审计规则 2`,
  );
  assertNoSecrets(duplicateDetail, ['BODY_SECRET_MARKER_TWO', 'RESOURCE_TOKEN_SECRET_MARKER_TWO']);

  const versions = await api(`/api/resources/${resourceId}/versions?page=1&pageSize=20`);
  assert.equal(versions.response.status, 200, versions.text);
  const first = versions.data.items.find((item) => item.versionNo === 1);
  assert.ok(first);
  const restore = await api(`/api/resources/${resourceId}/versions/1/restore`, {
    method: 'POST',
    body: { revision: updated.data.resource.revision },
  });
  assert.equal(restore.response.status, 200, restore.text);
  rows = await auditRows();
  const restoreDetail = latest(rows, 'resource.restore', '审计规则 2').detail;
  assert.equal(restoreDetail.targetVersionNo, 1);
  assert.equal(restoreDetail.newVersionNo, restore.data.version.versionNo);
  assert.equal(restoreDetail.content.versionNo, restore.data.version.versionNo);
  assertNoSecrets(restoreDetail, ['BODY_SECRET_MARKER_ONE', 'BODY_SECRET_MARKER_TWO']);
}

async function deleteAuditRuleResource(resourceId) {
  const deleted = await api(`/api/resources/${resourceId}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  const rows = await auditRows();
  const deleteDetail = latest(rows, 'resource.delete', '审计规则 2').detail;
  assert.equal(deleteDetail.snapshot, true);
  assert.equal(deleteDetail.changes.find((entry) => entry.field === 'name').from, '审计规则 2');
  assert.ok(deleteDetail.content.versionNo >= 1);
  assertNoSecrets(deleteDetail, ['BODY_SECRET_MARKER_ONE', 'BODY_SECRET_MARKER_TWO']);
}

test('资源创建/更新/复制/恢复/删除通过真实 API 写入字段级明细', async () => {
  const { created, resourceId } = await createAuditRuleResource();
  const updated = await updateAuditRuleResource(created, resourceId);
  await duplicateAndRestoreAuditRule(resourceId, updated);
  await deleteAuditRuleResource(resourceId);
});

async function createAuditAiModel() {
  const model = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '审计模型',
      slug: 'audit-model',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com/v1?token=AI_URL_SECRET_MARKER',
        model: 'audit-model-1',
        auth: 'x-api-key',
        allowPrivate: false,
        apiKey: 'sk-AI_MODEL_SECRET_MARKER_ONE',
      },
    },
  });
  assert.equal(model.response.status, 201, model.text);
  const rows = await auditRows();
  const modelCreate = latest(rows, 'resource.create', '审计模型').detail;
  assert.equal(modelCreate.changes.find((entry) => entry.field === 'ai.apiKey').change, 'set');
  assert.equal(
    modelCreate.changes.find((entry) => entry.field === 'ai.baseUrl').to,
    'https://api.example.com/v1',
  );
  assertNoSecrets(modelCreate, ['sk-AI_MODEL_SECRET_MARKER_ONE', 'AI_URL_SECRET_MARKER']);
  return model;
}

async function updateAuditAiModelSameKey(model) {
  const sameKey = await api(`/api/resources/${model.data.resource.id}`, {
    method: 'PUT',
    body: {
      name: '审计模型',
      slug: 'audit-model',
      kind: 'ai_model',
      enabled: true,
      revision: model.data.resource.revision,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com/v2',
        model: 'audit-model-2',
        auth: 'x-api-key',
        allowPrivate: false,
        apiKey: 'sk-AI_MODEL_SECRET_MARKER_ONE',
      },
    },
  });
  assert.equal(sameKey.response.status, 200, sameKey.text);
  const rows = await auditRows();
  const sameKeyUpdate = latest(rows, 'resource.update', '审计模型').detail;
  assert.equal(
    sameKeyUpdate.changes.find((entry) => entry.field === 'ai.apiKey'),
    undefined,
  );
  assert.equal(
    sameKeyUpdate.changes.find((entry) => entry.field === 'ai.model').to,
    'audit-model-2',
  );
  assert.equal(
    sameKeyUpdate.changes.find((entry) => entry.field === 'ai.baseUrl').to,
    'https://api.example.com/v2',
  );
  assert.equal(sameKeyUpdate.aiKeyChanged, true);
  assertNoSecrets(sameKeyUpdate, ['sk-AI_MODEL_SECRET_MARKER_ONE']);
  return sameKey;
}

async function updateAuditAiModelNewKey(model, sameKey) {
  const newKey = await api(`/api/resources/${model.data.resource.id}`, {
    method: 'PUT',
    body: {
      name: '审计模型',
      slug: 'audit-model',
      kind: 'ai_model',
      enabled: true,
      revision: sameKey.data.resource.revision,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com/v2',
        model: 'audit-model-2',
        auth: 'x-api-key',
        allowPrivate: false,
        apiKey: 'sk-AI_MODEL_SECRET_MARKER_TWO',
      },
    },
  });
  assert.equal(newKey.response.status, 200, newKey.text);
  const rows = await auditRows();
  const newKeyUpdate = latest(rows, 'resource.update', '审计模型').detail;
  assert.equal(newKeyUpdate.changes.find((entry) => entry.field === 'ai.apiKey').change, 'updated');
  assertNoSecrets(newKeyUpdate, ['sk-AI_MODEL_SECRET_MARKER_TWO']);
}

async function updateAuditSettings() {
  const settings = await api('/api/settings', {
    method: 'PUT',
    body: {
      aiBaseUrl: 'https://api.example.com/v1',
      aiModel: 'settings-audit-model',
      aiApiKey: 'sk-SETTINGS_SECRET_MARKER_ONE',
      // 1.32.0 起 publicBaseUrl 严格校验：带查询参数会整条拒绝，这里提交合法地址。
      publicBaseUrl: 'https://audit.example.com/base',
      logRetentionDays: '30',
    },
  });
  assert.equal(settings.response.status, 200, settings.text);
  const rows = await auditRows();
  const settingsDetail = latest(rows, 'settings.update').detail;
  const settingsField = (field) => settingsDetail.changes.find((entry) => entry.field === field);
  assert.equal(settingsField('aiModel').to, 'settings-audit-model');
  assert.equal(settingsField('publicBaseUrl').to, 'https://audit.example.com/base');
  assert.equal(settingsField('logRetentionDays').to, '30');
  assert.equal(settingsField('aiApiKey').change, 'set');
  assert.equal(settingsDetail.aiKeyChanged, true);
  assert.deepEqual(
    settingsDetail.fields.sort(),
    ['aiApiKey', 'aiBaseUrl', 'aiModel', 'logRetentionDays', 'publicBaseUrl'].sort(),
  );
  assertNoSecrets(settingsDetail, ['sk-SETTINGS_SECRET_MARKER_ONE', 'PUBLIC_URL_SECRET_MARKER']);
}

async function updateAuditSettingsSameKey() {
  const sameSettingsKey = await api('/api/settings', {
    method: 'PUT',
    body: { aiApiKey: 'sk-SETTINGS_SECRET_MARKER_ONE', logRetentionDays: '31' },
  });
  assert.equal(sameSettingsKey.response.status, 200, sameSettingsKey.text);
  const rows = await auditRows();
  const sameSettingsDetail = latest(rows, 'settings.update').detail;
  assert.equal(
    sameSettingsDetail.changes.find((entry) => entry.field === 'aiApiKey'),
    undefined,
  );
  assert.equal(
    sameSettingsDetail.changes.find((entry) => entry.field === 'logRetentionDays').to,
    '31',
  );
  assert.equal(sameSettingsDetail.aiKeyChanged, true);
  assertNoSecrets(sameSettingsDetail, ['sk-SETTINGS_SECRET_MARKER_ONE']);
}

async function clearAuditSettingsKey() {
  const clearSettingsKey = await api('/api/settings', {
    method: 'PUT',
    body: { aiApiKey: '' },
  });
  assert.equal(clearSettingsKey.response.status, 200, clearSettingsKey.text);
  const rows = await auditRows();
  const clearDetail = latest(rows, 'settings.update').detail;
  assert.equal(clearDetail.changes.find((entry) => entry.field === 'aiApiKey').change, 'cleared');
  assertNoSecrets(clearDetail, ['sk-SETTINGS_SECRET_MARKER_ONE']);
}

async function assertAuditSearchFilters() {
  const byField = await auditRows('ai.model');
  assert.ok(byField.length >= 1);
  const byValue = await auditRows('settings-audit-model');
  assert.ok(byValue.length >= 1);
}

async function assertInvalidPublicBaseUrlRejected() {
  // 1.32.0：publicBaseUrl 严格校验，带查询参数的地址整体拒绝，不写审计、不落库。
  const countSettingsUpdates = (items) =>
    items.filter((row) => row.action === 'settings.update').length;
  const beforeInvalid = countSettingsUpdates(await auditRows());
  const invalid = await api('/api/settings', {
    method: 'PUT',
    body: { publicBaseUrl: 'https://audit.example.com/base?token=PUBLIC_URL_SECRET_MARKER' },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.equal(invalid.data.error.code, 'invalid_public_base_url');
  assert.equal(invalid.data.error.field, 'publicBaseUrl');
  assert.equal(
    countSettingsUpdates(await auditRows()),
    beforeInvalid,
    '非法 publicBaseUrl 不应写入审计',
  );
  const afterInvalid = await api('/api/settings');
  assert.equal(afterInvalid.response.status, 200, afterInvalid.text);
  assert.equal(
    afterInvalid.data.settings.publicBaseUrl,
    'https://audit.example.com/base',
    '非法 publicBaseUrl 不应落库',
  );
  assert.equal((await auditRows('PUBLIC_URL_SECRET_MARKER')).length, 0);
}

test('AI 模型与系统设置的密钥只记录状态，URL 只记录掩码', async () => {
  const model = await createAuditAiModel();
  const sameKey = await updateAuditAiModelSameKey(model);
  await updateAuditAiModelNewKey(model, sameKey);
  await updateAuditSettings();
  await updateAuditSettingsSameKey();
  await clearAuditSettingsKey();
  await assertAuditSearchFilters();
  await assertInvalidPublicBaseUrlRejected();
});

async function updateCheckSettings() {
  const initial = await api('/api/settings');
  assert.equal(initial.response.status, 200, initial.text);
  const before = initial.data.settings;

  // 取一组与当前值不同的合法值，避免依赖测试执行顺序。
  const next = {
    checkAutoEnabled: !before.autoEnabled,
    checkIntervalHours: before.intervalHours === 12 ? 24 : 12,
    checkFlowThreshold: before.flowThreshold === 90 ? 70 : 90,
    checkExpireDays: before.expireDays === 5 ? 9 : 5,
  };
  const updated = await api('/api/settings', { method: 'PUT', body: next });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.data.settings.autoEnabled, next.checkAutoEnabled);
  assert.equal(updated.data.settings.intervalHours, next.checkIntervalHours);
  assert.equal(updated.data.settings.flowThreshold, next.checkFlowThreshold);
  assert.equal(updated.data.settings.expireDays, next.checkExpireDays);

  const rows = await auditRows();
  const detail = latest(rows, 'settings.update').detail;
  const change = (field) => detail.changes.find((entry) => entry.field === field);
  const auto = change('checkAutoEnabled');
  assert.equal(auto.type, 'bool');
  assert.equal(auto.label, '订阅自动体检');
  assert.equal(auto.from, before.autoEnabled);
  assert.equal(auto.to, next.checkAutoEnabled);
  const interval = change('checkIntervalHours');
  assert.equal(interval.type, 'number');
  assert.equal(interval.from, before.intervalHours);
  assert.equal(interval.to, next.checkIntervalHours);
  const flow = change('checkFlowThreshold');
  assert.equal(flow.type, 'number');
  assert.equal(flow.from, before.flowThreshold);
  assert.equal(flow.to, next.checkFlowThreshold);
  const expire = change('checkExpireDays');
  assert.equal(expire.type, 'number');
  assert.equal(expire.from, before.expireDays);
  assert.equal(expire.to, next.checkExpireDays);
  for (const label of ['订阅自动体检', '订阅体检间隔', '订阅流量阈值', '订阅到期提醒天数']) {
    assert.ok(detail.summary.includes(label), `摘要缺少标签：${label}`);
  }
  return next;
}

async function assertCheckSettingsSearchAndPartial(next) {
  // 按字段键与中文标签搜索均可命中。
  assert.ok((await auditRows('checkAutoEnabled')).some((row) => row.action === 'settings.update'));
  assert.ok((await auditRows('订阅体检间隔')).some((row) => row.action === 'settings.update'));

  // 部分修改：只改到期提醒天数时，其余三项不写条目。
  const partialExpire = next.checkExpireDays === 9 ? 10 : 9;
  const partial = await api('/api/settings', {
    method: 'PUT',
    body: { checkExpireDays: partialExpire },
  });
  assert.equal(partial.response.status, 200, partial.text);
  let rows = await auditRows();
  const partialDetail = latest(rows, 'settings.update').detail;
  assert.deepEqual(
    partialDetail.changes.map((entry) => entry.field),
    ['checkExpireDays'],
  );
  assert.equal(partialDetail.changes[0].from, next.checkExpireDays);
  assert.equal(partialDetail.changes[0].to, partialExpire);

  // 未变化：重复提交当前值，四项都不写条目。
  const unchanged = await api('/api/settings', {
    method: 'PUT',
    body: {
      checkAutoEnabled: next.checkAutoEnabled,
      checkIntervalHours: next.checkIntervalHours,
      checkFlowThreshold: next.checkFlowThreshold,
      checkExpireDays: partialExpire,
    },
  });
  assert.equal(unchanged.response.status, 200, unchanged.text);
  rows = await auditRows();
  const unchangedDetail = latest(rows, 'settings.update').detail;
  assert.deepEqual(unchangedDetail.changes, []);
  assert.equal(unchangedDetail.summary, '无字段变化');
}

test('系统设置记录订阅体检四项旧值→新值，未变化不写条目', async () => {
  const next = await updateCheckSettings();
  await assertCheckSettingsSearchAndPartial(next);
});

async function createAggregateRuleResources() {
  const resourceA = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '聚合规则 A',
      slug: 'agg-rule-a',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,a.example,PROXY\n',
      enabled: true,
    },
  });
  const resourceB = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '聚合规则 B',
      slug: 'agg-rule-b',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,b.example,PROXY\n',
      enabled: true,
    },
  });
  assert.equal(resourceA.response.status, 201, resourceA.text);
  assert.equal(resourceB.response.status, 201, resourceB.text);
  return { resourceA, resourceB };
}

async function createAuditAggregate(resourceA) {
  const created = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '审计规则聚合',
      slug: 'audit-rules-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceA.data.resource.id],
      accessToken: 'AGG_ACCESS_SECRET_MARKER',
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const rows = await auditRows();
  const createDetail = latest(rows, 'aggregate.create', '审计规则聚合').detail;
  assert.equal(createDetail.snapshot, true);
  assert.equal(createDetail.subscriptions, 0);
  assert.equal(createDetail.changes.find((entry) => entry.field === 'accessToken').change, 'set');
  assert.deepEqual(createDetail.changes.find((entry) => entry.field === 'ruleIds').added, [
    '聚合规则 A',
  ]);
  assertNoSecrets(createDetail, ['AGG_ACCESS_SECRET_MARKER']);
  return created;
}

async function updateAuditAggregate(created, resourceA, resourceB) {
  const updated = await api(`/api/aggregates/${created.data.aggregate.id}`, {
    method: 'PUT',
    body: {
      name: '审计规则聚合',
      slug: 'audit-rules-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceA.data.resource.id, resourceB.data.resource.id],
      revision: created.data.aggregate.revision,
      enabled: true,
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  const rows = await auditRows();
  const updateDetail = latest(rows, 'aggregate.update', '审计规则聚合').detail;
  assert.deepEqual(updateDetail.changes.find((entry) => entry.field === 'ruleIds').added, [
    '聚合规则 B',
  ]);
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'accessToken'),
    undefined,
  );
  assert.equal(updateDetail.enabled, true);
  assertNoSecrets(updateDetail, ['AGG_ACCESS_SECRET_MARKER']);
  return updated;
}

async function toggleAndDeleteAuditAggregate(created, updated) {
  const disabled = await api(`/api/aggregates/${created.data.aggregate.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: false, revision: updated.data.aggregate.revision },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'aggregate.disable', '审计规则聚合').detail;
  assert.equal(toggleDetail.changes.find((entry) => entry.field === 'enabled').from, true);
  assert.equal(toggleDetail.changes.find((entry) => entry.field === 'enabled').to, false);
  assert.equal(toggleDetail.kind, 'rules');

  const deleted = await api(`/api/aggregates/${created.data.aggregate.id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'aggregate.delete', '审计规则聚合').detail;
  assert.equal(deleteDetail.snapshot, true);
  assert.equal(deleteDetail.changes.find((entry) => entry.field === 'ruleIds').from, 2);
  assertNoSecrets(deleteDetail, ['AGG_ACCESS_SECRET_MARKER']);
}

test('聚合创建/更新/启停/删除记录成员与安全配置', async () => {
  const { resourceA, resourceB } = await createAggregateRuleResources();
  const created = await createAuditAggregate(resourceA);
  const updated = await updateAuditAggregate(created, resourceA, resourceB);
  await toggleAndDeleteAuditAggregate(created, updated);
});

async function createAuditNotificationChannel() {
  const created = await api('/api/notification-channels', {
    method: 'POST',
    body: {
      name: '审计 Webhook',
      type: 'webhook',
      enabled: true,
      allowPrivate: true,
      events: ['source_sync_failed', 'subscription_threshold'],
      url: `http://127.0.0.1:${new URL(base).port}/hook/NOTIF_TARGET_SECRET_MARKER?token=NOTIF_QUERY_SECRET`,
      headerName: 'X-Token',
      headerValue: 'NOTIF_HEADER_SECRET_MARKER_ONE',
      signingSecret: 'NOTIF_SIGNING_SECRET_MARKER_ONE',
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const rows = await auditRows();
  const createDetail = latest(rows, 'notification.create', '审计 Webhook').detail;
  assert.equal(createDetail.snapshot, true);
  assert.equal(
    createDetail.changes.find((entry) => entry.field === 'target').to,
    `http://127.0.0.1:${new URL(base).port}/****`,
  );
  assert.equal(createDetail.changes.find((entry) => entry.field === 'headerValue').change, 'set');
  assert.equal(createDetail.changes.find((entry) => entry.field === 'signingSecret').change, 'set');
  assert.deepEqual(createDetail.events, ['source_sync_failed', 'subscription_threshold']);
  assertNoSecrets(createDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_ONE',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
  return created;
}

async function updateAuditNotificationChannel(created) {
  const updated = await api(`/api/notification-channels/${created.data.channel.id}`, {
    method: 'PUT',
    body: {
      name: '审计 Webhook 2',
      type: 'webhook',
      enabled: true,
      allowPrivate: false,
      events: ['source_sync_failed'],
      url: `http://127.0.0.1:${new URL(base).port}/hook/NOTIF_TARGET_SECRET_MARKER?token=NOTIF_QUERY_SECRET`,
      headerName: 'X-Token',
      headerValue: 'NOTIF_HEADER_SECRET_MARKER_TWO',
      signingSecret: 'NOTIF_SIGNING_SECRET_MARKER_ONE',
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  const rows = await auditRows();
  const updateDetail = latest(rows, 'notification.update', '审计 Webhook 2').detail;
  assert.equal(updateDetail.changes.find((entry) => entry.field === 'name').to, '审计 Webhook 2');
  assert.equal(updateDetail.changes.find((entry) => entry.field === 'allowPrivate').to, false);
  assert.deepEqual(updateDetail.changes.find((entry) => entry.field === 'events').to, [
    'source_sync_failed',
  ]);
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'headerValue').change,
    'updated',
  );
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'target'),
    undefined,
  );
  assertNoSecrets(updateDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_TWO',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
}

async function toggleAndDeleteAuditNotificationChannel(created) {
  const disabled = await api(`/api/notification-channels/${created.data.channel.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'notification.disable', '审计 Webhook 2').detail;
  assert.equal(toggleDetail.changes.find((entry) => entry.field === 'enabled').to, false);

  const deleted = await api(`/api/notification-channels/${created.data.channel.id}`, {
    method: 'DELETE',
  });
  assert.equal(deleted.response.status, 200, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'notification.delete', '审计 Webhook 2').detail;
  assert.equal(deleteDetail.snapshot, true);
  assertNoSecrets(deleteDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_TWO',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
}

test('通知渠道只落目标掩码与密钥状态', async () => {
  const created = await createAuditNotificationChannel();
  await updateAuditNotificationChannel(created);
  await toggleAndDeleteAuditNotificationChannel(created);
});

async function createAuditSubscription() {
  const created = await api('/api/substore/subscriptions', {
    method: 'POST',
    body: {
      name: '审计订阅',
      displayName: '审计订阅显示名',
      source: 'remote',
      url: 'https://sub.example.com/path?token=SUB_URL_SECRET_MARKER_ONE',
      ua: 'SUB_UA_SECRET_MARKER_ONE',
      subUserinfo: 'SUB_INFO_SECRET_MARKER_ONE',
      tag: ['审计'],
      accessToken: 'SUB_ACCESS_SECRET_MARKER',
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const rows = await auditRows();
  const createDetail = latest(rows, 'subscription.create', '审计订阅').detail;
  assert.equal(createDetail.snapshot, true);
  assert.equal(
    createDetail.changes.find((entry) => entry.field === 'sourceHost').to,
    'sub.example.com',
  );
  assert.equal(createDetail.changes.find((entry) => entry.field === 'accessToken').change, 'set');
  assertNoSecrets(createDetail, [
    'SUB_URL_SECRET_MARKER_ONE',
    'SUB_UA_SECRET_MARKER_ONE',
    'SUB_INFO_SECRET_MARKER_ONE',
    'SUB_ACCESS_SECRET_MARKER',
  ]);
}

async function updateAuditSubscription() {
  const updated = await api('/api/substore/subscriptions/审计订阅', {
    method: 'PUT',
    body: {
      displayName: '审计订阅显示名 2',
      source: 'remote',
      url: 'https://other.example.com/path?token=SUB_URL_SECRET_MARKER_TWO',
      ua: 'SUB_UA_SECRET_MARKER_TWO',
      subUserinfo: 'SUB_INFO_SECRET_MARKER_TWO',
      noFlow: true,
      tag: ['审计', '新增'],
      clearAccessToken: true,
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  const rows = await auditRows();
  const updateDetail = latest(rows, 'subscription.update', '审计订阅').detail;
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'displayName').to,
    '审计订阅显示名 2',
  );
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'sourceHost').from,
    'sub.example.com',
  );
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'sourceHost').to,
    'other.example.com',
  );
  assert.equal(updateDetail.changes.find((entry) => entry.field === 'ua').change, 'updated');
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'subUserinfo').change,
    'updated',
  );
  assert.equal(updateDetail.changes.find((entry) => entry.field === 'noFlow').to, true);
  assert.deepEqual(updateDetail.changes.find((entry) => entry.field === 'tag').to, [
    '审计',
    '新增',
  ]);
  assert.equal(
    updateDetail.changes.find((entry) => entry.field === 'accessToken').change,
    'cleared',
  );
  assert.equal(updateDetail.accessTokenChanged, true);
  assertNoSecrets(updateDetail, [
    'SUB_URL_SECRET_MARKER_ONE',
    'SUB_URL_SECRET_MARKER_TWO',
    'SUB_UA_SECRET_MARKER_ONE',
    'SUB_UA_SECRET_MARKER_TWO',
    'SUB_INFO_SECRET_MARKER_ONE',
    'SUB_INFO_SECRET_MARKER_TWO',
    'SUB_ACCESS_SECRET_MARKER',
  ]);
}

async function toggleAndDeleteAuditSubscription() {
  const disabled = await api('/api/substore/subscriptions/审计订阅/enabled', {
    method: 'PATCH',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'subscription.disable', '审计订阅').detail;
  assert.equal(toggleDetail.changes.find((entry) => entry.field === 'enabled').from, true);
  assert.equal(toggleDetail.changes.find((entry) => entry.field === 'enabled').to, false);

  const deleted = await api('/api/substore/subscriptions/审计订阅', { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'subscription.delete', '审计订阅').detail;
  assert.equal(deleteDetail.snapshot, true);
  assert.equal(
    deleteDetail.changes.find((entry) => entry.field === 'sourceHost').from,
    'other.example.com',
  );
  assertNoSecrets(deleteDetail, [
    'SUB_URL_SECRET_MARKER_TWO',
    'SUB_UA_SECRET_MARKER_TWO',
    'SUB_INFO_SECRET_MARKER_TWO',
  ]);
}

test('代理订阅只记录 host、密钥状态与内容字节', async () => {
  await createAuditSubscription();
  await updateAuditSubscription();
  await toggleAndDeleteAuditSubscription();
});

async function changeAuditCredentials() {
  const changed = await api('/api/settings/password', {
    method: 'PUT',
    body: {
      currentPassword: 'audit-password-123',
      newPassword: 'NEW-PASSWORD-SECRET-MARKER',
      username: 'auditadmin',
    },
  });
  assert.equal(changed.response.status, 200, changed.text);

  const login = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: 'auditadmin', password: 'NEW-PASSWORD-SECRET-MARKER' },
  });
  assert.equal(login.response.status, 200, login.text);
  cookie = login.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');

  const rows = await auditRows();
  const detail = latest(rows, 'auth.credentials_update').detail;
  assert.equal(detail.changes.find((entry) => entry.field === 'username').from, 'audittest');
  assert.equal(detail.changes.find((entry) => entry.field === 'username').to, 'auditadmin');
  assert.equal(detail.changes.find((entry) => entry.field === 'password').change, 'updated');
  assert.equal(detail.usernameChanged, true);
  assert.equal(detail.passwordChanged, true);
  assertNoSecrets(detail, ['NEW-PASSWORD-SECRET-MARKER']);
}

async function changeAuditUsernameOnly() {
  const usernameOnly = await api('/api/settings/password', {
    method: 'PUT',
    body: { currentPassword: 'NEW-PASSWORD-SECRET-MARKER', username: 'auditadmin2' },
  });
  assert.equal(usernameOnly.response.status, 200, usernameOnly.text);
  const rows = await auditRows();
  const detail = latest(rows, 'auth.credentials_update').detail;
  assert.equal(detail.changes.find((entry) => entry.field === 'username').from, 'auditadmin');
  assert.equal(detail.changes.find((entry) => entry.field === 'username').to, 'auditadmin2');
  assert.equal(
    detail.changes.find((entry) => entry.field === 'password'),
    undefined,
  );
  assert.equal(detail.usernameChanged, true);
  assert.equal(detail.passwordChanged, false);
}

async function changeAuditPasswordOnly() {
  const passwordOnly = await api('/api/settings/password', {
    method: 'PUT',
    body: {
      currentPassword: 'NEW-PASSWORD-SECRET-MARKER',
      newPassword: 'FINAL-PASSWORD-SECRET-MARKER',
    },
  });
  assert.equal(passwordOnly.response.status, 200, passwordOnly.text);
  const finalLogin = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: 'auditadmin2', password: 'FINAL-PASSWORD-SECRET-MARKER' },
  });
  assert.equal(finalLogin.response.status, 200, finalLogin.text);
  cookie = finalLogin.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  const rows = await auditRows();
  const detail = latest(rows, 'auth.credentials_update').detail;
  assert.equal(
    detail.changes.find((entry) => entry.field === 'username'),
    undefined,
  );
  assert.equal(detail.changes.find((entry) => entry.field === 'password').change, 'updated');
  assert.equal(detail.usernameChanged, false);
  assert.equal(detail.passwordChanged, true);
  assertNoSecrets(detail, ['NEW-PASSWORD-SECRET-MARKER', 'FINAL-PASSWORD-SECRET-MARKER']);
}

test('更新账号凭据只记录用户名变化与密码已更新', async () => {
  await changeAuditCredentials();
  await changeAuditUsernameOnly();
  await changeAuditPasswordOnly();
});

async function insertLegacyAuditLogs() {
  const { Database } = await import('node:sqlite');
  const database = new Database(path.join(dataDir, 'subdeck.db'));
  const legacy = database.prepare(
    `INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  const add = (action, id, name, detail) =>
    legacy.run(now, action, 'resource', id, name, detail, 'auditadmin2', '', '');
  add('resource.legacy', 9001, '旧日志', '{"kind":"raw","bytes":12}');
  add('resource.empty', 9002, '空日志', '{}');
  add('resource.invalid', 9003, '非法日志', '{"kind":"raw"');
  add(
    'resource.longlegacy',
    9004,
    '超长旧日志',
    `{"kind":"raw","bytes":123,"padding":"${'x'.repeat(9000)}"`,
  );
  database.close();
}

async function assertLegacyAuditDegradation() {
  const row = latest(await auditRows('旧日志'), 'resource.legacy');
  assert.ok(row);
  assert.equal(row.detail.kind, 'raw');
  assert.equal(row.detail.bytes, 12);

  const emptyRow = latest(await auditRows('空日志'), 'resource.empty');
  assert.ok(emptyRow);
  assert.deepEqual(emptyRow.detail, {});
  const invalidRow = latest(await auditRows('非法日志'), 'resource.invalid');
  assert.ok(invalidRow);
  assert.deepEqual(invalidRow.detail, {});
  const longRow = latest(await auditRows('超长旧日志'), 'resource.longlegacy');
  assert.ok(longRow);
  assert.deepEqual(longRow.detail, {});
  for (const secret of [
    'BODY_SECRET_MARKER_ONE',
    'RESOURCE_TOKEN_SECRET_MARKER_ONE',
    'sk-AI_MODEL_SECRET_MARKER_ONE',
    'NOTIF_HEADER_SECRET_MARKER_ONE',
    'SUB_URL_SECRET_MARKER_ONE',
  ]) {
    assert.equal((await auditRows(secret)).length, 0, secret);
  }

  const oldName = await auditRows('审计规则');
  assert.ok(
    oldName.some((entry) => entry.action === 'resource.update'),
    '旧名称应可搜索',
  );
}

test('旧格式、空详情与非法 JSON 日志在接口层安全降级，普通搜索不返回密钥值', async () => {
  await insertLegacyAuditLogs();
  await assertLegacyAuditDegradation();
});
