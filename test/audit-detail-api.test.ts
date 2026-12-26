import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

type AuditChange = {
  field: string;
  from?: unknown;
  to?: unknown;
  change?: string;
  type?: string;
  label?: string;
  secret?: boolean;
};

type AuditDetail = {
  kind?: string;
  ruleType?: string;
  version?: number;
  keyAdded?: boolean;
  keyCleared?: number;
  sourceId?: number;
  contentBytes: number;
  bytes?: number;
  changes: AuditChange[];
  fields: string[];
  aiKeyChanged?: boolean;
  summary: string;
  source?: number | string;
  accessTokenChange?: string;
  displayNameChanged?: boolean;
  clearedAggregates?: number;
  hiddenLinks?: number;
  usernameChanged?: boolean;
  passwordChanged?: boolean;
  enabled?: boolean;
  type?: string;
  events?: number;
  hasSecret?: boolean;
  ruleCount?: number;
  hasAccessToken?: boolean;
};

type AuditRow = {
  action: string;
  targetName?: string;
  requestId?: string;
  detail: AuditDetail;
};

type ApiOptions = {
  method?: string;
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
};

type IdResource = { id: number };

type CheckSettings = {
  autoEnabled: boolean;
  intervalHours: number;
  flowThreshold: number;
  expireDays: number;
};

/*
 * 3.0 /api/v1 审计集成：真实入口 + 临时 DATA_DIR。
 * 覆盖四域写操作的审计动作、requestId 对齐、detail 脱敏与非法覆盖日志降级；
 * 资源/订阅的 detail 为 B3b 简化口径（状态/数量/版本），设置/通知保持字段级明细。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-audit-api-test-'));
// 3.0 空库不生成 secret.key；AI/通知密钥写入需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

let child: ReturnType<typeof spawn> | null = null;
let engine: http.Server | null = null;
let base = '';
let engineBase = '';
let cookie = '';
let serverLog = '';

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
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

function json(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function waitForServer(timeoutMs: number = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null)
      throw new Error(`临时服务提前退出（${running.exitCode}）：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(
  pathname: string,
  { method = 'GET', body, auth = true, headers = {} }: ApiOptions = {},
) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (auth && cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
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

async function auditRows(query: string = ''): Promise<AuditRow[]> {
  const result = await api(
    `/api/v1/logs/audit?range=30d&pageSize=200${query ? `&q=${encodeURIComponent(query)}` : ''}`,
  );
  assert.equal(result.response.status, 200, result.text);
  return result.data.data;
}

function latest(rows: AuditRow[], action: string, targetName: string = '') {
  const row = rows.find(
    (item) => item.action === action && (!targetName || item.targetName === targetName),
  );
  assert.ok(row);
  return row;
}

function changeOf(changes: AuditChange[], field: string): AuditChange {
  const change = changes.find((entry) => entry.field === field);
  assert.ok(change);
  return change;
}

function assertNoSecrets(detail: unknown, markers: string[]) {
  const text = JSON.stringify(detail);
  for (const marker of markers) {
    assert.ok(!text.includes(marker), `审计明细泄漏敏感值：${marker}`);
  }
}

async function startAuditFakeEngine() {
  const enginePort = await freePort();
  engineBase = `http://127.0.0.1:${enginePort}`;
  const subscriptions: Array<Record<string, unknown>> = [];
  const engineServer = http.createServer(async (req, res) => {
    try {
      assert.ok(req.url);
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
      json(res, 500, {
        status: 'failed',
        error: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  });
  engine = engineServer;
  await new Promise<void>((resolve) => engineServer.listen(enginePort, '127.0.0.1', resolve));
}

async function startAuditServerProcess() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      SUBSTORE_API_URL: engineBase,
      ADMIN_PASSWORD: '',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      SUB_DECK_MCP_SCHEDULER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();
  const setup = await api('/api/v1/auth/setup', {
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
  const running = child;
  if (running) {
    running.kill('SIGTERM');
    await new Promise((resolve) => running.once('exit', resolve));
  }
  const engineServer = engine;
  if (engineServer) await new Promise((resolve) => engineServer.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function resourceEtag(id: number) {
  const current = await api(`/api/v1/resources/${id}`);
  assert.equal(current.response.status, 200, current.text);
  const etag = current.response.headers.get('etag');
  assert.ok(etag, '资源详情必须返回 ETag');
  return etag;
}

test('初始化日志写入 auth.setup 且带目标账号', async () => {
  const rows = await auditRows();
  const row = latest(rows, 'auth.setup');
  assert.ok(row);
  assert.equal(row.targetName, 'audittest');
  assert.deepEqual(row.detail, {});
});

async function createAuditRuleResource() {
  const created = await api('/api/v1/resources', {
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
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.data.resource.id;

  const rows = await auditRows();
  const row = latest(rows, 'resource.create', '审计规则');
  assert.ok(row);
  assert.equal(row.requestId, created.response.headers.get('x-request-id'));
  assert.deepEqual(row.detail, { kind: 'rules', ruleType: 'proxy', version: 1, keyAdded: false });
  assertNoSecrets(row.detail, ['BODY_SECRET_MARKER_ONE']);
  return { resourceId };
}

async function updateAuditRuleResource(resourceId: number) {
  const updated = await api(`/api/v1/resources/${resourceId}`, {
    method: 'PUT',
    headers: { 'if-match': await resourceEtag(resourceId) },
    body: {
      name: '审计规则 2',
      slug: 'audit-rule',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'domain',
      format: 'text',
      interval: 3600,
      content: 'DOMAIN-SUFFIX,audit.example,PROXY\n# BODY_SECRET_MARKER_TWO\n',
      enabled: false,
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  const rows = await auditRows();
  const row = latest(rows, 'resource.update', '审计规则 2');
  assert.ok(row);
  assert.deepEqual(row.detail, { kind: 'rules', version: 2, keyAdded: false, keyCleared: 0 });
  assertNoSecrets(row.detail, ['BODY_SECRET_MARKER_TWO']);
}

async function duplicateAndRestoreAuditRule(resourceId: number) {
  const duplicate = await api(`/api/v1/resources/${resourceId}/duplicate`, { method: 'POST' });
  assert.equal(duplicate.response.status, 201, duplicate.text);
  let rows = await auditRows();
  const duplicateDetail = latest(rows, 'resource.duplicate', '审计规则 2 副本');
  assert.ok(duplicateDetail, duplicate.text);
  assert.equal(duplicateDetail.detail.sourceId, resourceId);
  assertNoSecrets(duplicateDetail.detail, ['BODY_SECRET_MARKER_TWO']);

  const versions = await api(`/api/v1/resources/${resourceId}/versions?page=1&pageSize=20`);
  assert.equal(versions.response.status, 200, versions.text);
  const first = versions.data.data.find(
    (item: { id: number; versionNo: number }) => item.versionNo === 1,
  );
  assert.ok(first);
  const restore = await api(
    `/api/v1/resources/${resourceId}/versions/${first.id}/actions/restore`,
    { method: 'POST', headers: { 'if-match': await resourceEtag(resourceId) }, body: {} },
  );
  assert.equal(restore.response.status, 200, restore.text);
  rows = await auditRows();
  const restoreDetail = latest(rows, 'resource.restore', '审计规则 2');
  assert.ok(restoreDetail);
  assert.equal(restoreDetail.detail.version, restore.data.data.version.versionNo);
  assert.equal(restoreDetail.detail.source, 1);
  assertNoSecrets(restoreDetail.detail, ['BODY_SECRET_MARKER_ONE', 'BODY_SECRET_MARKER_TWO']);
}

async function deleteAuditRuleResource(resourceId: number) {
  const deleted = await api(`/api/v1/resources/${resourceId}`, {
    method: 'DELETE',
    headers: { 'if-match': await resourceEtag(resourceId) },
  });
  assert.equal(deleted.response.status, 204, deleted.text);
  const rows = await auditRows();
  const deleteDetail = latest(rows, 'resource.delete', '审计规则 2');
  assert.ok(deleteDetail);
  assert.equal(deleteDetail.detail.kind, 'rules');
  assert.ok(deleteDetail.detail.contentBytes > 0);
  assertNoSecrets(deleteDetail.detail, ['BODY_SECRET_MARKER_ONE', 'BODY_SECRET_MARKER_TWO']);
}

test('资源创建/更新/复制/恢复/删除写入可读审计并脱敏正文', async () => {
  const { resourceId } = await createAuditRuleResource();
  await updateAuditRuleResource(resourceId);
  await duplicateAndRestoreAuditRule(resourceId);
  await deleteAuditRuleResource(resourceId);
});

const AI_MODEL_BODY = {
  name: '审计模型',
  slug: 'audit-model',
  kind: 'ai_model',
  enabled: true,
  ai: {
    protocol: 'anthropic',
    endpoints: [{ name: 'Messages', type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com/v1?token=AI_URL_SECRET_MARKER',
    model: 'audit-model-1',
    auth: 'x-api-key',
    apiKey: 'sk-AI_MODEL_SECRET_MARKER_ONE',
  },
};

async function createAuditAiModel() {
  const model = await api('/api/v1/resources', { method: 'POST', body: AI_MODEL_BODY });
  assert.equal(model.response.status, 201, model.text);
  const rows = await auditRows();
  const modelCreate = latest(rows, 'resource.create', '审计模型');
  assert.ok(modelCreate);
  assert.equal(modelCreate.detail.keyAdded, true);
  assertNoSecrets(modelCreate.detail, ['sk-AI_MODEL_SECRET_MARKER_ONE', 'AI_URL_SECRET_MARKER']);
  return model.data.data.resource;
}

async function updateAuditAiModel(model: IdResource, apiKey: string) {
  const id = model.id;
  const updated = await api(`/api/v1/resources/${id}`, {
    method: 'PUT',
    headers: { 'if-match': await resourceEtag(id) },
    body: {
      ...AI_MODEL_BODY,
      ai: { ...AI_MODEL_BODY.ai, model: 'audit-model-2', apiKey },
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  return updated.data.data.resource;
}

test('AI 模型密钥只记录状态，URL 与密钥不落审计', async () => {
  const model = await createAuditAiModel();
  await updateAuditAiModel(model, 'sk-AI_MODEL_SECRET_MARKER_ONE');
  let rows = await auditRows();
  const sameKeyUpdate = latest(rows, 'resource.update', '审计模型');
  assert.equal(sameKeyUpdate.detail.keyAdded, false, '同一密钥不记录新增');
  assertNoSecrets(sameKeyUpdate.detail, ['sk-AI_MODEL_SECRET_MARKER_ONE']);

  await updateAuditAiModel(model, 'sk-AI_MODEL_SECRET_MARKER_TWO');
  rows = await auditRows();
  const newKeyUpdate = latest(rows, 'resource.update', '审计模型');
  assert.equal(newKeyUpdate.detail.keyAdded, true, '新密钥记录新增状态');
  assertNoSecrets(newKeyUpdate.detail, ['sk-AI_MODEL_SECRET_MARKER_TWO', 'AI_URL_SECRET_MARKER']);
});

async function updateAuditSettings() {
  // 批次 5：三键走工作台配置端点（写 ai.config.updated 审计）；其余字段仍走通用设置。
  const config = await api('/api/v1/ai-workbench/config', {
    method: 'PUT',
    body: {
      aiBaseUrl: 'https://api.example.com/v1',
      aiModel: 'settings-audit-model',
      apiKey: 'sk-SETTINGS_SECRET_MARKER_ONE',
    },
  });
  assert.equal(config.response.status, 200, config.text);
  const settings = await api('/api/v1/settings', {
    method: 'PUT',
    body: {
      publicBaseUrl: 'https://audit.example.com/base',
      logRetentionDays: '30',
      aiWorkbenchRetentionDays: 120,
    },
  });
  assert.equal(settings.response.status, 200, settings.text);
  const rows = await auditRows();
  const configDetail = latest(rows, 'ai.config.updated').detail;
  const settingsDetail = latest(rows, 'settings.update').detail;
  const settingsField = (field: string) => changeOf(settingsDetail.changes, field);
  assert.equal(settingsField('publicBaseUrl').to, 'https://audit.example.com/base');
  assert.equal(settingsField('logRetentionDays').to, '30');
  assert.equal(settingsField('aiWorkbenchRetentionDays').to, 120);
  assert.equal(settingsField('aiWorkbenchRetentionDays').label, 'AI 工作台对话保留天数');
  // 三键审计由配置端点写：地址掩码、密钥只记状态，不含明文。
  const configField = (field: string) => changeOf(configDetail.changes, field);
  assert.equal(configField('aiModel').to, 'settings-audit-model');
  assert.equal(configField('aiBaseUrl').to, 'https://api.example.com/v1');
  assert.equal(configField('aiApiKey').secret, true);
  const aiKeyChange = configField('aiApiKey').change;
  assert.ok(aiKeyChange);
  assert.ok(['set', 'updated'].includes(aiKeyChange));
  assert.equal(configDetail.aiKeyChanged, true);
  assert.deepEqual(configDetail.fields.sort(), ['aiApiKey', 'aiBaseUrl', 'aiModel'].sort());
  assertNoSecrets(configDetail, ['sk-SETTINGS_SECRET_MARKER_ONE']);
  assertNoSecrets(settingsDetail, ['PUBLIC_URL_SECRET_MARKER']);
}

async function updateAuditSettingsSameKey() {
  const sameConfigKey = await api('/api/v1/ai-workbench/config', {
    method: 'PUT',
    body: { apiKey: 'sk-SETTINGS_SECRET_MARKER_ONE' },
  });
  assert.equal(sameConfigKey.response.status, 200, sameConfigKey.text);
  const rows = await auditRows();
  const sameConfigDetail = latest(rows, 'ai.config.updated').detail;
  // 相同密钥再次提交仍按“密钥已更新”记录，不写明文。
  assert.equal(changeOf(sameConfigDetail.changes, 'aiApiKey').secret, true);
  assert.equal(sameConfigDetail.aiKeyChanged, true);
  assertNoSecrets(sameConfigDetail, ['sk-SETTINGS_SECRET_MARKER_ONE']);
}

async function clearAuditSettingsKey() {
  const clearConfigKey = await api('/api/v1/ai-workbench/config', {
    method: 'PUT',
    body: { clearKey: true, confirmClear: true },
  });
  assert.equal(clearConfigKey.response.status, 200, clearConfigKey.text);
  const rows = await auditRows();
  const clearDetail = latest(rows, 'ai.config.updated').detail;
  assert.equal(changeOf(clearDetail.changes, 'aiApiKey').change, 'cleared');
  assertNoSecrets(clearDetail, ['sk-SETTINGS_SECRET_MARKER_ONE']);
}

async function assertAuditSearchFilters() {
  const byField = await auditRows('aiModel');
  assert.ok(byField.length >= 1);
  const byValue = await auditRows('settings-audit-model');
  assert.ok(byValue.length >= 1);
}

async function assertInvalidPublicBaseUrlRejected() {
  const countSettingsUpdates = (items: AuditRow[]) =>
    items.filter((row) => row.action === 'settings.update').length;
  const beforeInvalid = countSettingsUpdates(await auditRows());
  const invalid = await api('/api/v1/settings', {
    method: 'PUT',
    body: { publicBaseUrl: 'https://audit.example.com/base?token=PUBLIC_URL_SECRET_MARKER' },
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal(invalid.data.error.code, 'validation_failed');
  assert.ok(
    invalid.data.error.fieldErrors.some((item: { path: string }) =>
      item.path.endsWith('publicBaseUrl'),
    ),
    invalid.text,
  );
  assert.equal(
    countSettingsUpdates(await auditRows()),
    beforeInvalid,
    '非法 publicBaseUrl 不应写入审计',
  );
  const afterInvalid = await api('/api/v1/settings');
  assert.equal(afterInvalid.response.status, 200, afterInvalid.text);
  assert.equal(
    afterInvalid.data.data.settings.publicBaseUrl,
    'https://audit.example.com/base',
    '非法 publicBaseUrl 不应落库',
  );
  assert.equal((await auditRows('PUBLIC_URL_SECRET_MARKER')).length, 0);
}

test('系统设置与密钥只记录状态，URL 只记录掩码', async () => {
  await updateAuditSettings();
  await updateAuditSettingsSameKey();
  await clearAuditSettingsKey();
  await assertAuditSearchFilters();
  await assertInvalidPublicBaseUrlRejected();
});

async function updateCheckSettings() {
  const initial = await api('/api/v1/settings');
  assert.equal(initial.response.status, 200, initial.text);
  const before = initial.data.data.settings;

  // 取一组与当前值不同的合法值，避免依赖测试执行顺序。
  const next = {
    autoEnabled: !before.autoEnabled,
    intervalHours: before.intervalHours === 12 ? 24 : 12,
    flowThreshold: before.flowThreshold === 90 ? 70 : 90,
    expireDays: before.expireDays === 5 ? 9 : 5,
  };
  const updated = await api('/api/v1/settings', { method: 'PUT', body: next });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.data.data.settings.autoEnabled, next.autoEnabled);
  assert.equal(updated.data.data.settings.intervalHours, next.intervalHours);
  assert.equal(updated.data.data.settings.flowThreshold, next.flowThreshold);
  assert.equal(updated.data.data.settings.expireDays, next.expireDays);

  const rows = await auditRows();
  const detail = latest(rows, 'settings.update').detail;
  const change = (field: string) => changeOf(detail.changes, field);
  const auto = change('checkAutoEnabled');
  assert.equal(auto.type, 'bool');
  assert.equal(auto.label, '订阅自动体检');
  assert.equal(auto.from, before.autoEnabled);
  assert.equal(auto.to, next.autoEnabled);
  const interval = change('checkIntervalHours');
  assert.equal(interval.type, 'number');
  assert.equal(interval.from, before.intervalHours);
  assert.equal(interval.to, next.intervalHours);
  const flow = change('checkFlowThreshold');
  assert.equal(flow.type, 'number');
  assert.equal(flow.from, before.flowThreshold);
  assert.equal(flow.to, next.flowThreshold);
  const expire = change('checkExpireDays');
  assert.equal(expire.type, 'number');
  assert.equal(expire.from, before.expireDays);
  assert.equal(expire.to, next.expireDays);
  for (const label of ['订阅自动体检', '订阅体检间隔', '订阅流量阈值', '订阅到期提醒天数']) {
    assert.ok(detail.summary.includes(label), `摘要缺少标签：${label}`);
  }
  return next;
}

async function assertCheckSettingsSearchAndPartial(next: CheckSettings) {
  // 按字段键与中文标签搜索均可命中。
  assert.ok((await auditRows('checkAutoEnabled')).some((row) => row.action === 'settings.update'));
  assert.ok((await auditRows('订阅体检间隔')).some((row) => row.action === 'settings.update'));

  // 部分修改：只改到期提醒天数时，其余三项不写条目。
  const partialExpire = next.expireDays === 9 ? 10 : 9;
  const partial = await api('/api/v1/settings', {
    method: 'PUT',
    body: { expireDays: partialExpire },
  });
  assert.equal(partial.response.status, 200, partial.text);
  let rows = await auditRows();
  const partialDetail = latest(rows, 'settings.update').detail;
  assert.deepEqual(
    partialDetail.changes.map((entry) => entry.field),
    ['checkExpireDays'],
  );
  assert.equal(partialDetail.changes[0].from, next.expireDays);
  assert.equal(partialDetail.changes[0].to, partialExpire);

  // 未变化：重复提交当前值，四项都不写条目。
  const unchanged = await api('/api/v1/settings', {
    method: 'PUT',
    body: {
      autoEnabled: next.autoEnabled,
      intervalHours: next.intervalHours,
      flowThreshold: next.flowThreshold,
      expireDays: partialExpire,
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

async function assertCooldownAuditChange(before: number, target: number) {
  const updated = await api('/api/v1/settings', {
    method: 'PUT',
    body: { resourceChangeCooldownHours: target },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.data.data.settings.resourceChangeCooldownHours, target);
  const current = await api('/api/v1/settings');
  assert.equal(current.data.data.settings.resourceChangeCooldownHours, target, 'DB 键同步更新');
  const detail = latest(await auditRows(), 'settings.update').detail;
  const change = changeOf(detail.changes, 'resourceChangeCooldownHours');
  assert.equal(change.label, '资源变更通知冷却小时数');
  assert.equal(change.type, 'number');
  assert.equal(change.from, before);
  assert.equal(change.to, target);
  assert.ok(detail.fields.includes('resourceChangeCooldownHours'));
  assert.ok(detail.summary.includes('资源变更通知冷却小时数'));
  assert.ok(
    (await auditRows('resourceChangeCooldownHours')).some(
      (row) => row.action === 'settings.update',
    ),
  );
  assert.ok(
    (await auditRows('资源变更通知冷却小时数')).some((row) => row.action === 'settings.update'),
  );
  const unchanged = await api('/api/v1/settings', {
    method: 'PUT',
    body: { resourceChangeCooldownHours: target },
  });
  assert.equal(unchanged.response.status, 200, unchanged.text);
  const unchangedDetail = latest(await auditRows(), 'settings.update').detail;
  assert.deepEqual(unchangedDetail.changes, []);
  assert.equal(unchangedDetail.summary, '无字段变化');
}

async function assertCooldownValidation(target: number) {
  const beforeRows = (await auditRows()).filter((row) => row.action === 'settings.update').length;
  const beforeView = await api('/api/v1/settings');
  const keeperModel = beforeView.data.data.settings.aiModel;
  for (const value of [0, 169, 1.5, '7']) {
    const res = await api('/api/v1/settings', {
      method: 'PUT',
      body: { resourceChangeCooldownHours: value, aiModel: 'should-not-save-cooldown' },
    });
    assert.equal(res.response.status, 422, `${String(value)} -> ${res.text}`);
    assert.equal(res.data.error.code, 'validation_failed');
    assert.ok(
      res.data.error.fieldErrors.some(
        (entry: { path: string }) => entry.path === 'body.resourceChangeCooldownHours',
      ),
      res.text,
    );
  }
  const alias = await api('/api/v1/settings', {
    method: 'PUT',
    body: { resource_change_cooldown_hours: 9 },
  });
  assert.equal(alias.response.status, 422, alias.text);
  const afterView = await api('/api/v1/settings');
  assert.equal(afterView.data.data.settings.resourceChangeCooldownHours, target);
  assert.equal(afterView.data.data.settings.aiModel, keeperModel);
  const afterRows = (await auditRows()).filter((row) => row.action === 'settings.update').length;
  assert.equal(afterRows, beforeRows, '非法值不写审计');
}

test('系统设置记录 resourceChangeCooldownHours 审计，未变更/非法值不写', async () => {
  const initial = await api('/api/v1/settings');
  assert.equal(initial.response.status, 200, initial.text);
  const before = initial.data.data.settings.resourceChangeCooldownHours;
  assert.equal(typeof before, 'number');
  const target = before === 8 ? 9 : 8;
  await assertCooldownAuditChange(before, target);
  await assertCooldownValidation(target);
});

async function createAggregateRuleResources() {
  const resourceA = await api('/api/v1/resources', {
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
  const resourceB = await api('/api/v1/resources', {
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
  return {
    resourceA: resourceA.data.data.resource,
    resourceB: resourceB.data.data.resource,
  };
}

async function aggregateEtag(id: number) {
  const current = await api(`/api/v1/aggregates/${id}`);
  assert.equal(current.response.status, 200, current.text);
  const etag = current.response.headers.get('etag');
  assert.ok(etag);
  return etag;
}

async function createAuditAggregate(resourceA: IdResource) {
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '审计规则聚合',
      slug: 'audit-rules-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceA.id],
      accessToken: 'AGG_ACCESS_SECRET_MARKER',
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const rows = await auditRows();
  const createDetail = latest(rows, 'aggregate.create', '审计规则聚合').detail;
  assert.deepEqual(createDetail, {
    kind: 'rules',
    slug: 'audit-rules-agg',
    ruleCount: 1,
    hasAccessToken: true,
  });
  assertNoSecrets(createDetail, ['AGG_ACCESS_SECRET_MARKER']);
  return created.data.data.aggregate;
}

async function updateAuditAggregate(
  aggregate: IdResource,
  resourceA: IdResource,
  resourceB: IdResource,
) {
  const updated = await api(`/api/v1/aggregates/${aggregate.id}`, {
    method: 'PUT',
    headers: { 'if-match': await aggregateEtag(aggregate.id) },
    body: {
      name: '审计规则聚合',
      kind: 'rules',
      slug: 'audit-rules-agg',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceB.id, resourceA.id],
      enabled: true,
    },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.deepEqual(updated.data.data.aggregate.ruleIds, [resourceB.id, resourceA.id]);
  const rows = await auditRows();
  const updateDetail = latest(rows, 'aggregate.update', '审计规则聚合').detail;
  // PUT 更新成员生效：审计记录更新后的成员数量，不残留旧值（1 → 2）。
  assert.equal(updateDetail.ruleCount, 2);
  assert.equal(updateDetail.hasAccessToken, true);
  assertNoSecrets(updateDetail, ['AGG_ACCESS_SECRET_MARKER']);
  return updated.data.data.aggregate;
}

async function toggleAndDeleteAuditAggregate(aggregate: IdResource) {
  const disabled = await api(`/api/v1/aggregates/${aggregate.id}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': await aggregateEtag(aggregate.id) },
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'aggregate.disable', '审计规则聚合').detail;
  assert.deepEqual(toggleDetail, { enabled: false });

  const deleted = await api(`/api/v1/aggregates/${aggregate.id}`, {
    method: 'DELETE',
    headers: { 'if-match': await aggregateEtag(aggregate.id) },
  });
  assert.equal(deleted.response.status, 204, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'aggregate.delete', '审计规则聚合').detail;
  assert.equal(deleteDetail.kind, 'rules');
  assert.equal(deleteDetail.ruleCount, 2);
  assertNoSecrets(deleteDetail, ['AGG_ACCESS_SECRET_MARKER']);
}

test('聚合创建/更新/启停/删除记录成员数量与安全配置状态', async () => {
  const { resourceA, resourceB } = await createAggregateRuleResources();
  const created = await createAuditAggregate(resourceA);
  const updated = await updateAuditAggregate(created, resourceA, resourceB);
  await toggleAndDeleteAuditAggregate(updated);
});

async function createAuditNotificationChannel() {
  const created = await api('/api/v1/notification-channels', {
    method: 'POST',
    body: {
      name: '审计 Webhook',
      type: 'webhook',
      enabled: true,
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
  assert.deepEqual(createDetail, {
    type: 'webhook',
    enabled: true,
    events: 2,
    hasSecret: true,
  });
  assertNoSecrets(createDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_ONE',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
  return created.data.data.channel;
}

async function updateAuditNotificationChannel(channel: IdResource) {
  const updated = await api(`/api/v1/notification-channels/${channel.id}`, {
    method: 'PUT',
    body: {
      name: '审计 Webhook 2',
      type: 'webhook',
      enabled: true,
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
  assert.equal(updateDetail.type, 'webhook');
  assert.equal(updateDetail.events, 1);
  assert.equal(updateDetail.hasSecret, true);
  assertNoSecrets(updateDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_TWO',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
}

async function toggleAndDeleteAuditNotificationChannel(channel: IdResource) {
  const disabled = await api(`/api/v1/notification-channels/${channel.id}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'notification.disable', '审计 Webhook 2').detail;
  assert.equal(toggleDetail.enabled, false);

  const deleted = await api(`/api/v1/notification-channels/${channel.id}`, {
    method: 'DELETE',
  });
  assert.equal(deleted.response.status, 204, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'notification.delete', '审计 Webhook 2').detail;
  assert.equal(deleteDetail.type, 'webhook');
  assertNoSecrets(deleteDetail, [
    'NOTIF_TARGET_SECRET_MARKER',
    'NOTIF_QUERY_SECRET',
    'NOTIF_HEADER_SECRET_MARKER_TWO',
    'NOTIF_SIGNING_SECRET_MARKER_ONE',
  ]);
}

test('通知渠道只落类型、事件数量与密钥状态', async () => {
  const channel = await createAuditNotificationChannel();
  await updateAuditNotificationChannel(channel);
  await toggleAndDeleteAuditNotificationChannel(channel);
});

async function createAuditSubscription() {
  const created = await api('/api/v1/subscriptions', {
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
  const subscription = created.data.data.subscription;
  const rows = await auditRows();
  const createDetail = latest(rows, 'subscription.create', '审计订阅显示名').detail;
  assert.equal(createDetail.accessTokenChange, 'set');
  assert.equal(createDetail.source, 'remote');
  assertNoSecrets(createDetail, [
    'SUB_URL_SECRET_MARKER_ONE',
    'SUB_UA_SECRET_MARKER_ONE',
    'SUB_INFO_SECRET_MARKER_ONE',
    'SUB_ACCESS_SECRET_MARKER',
  ]);
  return subscription;
}

async function updateAuditSubscription(subscription: IdResource) {
  const updated = await api(`/api/v1/subscriptions/${subscription.id}`, {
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
  const updateDetail = latest(rows, 'subscription.update', '审计订阅显示名 2').detail;
  assert.equal(updateDetail.accessTokenChange, 'cleared');
  assert.equal(updateDetail.displayNameChanged, true);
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

async function toggleAndDeleteAuditSubscription(subscription: IdResource) {
  const disabled = await api(`/api/v1/subscriptions/${subscription.id}/enabled`, {
    method: 'PUT',
    body: { enabled: false },
  });
  assert.equal(disabled.response.status, 200, disabled.text);
  let rows = await auditRows();
  const toggleDetail = latest(rows, 'subscription.disable', '审计订阅显示名 2').detail;
  assert.equal(toggleDetail.enabled, false);

  const deleted = await api(`/api/v1/subscriptions/${subscription.id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 204, deleted.text);
  rows = await auditRows();
  const deleteDetail = latest(rows, 'subscription.delete', '审计订阅显示名 2').detail;
  assert.equal(deleteDetail.clearedAggregates, 0);
  assert.equal(deleteDetail.hiddenLinks, 0);
  assertNoSecrets(deleteDetail, [
    'SUB_URL_SECRET_MARKER_TWO',
    'SUB_UA_SECRET_MARKER_TWO',
    'SUB_INFO_SECRET_MARKER_TWO',
  ]);
}

test('代理订阅只记录来源、密钥状态与删除影响', async () => {
  const subscription = await createAuditSubscription();
  await updateAuditSubscription(subscription);
  await toggleAndDeleteAuditSubscription(subscription);
});

async function changeAuditCredentials() {
  const changed = await api('/api/v1/settings/password', {
    method: 'PUT',
    body: {
      currentPassword: 'audit-password-123',
      newPassword: 'NEW-PASSWORD-SECRET-MARKER',
      username: 'auditadmin',
    },
  });
  assert.equal(changed.response.status, 200, changed.text);

  const login = await api('/api/v1/auth/login', {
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
  assert.equal(changeOf(detail.changes, 'username').from, 'audittest');
  assert.equal(changeOf(detail.changes, 'username').to, 'auditadmin');
  assert.equal(changeOf(detail.changes, 'password').change, 'updated');
  assert.equal(detail.usernameChanged, true);
  assert.equal(detail.passwordChanged, true);
  assertNoSecrets(detail, ['NEW-PASSWORD-SECRET-MARKER']);
}

async function changeAuditUsernameOnly() {
  const usernameOnly = await api('/api/v1/settings/password', {
    method: 'PUT',
    body: { currentPassword: 'NEW-PASSWORD-SECRET-MARKER', username: 'auditadmin2' },
  });
  assert.equal(usernameOnly.response.status, 200, usernameOnly.text);
  const rows = await auditRows();
  const detail = latest(rows, 'auth.credentials_update').detail;
  assert.equal(changeOf(detail.changes, 'username').from, 'auditadmin');
  assert.equal(changeOf(detail.changes, 'username').to, 'auditadmin2');
  assert.equal(
    detail.changes.find((entry) => entry.field === 'password'),
    undefined,
  );
  assert.equal(detail.usernameChanged, true);
  assert.equal(detail.passwordChanged, false);
}

async function changeAuditPasswordOnly() {
  const passwordOnly = await api('/api/v1/settings/password', {
    method: 'PUT',
    body: {
      currentPassword: 'NEW-PASSWORD-SECRET-MARKER',
      newPassword: 'FINAL-PASSWORD-SECRET-MARKER',
    },
  });
  assert.equal(passwordOnly.response.status, 200, passwordOnly.text);
  const finalLogin = await api('/api/v1/auth/login', {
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
  assert.equal(changeOf(detail.changes, 'password').change, 'updated');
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
  const add = (action: string, id: number, name: string, detail: string) =>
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
