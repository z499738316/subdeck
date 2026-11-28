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

/*
 * P2-A handler 模块化冒烟测试（运行时部分）。
 *
 * 所有请求都打到临时 DATA_DIR 下独立启动的 server.js，不读写仓库 data/，
 * 通知测试只使用 127.0.0.1 假端点，绝不真实外发。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-handler-modules-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');

let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let db = null;
let resourceCounter = 0;

function sha1(value) {
  return createHash('sha1').update(String(value).trim()).digest('hex');
}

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
  return { response, text, json: parseJsonText(text) };
}

async function apiBuffer(pathname) {
  const response = await fetch(`${base}${pathname}`, { headers: { cookie } });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { response, buffer, text: buffer.toString('utf8') };
}

function count(table) {
  return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
}

function latestAudit(action) {
  return db
    .prepare(
      'SELECT action, target_type, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1',
    )
    .get(action);
}

function insertBookCollection(sources, { name = '冒烟书源合集' } = {}) {
  resourceCounter += 1;
  const now = new Date().toISOString();
  const slug = `smoke-books-${resourceCounter}`;
  const info = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, 'legado_book_source', 'classical', 'text', 86400, '', ?, '', 1, 1, ?, ?)`,
    )
    .run(slug, name, `${JSON.stringify(sources, null, 2)}\n`, now, now);
  return Number(info.lastInsertRowid);
}

function insertTvboxResource(sources, { name = '冒烟 TVBox 源' } = {}) {
  resourceCounter += 1;
  const now = new Date().toISOString();
  const slug = `smoke-tvbox-${resourceCounter}`;
  const info = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, 'tvbox_json', 'classical', 'json', 86400, '', ?, '', 1, 1, ?, ?)`,
    )
    .run(slug, name, JSON.stringify({ sites: sources }, null, 2), now, now);
  return Number(info.lastInsertRowid);
}

function insertCheck(url, { name = '书源', status = 'pass', reasonCode = '' } = {}) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO book_source_checks
      (run_id, source_hash, source_name, source_group, host, l2_host, status,
       reason_code, stage, probe_level, http_status_l1, http_status_l2,
       attempts_l1, attempts_l2, redirects, elapsed_ms, body_bytes, truncated,
       trigger, checked_at, created_at)
     VALUES ('', ?, ?, '', ?, '', ?, ?, 'l1', 'site', 200, 0, 1, 0, 0, 20, 10, 0,
             'batch', ?, ?)`,
  ).run(sha1(url), name, new URL(url).hostname, status, reasonCode, now, now);
}

const EXPORT_RUN_ID = 'smoke-export-run-1';

// 导出夹具：两条书源 + 两条体检结果 + 一个已完成的历史批次。
function seedBookSourceExportFixture() {
  insertBookCollection(
    [
      {
        bookSourceUrl: 'https://11.11.11.204/a',
        bookSourceName: '=SUM(A1)',
        bookSourceGroup: '冒烟分组',
        enabled: true,
      },
      {
        bookSourceUrl: 'https://11.11.11.204/b',
        bookSourceName: '冒烟唯一B',
        bookSourceGroup: '冒烟分组',
        enabled: true,
      },
    ],
    { name: '导出用合集' },
  );
  insertCheck('https://11.11.11.204/a', { name: '=SUM(A1)', status: 'pass' });
  insertCheck('https://11.11.11.204/b', {
    name: '冒烟唯一B',
    status: 'suspect',
    reasonCode: 'dns_error',
  });
  const now = new Date().toISOString();
  // started_at 放到冷却窗口外，避免导出夹具影响后面手动发起体检的限频。
  db.prepare(
    `INSERT INTO book_source_check_runs (run_id, started_at, created_at) VALUES (?, ?, ?)`,
  ).run(EXPORT_RUN_ID, new Date(Date.now() - 3600_000).toISOString(), now);
}

async function waitForBookSourceRun(runId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await api(`/api/book-source-checks/runs/${encodeURIComponent(runId)}`);
    assert.equal(result.response.status, 200, result.text);
    if (result.json.run.finished) return result.json.run;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`书源体检批次 ${runId} 未完成`);
}

async function waitForTvboxRun(runId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await api(`/api/tvbox-checks/runs/${encodeURIComponent(runId)}`);
    assert.equal(result.response.status, 200, result.text);
    if (result.json.run.finished) return result.json.run;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`TVBox 体检批次 ${runId} 未完成`);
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
    body: { username: 'moduletest', password: 'module-test-password-123' },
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
  seedBookSourceExportFixture();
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
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 保留临时目录即可 */
  }
});

const UNAUTH_CASES = [
  ['GET', '/api/clients/status'],
  ['GET', '/api/clients/labels'],
  ['PUT', '/api/clients/labels'],
  ['GET', '/api/clients/guide?type=resource&id=1'],
  ['POST', '/api/clients/guide/copy'],
  ['POST', '/api/tvbox/preview'],
  ['GET', '/api/subscription-checks'],
  ['POST', '/api/subscription-checks/run-all'],
  ['GET', '/api/subscription-checks/run/example'],
  ['POST', `/api/subscription-checks/${encodeURIComponent('示例订阅')}/run`],
  ['GET', `/api/subscription-checks/${encodeURIComponent('示例订阅')}`],
  ['GET', '/api/book-source-checks'],
  ['GET', '/api/book-source-checks/estimate'],
  ['GET', '/api/book-source-checks/aggregate-preview'],
  ['GET', '/api/book-source-checks/runs'],
  ['POST', '/api/book-source-checks/runs'],
  ['GET', '/api/book-source-checks/runs/example/export'],
  ['GET', '/api/book-source-checks/runs/example'],
  ['POST', '/api/book-source-checks/runs/example/cancel'],
  ['POST', '/api/book-source-checks/example/check'],
  ['GET', '/api/book-source-checks/example'],
  ['GET', '/api/tvbox-checks/summary'],
  ['GET', '/api/tvbox-checks/runs'],
  ['POST', '/api/tvbox-checks/runs'],
  ['POST', '/api/tvbox-checks/runs/example/cancel'],
  ['GET', '/api/tvbox-checks/runs/example'],
  ['GET', '/api/notification-channels'],
  ['POST', '/api/notification-channels'],
  ['POST', '/api/notification-channels/test'],
  ['POST', '/api/notification-channels/1/test'],
  ['PATCH', '/api/notification-channels/1/enabled'],
  ['PUT', '/api/notification-channels/1'],
  ['DELETE', '/api/notification-channels/1'],
  ['GET', '/api/notification-deliveries'],
  ['GET', '/api/stats/traffic'],
  ['GET', '/api/logs/access'],
  ['GET', '/api/logs/audit'],
];

test('37 条迁移路由未登录一律 401，且不写业务数据与审计', async () => {
  assert.equal(UNAUTH_CASES.length, 37);
  const tables = [
    'audit_logs',
    'notification_channels',
    'book_source_check_runs',
    'tvbox_check_runs',
  ];
  const before = Object.fromEntries(tables.map((table) => [table, count(table)]));

  for (const [method, pathname] of UNAUTH_CASES) {
    const result = await api(pathname, { method, auth: false });
    assert.equal(result.response.status, 401, `${method} ${pathname} -> ${result.text}`);
    assert.deepEqual(result.json, { error: { message: '请先登录', code: 'unauthorized' } });
  }

  const after = Object.fromEntries(tables.map((table) => [table, count(table)]));
  assert.deepEqual(after, before);
});

test('日志域：流量/访问/审计查询成功，未注册路径仍 404', async () => {
  const traffic = await api('/api/stats/traffic?range=24h&tz=480');
  assert.equal(traffic.response.status, 200, traffic.text);
  assert.equal(traffic.json.range, '24h');
  assert.equal(typeof traffic.json.totals.requests, 'number');
  assert.ok(Array.isArray(traffic.json.series));

  const access = await api('/api/logs/access?range=7d&status=all');
  assert.equal(access.response.status, 200, access.text);
  assert.ok(Array.isArray(access.json.items));

  const audit = await api('/api/logs/audit?range=30d');
  assert.equal(audit.response.status, 200, audit.text);
  assert.ok(Array.isArray(audit.json.items));
  assert.ok(audit.json.items.some((item) => item.action === 'auth.setup'));

  // 日志域没有业务参数校验错误分支，用未注册路由验证路由层错误信封。
  const missing = await api('/api/logs/nonexistent');
  assert.equal(missing.response.status, 404, missing.text);
  assert.equal(missing.json.error.message, '接口不存在');
});

test('订阅体检域：overview 成功、未知订阅 404、畸形名称走注入的 decodeName 返回 400', async () => {
  const overview = await api('/api/subscription-checks');
  assert.equal(overview.response.status, 200, overview.text);
  assert.ok(Array.isArray(overview.json.items));
  assert.equal(typeof overview.json.engineReady, 'boolean');

  const missing = await api(`/api/subscription-checks/${encodeURIComponent('不存在的订阅')}`);
  assert.equal(missing.response.status, 404, missing.text);
  assert.match(missing.json.error.message, /订阅「不存在的订阅」不存在/);

  const malformed = await api('/api/subscription-checks/%E0%A4%A');
  assert.equal(malformed.response.status, 400, malformed.text);
  assert.equal(malformed.json.error.message, '名称格式不正确');

  const missingRun = await api('/api/subscription-checks/run/not-exist');
  assert.equal(missingRun.response.status, 404, missingRun.text);
  assert.equal(missingRun.json.error.message, '体检任务不存在或已过期');
});

test('书源体检域：literal 路由优先于 /:hash', async () => {
  const overview = await api('/api/book-source-checks');
  assert.equal(overview.response.status, 200, overview.text);
  assert.ok(Array.isArray(overview.json.items));
  assert.equal(typeof overview.json.summary.sourceTotal, 'number');

  // literal 路由必须命中各自 handler，而不是被 /:hash 吞掉。
  const estimate = await api('/api/book-source-checks/estimate');
  assert.equal(estimate.response.status, 200, estimate.text);
  assert.equal(typeof estimate.json.total, 'number');
  assert.ok(estimate.json.limitedTo > 0);

  const preview = await api('/api/book-source-checks/aggregate-preview?healthFilter=all');
  assert.equal(preview.response.status, 200, preview.text);
  assert.equal(preview.json.healthFilter, 'all');
  assert.ok(preview.json.stats);

  const runs = await api('/api/book-source-checks/runs?limit=5');
  assert.equal(runs.response.status, 200, runs.text);
  assert.ok(runs.json.items.some((item) => item.runId === EXPORT_RUN_ID));

  const detail = await api(`/api/book-source-checks/${encodeURIComponent('unknown-hash')}`);
  assert.equal(detail.response.status, 404, detail.text);
});

test('书源体检导出：CSV 手动响应头、BOM 与审计脱敏', async () => {
  const exported = await apiBuffer(
    `/api/book-source-checks/runs/${encodeURIComponent(EXPORT_RUN_ID)}/export?status=all&q=11.11.11.204`,
  );
  assert.equal(exported.response.status, 200, exported.text);
  assert.equal(exported.response.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(exported.response.headers.get('cache-control'), 'no-store');
  assert.equal(exported.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(exported.response.headers.get('x-export-rows'), '2');
  assert.equal(exported.response.headers.get('content-length'), String(exported.buffer.length));
  assert.match(
    exported.response.headers.get('content-disposition'),
    /^attachment; filename="book-source-checks-smoke-export-run-1-\d{8}-\d{4}\.csv"$/,
  );
  assert.deepEqual([...exported.buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);

  const audit = latestAudit('book_source.export');
  assert.ok(audit);
  assert.equal(audit.target_type, 'book_source');
  assert.equal(audit.target_name, '书源体检导出');
  const auditDetail = JSON.parse(audit.detail);
  assert.equal(auditDetail.runId, EXPORT_RUN_ID);
  assert.equal(auditDetail.rows, 2);
  assert.ok(auditDetail.filterHash);
  assert.equal(audit.detail.includes('https://'), false);

  const missingExport = await api('/api/book-source-checks/runs/not-exist/export');
  assert.equal(missingExport.response.status, 404, missingExport.text);
  assert.equal(missingExport.json.error.code, 'run_not_found');

  const missingCancel = await api('/api/book-source-checks/runs/not-exist/cancel', {
    method: 'POST',
  });
  assert.equal(missingCancel.response.status, 404, missingCancel.text);
});

test('书源体检发起：202 + 审计 detail，后台批次可查询且自然完成', async () => {
  // 127.0.0.1 会被访问守卫在 fetch 前判为 blocked_private，测试不产生真实外发。
  const collectionId = insertBookCollection(
    [
      {
        bookSourceUrl: 'http://127.0.0.1:9/run',
        bookSourceName: '冒烟批次源',
        bookSourceGroup: '冒烟分组',
        enabled: true,
      },
    ],
    { name: '批次用合集' },
  );

  const started = await api('/api/book-source-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [collectionId] } },
  });
  assert.equal(started.response.status, 202, started.text);
  assert.ok(started.json.run.runId);

  const audit = latestAudit('book_source.check_run');
  assert.ok(audit);
  assert.equal(audit.target_type, 'book_source');
  const auditDetail = JSON.parse(audit.detail);
  assert.equal(auditDetail.runId, started.json.run.runId);
  assert.equal(typeof auditDetail.total, 'number');
  assert.equal(typeof auditDetail.remaining, 'number');

  const finished = await waitForBookSourceRun(started.json.run.runId);
  assert.equal(finished.finished, true);
  assert.ok(finished.total >= 1);
});

test('TVBox 域：summary/预览成功、空配置 400、批次 202 + 审计并可查询', async () => {
  const summary = await api('/api/tvbox-checks/summary');
  assert.equal(summary.response.status, 200, summary.text);
  assert.ok(summary.json.summary);

  const emptyPreview = await api('/api/tvbox/preview', {
    method: 'POST',
    body: { config: {} },
  });
  assert.equal(emptyPreview.response.status, 400, emptyPreview.text);
  assert.equal(emptyPreview.json.error.message, '请至少勾选一个启用中的 TVBox 源');

  const preview = await api('/api/tvbox/preview', {
    method: 'POST',
    body: {
      config: { sources: [{ name: '远程源', url: 'https://example.com/tvbox.json' }] },
    },
  });
  assert.equal(preview.response.status, 200, preview.text);
  assert.ok(preview.json.preview);

  const tvboxId = insertTvboxResource([
    { key: 'smoke', name: '本机站点', type: 0, api: 'http://127.0.0.1:9/tvbox.json' },
  ]);

  const runs = await api('/api/tvbox-checks/runs?limit=5');
  assert.equal(runs.response.status, 200, runs.text);
  assert.ok(Array.isArray(runs.json.items));

  const started = await api('/api/tvbox-checks/runs', {
    method: 'POST',
    body: { scope: { mode: 'selected', resourceIds: [tvboxId] } },
  });
  assert.equal(started.response.status, 202, started.text);
  assert.ok(started.json.run.runId);

  const audit = latestAudit('tvbox.check_run');
  assert.ok(audit);
  assert.equal(audit.target_type, 'tvbox');
  const auditDetail = JSON.parse(audit.detail);
  assert.equal(auditDetail.runId, started.json.run.runId);
  assert.ok(auditDetail.total >= 1);
  assert.equal(auditDetail.sampleChannels, false);

  const finished = await waitForTvboxRun(started.json.run.runId);
  assert.equal(finished.finished, true);

  const missingCancel = await api('/api/tvbox-checks/runs/not-exist/cancel', { method: 'POST' });
  assert.equal(missingCancel.response.status, 404, missingCancel.text);

  const missing = await api('/api/tvbox-checks/runs/not-exist');
  assert.equal(missing.response.status, 404, missing.text);
});

const HEADER_SECRET = 'smoke-header-secret-747';
const SIGNING_SECRET = 'smoke-signing-secret-747';

async function startNotificationFake() {
  return startFakeServer((req, res) => sendJson(res, 200, { ok: true }));
}

function webhookBody(fake, overrides = {}) {
  return {
    name: '草稿 webhook',
    type: 'webhook',
    enabled: false,
    url: fake.url,
    allowPrivate: true,
    events: ['source_sync_failed'],
    headerName: 'X-Smoke-Test',
    headerValue: HEADER_SECRET,
    signingSecret: SIGNING_SECRET,
    ...overrides,
  };
}

async function createWebhookChannel(fake, overrides = {}) {
  const created = await api('/api/notification-channels', {
    method: 'POST',
    body: webhookBody(fake, overrides),
  });
  assert.equal(created.response.status, 201, created.text);
  assert.ok(created.json.channel.id);
  assert.equal(created.text.includes(HEADER_SECRET), false);
  assert.equal(created.text.includes(SIGNING_SECRET), false);
  return created.json.channel.id;
}

test('通知域：草稿测试只打本机假端点，审计标记 unsaved 且不泄漏密钥', async () => {
  const fake = await startNotificationFake();
  try {
    const draft = await api('/api/notification-channels/test', {
      method: 'POST',
      body: webhookBody(fake),
    });
    assert.equal(draft.response.status, 200, draft.text);
    assert.equal(draft.json.result.ok, true);
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].headers['x-smoke-test'], HEADER_SECRET);

    const draftAudit = latestAudit('notification.test');
    assert.ok(draftAudit);
    const draftDetail = JSON.parse(draftAudit.detail);
    assert.equal(draftDetail.ok, true);
    assert.equal(draftDetail.unsaved, true);
    assert.equal(draft.text.includes(HEADER_SECRET), false);
    assert.equal(draft.text.includes(SIGNING_SECRET), false);
    assert.equal(draftAudit.detail.includes(HEADER_SECRET), false);
    assert.equal(draftAudit.detail.includes(SIGNING_SECRET), false);
  } finally {
    await fake.close();
  }
});

test('通知域：已保存渠道测试与创建审计均不泄漏密钥', async () => {
  const fake = await startNotificationFake();
  try {
    const id = await createWebhookChannel(fake);
    const createAudit = latestAudit('notification.create');
    assert.equal(createAudit.target_type, 'notification_channel');
    assert.equal(createAudit.detail.includes(HEADER_SECRET), false);
    assert.equal(createAudit.detail.includes(SIGNING_SECRET), false);

    const savedTest = await api(`/api/notification-channels/${id}/test`, { method: 'POST' });
    assert.equal(savedTest.response.status, 200, savedTest.text);
    assert.equal(savedTest.json.result.ok, true);
    assert.equal(fake.requests.length, 1);
    const savedDetail = JSON.parse(latestAudit('notification.test').detail);
    assert.equal(savedDetail.ok, true);
    assert.equal(savedDetail.unsaved, undefined);

    const removed = await api(`/api/notification-channels/${id}`, { method: 'DELETE' });
    assert.equal(removed.response.status, 200, removed.text);
  } finally {
    await fake.close();
  }
});

test('通知域：启停/更新/删除/列表审计与非法启用值 400', async () => {
  const fake = await startNotificationFake();
  try {
    const id = await createWebhookChannel(fake);

    const invalidEnabled = await api(`/api/notification-channels/${id}/enabled`, {
      method: 'PATCH',
      body: { enabled: 'yes' },
    });
    assert.equal(invalidEnabled.response.status, 400, invalidEnabled.text);
    assert.equal(invalidEnabled.json.error.message, '启用状态必须是布尔值');

    const enabled = await api(`/api/notification-channels/${id}/enabled`, {
      method: 'PATCH',
      body: { enabled: true },
    });
    assert.equal(enabled.response.status, 200, enabled.text);
    assert.equal(latestAudit('notification.enable').target_name, '草稿 webhook');

    const disabled = await api(`/api/notification-channels/${id}/enabled`, {
      method: 'PATCH',
      body: { enabled: false },
    });
    assert.equal(disabled.response.status, 200, disabled.text);
    assert.equal(latestAudit('notification.disable').target_name, '草稿 webhook');

    const updated = await api(`/api/notification-channels/${id}`, {
      method: 'PUT',
      body: { name: '改名 webhook' },
    });
    assert.equal(updated.response.status, 200, updated.text);
    assert.equal(updated.json.channel.name, '改名 webhook');
    const updateAudit = latestAudit('notification.update');
    assert.equal(updateAudit.target_name, '改名 webhook');
    assert.equal(updateAudit.detail.includes(HEADER_SECRET), false);

    const list = await api('/api/notification-channels');
    assert.equal(list.response.status, 200, list.text);
    assert.ok(list.json.items.some((item) => item.id === id));
    assert.equal(list.text.includes(HEADER_SECRET), false);

    const removed = await api(`/api/notification-channels/${id}`, { method: 'DELETE' });
    assert.equal(removed.response.status, 200, removed.text);
    assert.equal(latestAudit('notification.delete').target_type, 'notification_channel');

    const deliveries = await api('/api/notification-deliveries?limit=10');
    assert.equal(deliveries.response.status, 200, deliveries.text);
    assert.ok(Array.isArray(deliveries.json.items));
  } finally {
    await fake.close();
  }
});

async function assertResourceGuideCopyDenied(resourceId) {
  const guide = await api(`/api/clients/guide?type=resource&id=${resourceId}`);
  assert.equal(guide.response.status, 200, guide.text);
  assert.equal(guide.json.guide.available, false);
  assert.equal(guide.json.guide.publicPath, '');

  const denied = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'resource', id: resourceId, kind: 'link' },
  });
  assert.equal(denied.response.status, 400, denied.text);
  assert.equal(denied.json.error.message, '资源不直接发布，请在聚合中创建。');
  assert.equal(denied.text.includes('smoke-copy-token-123'), false);
}

async function assertAggregateGuideCopy(resourceId) {
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: '冒烟规则聚合',
      slug: 'smoke-rules-agg',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
      accessToken: 'smoke-agg-token-456',
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const copy = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'aggregate', id: aggregate.json.aggregate.id, kind: 'link' },
  });
  assert.equal(copy.response.status, 200, copy.text);
  assert.equal(copy.response.headers.get('pragma'), 'no-cache');
  assert.equal(copy.response.headers.get('expires'), '0');
  assert.ok(copy.json.value.includes('smoke-agg-token-456'));

  const copyAudit = latestAudit('client.guide_copy');
  assert.ok(copyAudit);
  assert.equal(copyAudit.target_type, 'aggregate');
  assert.equal(JSON.parse(copyAudit.detail).kind, 'link');
  assert.equal(copyAudit.detail.includes('smoke-agg-token-456'), false);
}

test('客户端域：资源 guide copy 400，聚合 copy 保留手动响应头与审计 kind', async () => {
  const status = await api('/api/clients/status?days=7');
  assert.equal(status.response.status, 200, status.text);
  assert.ok(Array.isArray(status.json.entries));

  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: '冒烟规则',
      slug: 'smoke-rules',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,example.com,REJECT',
      accessToken: 'smoke-copy-token-123',
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.json.resource.id;
  await assertResourceGuideCopyDenied(resourceId);
  await assertAggregateGuideCopy(resourceId);
});

test('客户端域：labels 审计 families/count，非法 guide 参数 400', async () => {
  const labels = await api('/api/clients/labels', {
    method: 'PUT',
    body: {
      labels: [
        { family: 'mihomo', label: '客厅', confirmed: true },
        { family: 'singbox', label: '手机', confirmed: false },
      ],
    },
  });
  assert.equal(labels.response.status, 200, labels.text);
  const labelsAudit = latestAudit('client.labels.update');
  assert.ok(labelsAudit);
  const labelsDetail = JSON.parse(labelsAudit.detail);
  assert.equal(labelsDetail.count, 2);
  assert.deepEqual([...labelsDetail.families].sort(), ['mihomo', 'singbox']);

  const badType = await api('/api/clients/guide?type=bogus&id=1');
  assert.equal(badType.response.status, 400, badType.text);
  assert.equal(badType.json.error.message, 'type 只支持 resource 或 aggregate');

  const badId = await api('/api/clients/guide/copy', {
    method: 'POST',
    body: { type: 'resource', id: 0 },
  });
  assert.equal(badId.response.status, 400, badId.text);
  assert.equal(badId.json.error.message, 'id 无效');
});
