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
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-versions-api-test-'));
const dbPath = path.join(dataDir, 'subdeck.db');

let child = null;
let base = '';
let cookie = '';
let serverLog = '';
let rawResource = null;
let rawFileAggregateId = 0;
let syncResource = null;
let aiResource = null;
let retentionResource = null;

const USERNAME = 'versionstest';
const PASSWORD = 'versions-password-123';
// 公开出口是 file 聚合（资源直链已停用），路径在创建聚合时固定 slug。
const RAW_FILE_PATH = '/raw/api-raw-file.txt';
const RETENTION_FILE_PATH = '/raw/api-retention-file.txt';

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

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  serverLog = '';
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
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
}

async function stopServer() {
  if (!child) return;
  const dying = child;
  child = null;
  dying.kill('SIGTERM');
  await new Promise((resolve) => dying.once('exit', resolve));
}

async function login() {
  const result = await api('/api/auth/login', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(result.response.status, 200, result.text);
  cookie = result.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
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

async function publicGet(pathname) {
  const response = await fetch(`${base}${pathname}`, { redirect: 'manual' });
  const text = await response.text();
  return { response, text };
}

async function waitForTotal(resourceId, expected, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let latest = null;
  while (Date.now() < deadline) {
    latest = await api(`/api/resources/${resourceId}/versions?page=1&pageSize=200`);
    assert.equal(latest.response.status, 200, latest.text);
    if (latest.data.total === expected) return latest;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return latest;
}

test.before(async () => {
  await startServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    auth: false,
    body: { username: USERNAME, password: PASSWORD },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
});

test.after(async () => {
  await stopServer();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('AC-D6-09 版本接口需登录、no-store，公开访问密钥不能访问', async () => {
  const list = await api('/api/resources/1/versions', { auth: false });
  assert.equal(list.response.status, 401, list.text);
  assert.equal(list.data.error.code, 'unauthorized');
  assert.equal(list.response.headers.get('cache-control'), 'no-store');

  const listWithToken = await api('/api/resources/1/versions?token=public-token', {
    auth: false,
  });
  assert.equal(listWithToken.response.status, 401);

  const diff = await api('/api/resources/1/versions/diff?from=1&to=2', { auth: false });
  assert.equal(diff.response.status, 401);
  assert.equal(diff.data.error.code, 'unauthorized');

  const restore = await api('/api/resources/1/versions/1/restore', {
    method: 'POST',
    auth: false,
    body: { revision: 1 },
  });
  assert.equal(restore.response.status, 401);
  assert.equal(restore.data.error.code, 'unauthorized');

  const settings = await api('/api/settings', { auth: false });
  assert.equal(settings.response.status, 401);

  const missing = await api('/api/resources/999999/versions');
  assert.equal(missing.response.status, 404);
  assert.equal(missing.data.error.code, 'resource_not_found');
});

test('AC-D6-01/03/04/05/06/08 通用资源版本 API 全流程', async () => {
  await runGenericResourceVersionFlowTest();
});

async function runGenericResourceVersionFlowTest() {
  const etag1 = await assertRawVersionCreateAndPublicLink();
  const v1 = await assertRawVersionInitialList();
  const same = await assertRawVersionUnchangedSave();
  const { changed, v2 } = await assertRawVersionChangedSave(same, etag1);
  await assertRawVersionDiff(v1, v2);
  const restored = await assertRawVersionRestoreFlow(v1, changed);
  await assertRawVersionRestoredPublicAndNoChange(v1, restored, etag1);
  await assertRawVersionFinalListAndDelete();
}

async function assertRawVersionCreateAndPublicLink() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API 通用资源',
      slug: 'api-raw',
      kind: 'raw',
      content: 'alpha\nbeta\n',
      accessToken: 'raw-access-secret',
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  assert.deepEqual(created.data.warnings, []);
  rawResource = created.data.resource;
  assert.equal(rawResource.revision, 1);
  assert.equal(Object.hasOwn(rawResource, 'publicPath'), false);
  assert.equal(Object.hasOwn(rawResource, 'accessToken'), false);

  // 资源不再直接发布：通过 file 聚合观察版本变化对公开内容的影响。
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'API 通用文件聚合',
      slug: 'api-raw-file',
      kind: 'file',
      config: { format: 'raw', resourceIds: [rawResource.id] },
      accessToken: 'raw-access-secret',
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  rawFileAggregateId = aggregate.data.aggregate.id;

  const oldResourcePath = await publicGet('/raw/api-raw.txt?token=raw-access-secret');
  assert.equal(oldResourcePath.response.status, 404, '资源直链必须 404');
  const noToken = await publicGet(RAW_FILE_PATH);
  assert.equal(noToken.response.status, 404);
  const firstPublic = await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`);
  assert.equal(firstPublic.response.status, 200);
  assert.equal(firstPublic.text, 'alpha\nbeta\n');
  const etag1 = firstPublic.response.headers.get('etag');
  assert.ok(etag1);
  return etag1;
}

async function assertRawVersionInitialList() {
  const list1 = await api(`/api/resources/${rawResource.id}/versions`);
  assert.equal(list1.response.status, 200, list1.text);
  assert.equal(list1.response.headers.get('cache-control'), 'no-store');
  const rawVersions = list1.data;
  assert.equal(rawVersions.total, 1);
  assert.equal(rawVersions.page, 1);
  assert.equal(rawVersions.pageSize, 20);
  assert.equal(rawVersions.currentVersionNo, 1);
  assert.equal(rawVersions.items[0].source, 'manual');
  assert.equal(rawVersions.items[0].actor, USERNAME);
  assert.equal(rawVersions.items[0].summary.mode, 'initial');
  assert.equal(rawVersions.items[0].aiFlags, null);
  const v1 = rawVersions.items[0];
  assert.equal(list1.text.includes('alpha'), false);
  assert.equal(list1.text.includes('payloadEncrypted'), false);
  return v1;
}

async function assertRawVersionUnchangedSave() {
  // 相同内容 + 伪造 origin=sync：不生成版本，来源不会被客户端伪造。
  const same = await api(`/api/resources/${rawResource.id}`, {
    method: 'PUT',
    body: {
      revision: rawResource.revision,
      origin: 'sync',
      name: rawResource.name,
      slug: rawResource.slug,
      content: 'alpha\nbeta\n',
    },
  });
  assert.equal(same.response.status, 200, same.text);
  const listSame = await api(`/api/resources/${rawResource.id}/versions`);
  assert.equal(listSame.data.total, 1);
  assert.equal(listSame.data.items[0].source, 'manual');
  return same;
}

async function assertRawVersionChangedSave(same, etag1) {
  const changed = await api(`/api/resources/${rawResource.id}`, {
    method: 'PUT',
    body: {
      revision: same.data.resource.revision,
      origin: 'sync',
      content: 'alpha\nGamma\n',
    },
  });
  assert.equal(changed.response.status, 200, changed.text);
  assert.deepEqual(changed.data.warnings, []);
  const list2 = await api(`/api/resources/${rawResource.id}/versions`);
  assert.equal(list2.data.total, 2);
  assert.equal(list2.data.currentVersionNo, 2);
  assert.equal(list2.data.items[0].source, 'manual');
  const v2 = list2.data.items[0];
  const secondPublic = await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`);
  assert.equal(secondPublic.text, 'alpha\nGamma\n');
  const etag2 = secondPublic.response.headers.get('etag');
  assert.notEqual(etag2, etag1);
  // 未变化时 ETag/304 仍按现有公开契约工作。
  const notModified = await fetch(`${base}${RAW_FILE_PATH}?token=raw-access-secret`, {
    headers: { 'if-none-match': etag2 },
  });
  assert.equal(notModified.status, 304);
  return { changed, v2 };
}

async function assertRawVersionDiff(v1, v2) {
  const diff = await api(
    `/api/resources/${rawResource.id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  assert.equal(diff.data.identical, false);
  assert.deepEqual(diff.data.fields, []);
  assert.ok(diff.data.lines.some((line) => line.type === 'del' && line.text === 'beta'));
  assert.ok(diff.data.lines.some((line) => line.type === 'add' && line.text === 'Gamma'));
  assert.ok(diff.data.counts.addedLines + diff.data.counts.removedLines > 0);
  assert.equal(diff.response.headers.get('cache-control'), 'no-store');

  const reverse = await api(
    `/api/resources/${rawResource.id}/versions/diff?from=${v2.id}&to=${v1.id}`,
  );
  assert.equal(reverse.response.status, 400);
  assert.equal(reverse.data.error.code, 'invalid_range');

  const crossDiff = await api(
    `/api/resources/${rawResource.id}/versions/diff?from=${v1.id}&to=999999`,
  );
  assert.equal(crossDiff.response.status, 404);
  assert.equal(crossDiff.data.error.code, 'version_not_found');
}

async function assertRawVersionRestoreFlow(v1, changed) {
  const conflict = await api(`/api/resources/${rawResource.id}/versions/${v1.id}/restore`, {
    method: 'POST',
    body: { revision: rawResource.revision },
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.data.error.code, 'revision_conflict');

  const current = changed.data.resource;
  const restored = await api(`/api/resources/${rawResource.id}/versions/${v1.id}/restore`, {
    method: 'POST',
    body: { revision: current.revision },
  });
  assert.equal(restored.response.status, 200, restored.text);
  assert.deepEqual(Object.keys(restored.data).sort(), [
    'resourceId',
    'revision',
    'updatedAt',
    'version',
    'warnings',
  ]);
  assert.deepEqual(restored.data.warnings, []);
  assert.equal(restored.data.version.source, 'restore');
  assert.equal(restored.data.version.restoredFromVersionNo, 1);
  assert.equal(restored.data.version.isCurrent, true);
  assert.equal(restored.text.includes('alpha'), false);
  assert.equal(restored.text.includes('sourceUrl'), false);
  assert.equal(restored.text.includes('accessToken'), false);
  assert.equal(restored.response.headers.get('cache-control'), 'no-store');
  return restored;
}

async function assertRawVersionRestoredPublicAndNoChange(v1, restored, etag1) {
  const restoredPublic = await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`);
  assert.equal(restoredPublic.text, 'alpha\nbeta\n');
  assert.equal(restoredPublic.response.headers.get('etag'), etag1);
  const stillProtected = await publicGet(RAW_FILE_PATH);
  assert.equal(stillProtected.response.status, 404);

  const noChange = await api(`/api/resources/${rawResource.id}/versions/${v1.id}/restore`, {
    method: 'POST',
    body: { revision: restored.data.revision },
  });
  assert.equal(noChange.response.status, 409);
  assert.equal(noChange.data.error.code, 'no_change');
}

async function assertRawVersionFinalListAndDelete() {
  const list3 = await api(`/api/resources/${rawResource.id}/versions`);
  assert.equal(list3.data.total, 3);
  assert.equal(list3.data.currentVersionNo, 3);
  assert.equal(list3.data.items[0].restoredFromVersionNo, 1);
  assert.equal(list3.data.items.find((item) => item.versionNo === 1).isCurrent, false);

  // 删除资源级联删除版本；删除后版本接口 404、公开链接 404。
  const deleted = await api(`/api/resources/${rawResource.id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 200, deleted.text);
  const afterDelete = await api(`/api/resources/${rawResource.id}/versions`);
  assert.equal(afterDelete.response.status, 404);
  // 旧资源直链 404；资源删除后 file 聚合全部成员不可用 → 502（聚合本身仍存在）。
  assert.equal((await publicGet('/raw/api-raw.txt?token=raw-access-secret')).response.status, 404);
  assert.equal((await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`)).response.status, 502);
  assert.equal((await publicGet(RAW_FILE_PATH)).response.status, 404);
  const aggregate = await api(`/api/aggregates/${rawFileAggregateId}`);
  assert.equal(aggregate.response.status, 200);
}

test('AC-D6-02 手动同步接口：冲突/无来源/不存在均不产生版本，伪造来源按 manual', async () => {
  await runManualSyncSourceTest();
});

async function runManualSyncSourceTest() {
  await createSyncResourceFixture();
  await assertSyncConflictNoVersion();
  await assertSyncNoSourceRejected();
  await assertSyncMissingResourceAndUnauthRejected();
  await assertSyncForgedOriginStaysManual();
}

async function createSyncResourceFixture() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API 同步资源',
      slug: 'api-sync',
      kind: 'raw',
      content: 'stale\n',
      sourceUrl: 'https://1.1.1.1/config.txt',
      sourceAutoUpdate: false,
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  syncResource = created.data.resource;
  const first = await api(`/api/resources/${syncResource.id}/versions`);
  assert.equal(first.data.total, 1);
  assert.equal(first.data.items[0].source, 'manual');
}

async function assertSyncConflictNoVersion() {
  // revision 冲突在拉取来源前返回，不产生版本。
  const conflict = await api(`/api/resources/${syncResource.id}/sync`, {
    method: 'POST',
    body: { revision: 999 },
  });
  assert.equal(conflict.response.status, 409, conflict.text);
  assert.equal(conflict.data.error.code, 'revision_conflict');
  assert.equal((await api(`/api/resources/${syncResource.id}/versions`)).data.total, 1);
}

async function assertSyncNoSourceRejected() {
  const noSource = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API 无来源资源',
      slug: 'api-no-source',
      kind: 'raw',
      content: 'plain\n',
    },
  });
  assert.equal(noSource.response.status, 201, noSource.text);
  const noSourceSync = await api(`/api/resources/${noSource.data.resource.id}/sync`, {
    method: 'POST',
    body: {},
  });
  assert.equal(noSourceSync.response.status, 400, noSourceSync.text);
  assert.equal((await api(`/api/resources/${noSource.data.resource.id}/versions`)).data.total, 1);
}

async function assertSyncMissingResourceAndUnauthRejected() {
  const missing = await api('/api/resources/999999/sync', { method: 'POST', body: {} });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.data.error.code, 'resource_not_found');

  const unauth = await api(`/api/resources/${syncResource.id}/sync`, {
    method: 'POST',
    auth: false,
    body: {},
  });
  assert.equal(unauth.response.status, 401);
}

async function assertSyncForgedOriginStaysManual() {
  // 手动保存伪造 origin=sync：按 manual 记录。
  const forged = await api(`/api/resources/${syncResource.id}`, {
    method: 'PUT',
    body: {
      revision: syncResource.revision,
      origin: 'sync',
      content: 'manual-v2\n',
    },
  });
  assert.equal(forged.response.status, 200, forged.text);
  const list2 = await api(`/api/resources/${syncResource.id}/versions`);
  assert.equal(list2.data.total, 2);
  assert.equal(list2.data.items[0].source, 'manual');
  // 伪造 origin=restore 同样按 manual 处理，不能产生恢复来源。
  const forgedRestore = await api(`/api/resources/${syncResource.id}`, {
    method: 'PUT',
    body: {
      revision: forged.data.resource.revision,
      origin: 'restore',
      content: 'manual-v3\n',
    },
  });
  assert.equal(forgedRestore.response.status, 200, forgedRestore.text);
  const list3 = await api(`/api/resources/${syncResource.id}/versions`);
  assert.equal(list3.data.items[0].source, 'manual');
}

test('AC-D6-02/03 AI 创建/保存来源与 aiFlags，列表不含密钥', async () => {
  await runAiOriginVersionTest();
});

async function runAiOriginVersionTest() {
  await createAiResourceFixture();
  const { saved, list2 } = await assertAiOriginSaveStampedAi();
  const list3 = await assertNonAiOriginSaveStaysManual(saved);
  await assertAiOriginDiff(list2, list3);
}

async function createAiResourceFixture() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API AI 模型',
      slug: 'api-ai',
      kind: 'ai_model',
      origin: 'ai',
      ai: {
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o',
        auth: 'x-api-key',
        apiKey: 'sk-api-secret-key',
        allowPrivate: false,
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  aiResource = created.data.resource;
  const list1 = await api(`/api/resources/${aiResource.id}/versions`);
  assert.equal(list1.data.total, 1);
  assert.equal(list1.data.items[0].source, 'ai');
  assert.deepEqual(list1.data.items[0].aiFlags, { allowPrivate: true, requiresAuth: true });
  assert.equal(list1.text.includes('sk-api-secret-key'), false);
  assert.equal(list1.text.includes('x-api-key'), false);
}

async function assertAiOriginSaveStampedAi() {
  // AI 面板直接保存：显式 origin=ai，只改模型名，不提交 Key。
  const saved = await api(`/api/resources/${aiResource.id}`, {
    method: 'PUT',
    body: {
      revision: aiResource.revision,
      origin: 'ai',
      ai: { model: 'gpt-4.1' },
    },
  });
  assert.equal(saved.response.status, 200, saved.text);
  const list2 = await api(`/api/resources/${aiResource.id}/versions`);
  assert.equal(list2.data.total, 2);
  assert.equal(list2.data.items[0].source, 'ai');
  assert.equal(list2.data.currentVersionNo, 2);
  assert.equal(list2.text.includes('sk-api-secret-key'), false);
  return { saved, list2 };
}

async function assertNonAiOriginSaveStaysManual(saved) {
  // 非 AI 来源保存按 manual。
  const manual = await api(`/api/resources/${aiResource.id}`, {
    method: 'PUT',
    body: {
      revision: saved.data.resource.revision,
      origin: 'sync',
      ai: { model: 'gpt-4.2' },
    },
  });
  assert.equal(manual.response.status, 200, manual.text);
  const list3 = await api(`/api/resources/${aiResource.id}/versions`);
  assert.equal(list3.data.total, 3);
  assert.equal(list3.data.items[0].source, 'manual');
  return list3;
}

async function assertAiOriginDiff(list2, list3) {
  const diff = await api(
    `/api/resources/${aiResource.id}/versions/diff?from=${list2.data.items[1].id}&to=${list3.data.items[0].id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  // 2026-11-26 契约：model 是上游名、mappings 是对外名；旧客户端只提交 model 时
  // 映射默认同名，因此兼容镜像 model 与模型列表都变化，不再抑制改名 diff。
  assert.deepEqual(
    diff.data.fields.map((field) => field.key),
    ['model', 'models'],
  );
  const modelsField = diff.data.fields.find((field) => field.key === 'models');
  assert.equal(modelsField.oldValue, '1 个：gpt-4o → gpt-4o（Chat）');
  assert.equal(modelsField.newValue, '1 个：gpt-4.2 → gpt-4.2（Chat）');
  assert.deepEqual(diff.data.lines, []);
  assert.equal(diff.data.redaction.applied, false);
}

test('AC-D6-01 版本写入失败时保存仍成功并返回 warning，日志无敏感内容', async () => {
  const conn = new Database(dbPath);
  conn.exec(
    `CREATE TRIGGER fail_resource_version_insert
       BEFORE INSERT ON resource_versions
     BEGIN
       SELECT RAISE(ABORT, 'TEST_SECRET_SQL_MESSAGE');
     END;`,
  );
  conn.close();
  const versionsBefore = await api(`/api/resources/${syncResource.id}/versions`);
  try {
    const before = await api(`/api/resources/${syncResource.id}`);
    const saved = await api(`/api/resources/${syncResource.id}`, {
      method: 'PUT',
      body: {
        revision: before.data.resource.revision,
        content: 'warning-save\n',
      },
    });
    assert.equal(saved.response.status, 200, saved.text);
    assert.ok(saved.data.warnings.includes('本次保存未生成版本'), saved.text);
    assert.equal(saved.data.resource.content, 'warning-save\n');
    const versionsAfter = await api(`/api/resources/${syncResource.id}/versions`);
    assert.equal(versionsAfter.data.total, versionsBefore.data.total);
  } finally {
    const drop = new Database(dbPath);
    drop.exec('DROP TRIGGER IF EXISTS fail_resource_version_insert');
    drop.close();
  }
  assert.equal(serverLog.includes('TEST_SECRET_SQL_MESSAGE'), false);
  assert.equal(serverLog.includes('warning-save'), false);
});

test('AC-D6-04/09 URL 用户信息在列表/diff/恢复错误原始响应中整体脱敏', async () => {
  await runUrlUserInfoRedactionTest();
});

async function runUrlUserInfoRedactionTest() {
  const secrets = {
    user1: 'TEST_USERINFO_USER_1',
    pass1: 'TEST_USERINFO_PASSWORD_1',
    token1: 'TEST_USERINFO_TOKEN_1',
    key1: 'TEST_USERINFO_KEY_1',
    user2: 'TEST_USERINFO_USER_2',
    pass2: 'TEST_USERINFO_PASSWORD_2',
    token2: 'TEST_USERINFO_TOKEN_2',
    header1: 'TEST_USERINFO_HEADER_1',
  };
  function bookContent(version) {
    const user = version === 1 ? secrets.user1 : secrets.user2;
    const password = version === 1 ? secrets.pass1 : secrets.pass2;
    const token = version === 1 ? secrets.token1 : secrets.token2;
    return JSON.stringify(
      [
        {
          bookSourceName: 'userinfo',
          bookSourceUrl: `https://${user}:${password}@example.com/api?token=${token}&api_key=${secrets.key1}`,
          header: JSON.stringify({ Authorization: secrets.header1 }),
          enabled: true,
        },
        {
          bookSourceName: 'userinfo-second',
          bookSourceUrl: `https://${user}:${password}@second.example.com/feed?key=${secrets.key1}`,
          enabled: true,
        },
      ],
      null,
      2,
    );
  }
  const allSecrets = Object.values(secrets);

  const { resourceId, updated, v1, v2 } = await createUserInfoResourceFixture(
    bookContent,
    allSecrets,
  );
  await assertUserInfoDiffRedacted(resourceId, v1, v2, allSecrets);
  await assertUserInfoRestoreConflictRedacted(resourceId, v1, updated, allSecrets);
  await assertUserInfoRestoreMissingRedacted(resourceId, updated, allSecrets);
  await assertUserInfoCorruptPayloadRedacted(resourceId, v1, updated, allSecrets);
}

async function createUserInfoResourceFixture(bookContent, allSecrets) {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API userinfo 书源',
      slug: 'api-userinfo',
      kind: 'legado_book_source',
      content: bookContent(1),
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.resource.id;
  const updated = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: { content: bookContent(2), revision: created.data.resource.revision },
  });
  assert.equal(updated.response.status, 200, updated.text);

  const list = await api(`/api/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(list.response.status, 200, list.text);
  for (const secret of allSecrets) {
    assert.equal(list.text.includes(secret), false, `列表原始响应泄漏 ${secret}`);
  }
  const v1 = list.data.items.find((item) => item.versionNo === 1);
  const v2 = list.data.items.find((item) => item.versionNo === 2);
  assert.ok(v1 && v2);
  return { resourceId, updated, v1, v2 };
}

async function assertUserInfoDiffRedacted(resourceId, v1, v2, allSecrets) {
  const diff = await api(`/api/resources/${resourceId}/versions/diff?from=${v1.id}&to=${v2.id}`);
  assert.equal(diff.response.status, 200, diff.text);
  for (const secret of allSecrets) {
    assert.equal(diff.text.includes(secret), false, `diff 原始响应泄漏 ${secret}`);
  }
  assert.ok(diff.text.includes('https://••••@example.com/api?token=••••&api_key=••••'), diff.text);
  assert.ok(diff.text.includes('https://••••@second.example.com/feed?key=••••'), diff.text);
}

async function assertUserInfoRestoreConflictRedacted(resourceId, v1, updated, allSecrets) {
  // 恢复错误响应也不能带出 JSON 值内的 URL userinfo/查询参数。
  const stale = await api(`/api/resources/${resourceId}/versions/${v1.id}/restore`, {
    method: 'POST',
    body: { revision: 1 },
  });
  assert.equal(stale.response.status, 409, stale.text);
  assert.equal(stale.data.error.code, 'revision_conflict');
  for (const secret of allSecrets) {
    assert.equal(stale.text.includes(secret), false, `409 恢复错误响应泄漏 ${secret}`);
  }
}

async function assertUserInfoRestoreMissingRedacted(resourceId, updated, allSecrets) {
  const missing = await api(`/api/resources/${resourceId}/versions/999999/restore`, {
    method: 'POST',
    body: { revision: updated.data.resource.revision },
  });
  assert.equal(missing.response.status, 404, missing.text);
  assert.equal(missing.data.error.code, 'version_not_found');
  for (const secret of allSecrets) {
    assert.equal(missing.text.includes(secret), false, `404 恢复错误响应泄漏 ${secret}`);
  }
}

async function assertUserInfoCorruptPayloadRedacted(resourceId, v1, updated, allSecrets) {
  // 密文损坏：422 响应同样不得回显 payload 中的 URL。
  const conn = new Database(dbPath);
  conn
    .prepare('UPDATE resource_versions SET payload_encrypted = ? WHERE id = ?')
    .run('broken', v1.id);
  conn.close();
  const corrupt = await api(`/api/resources/${resourceId}/versions/${v1.id}/restore`, {
    method: 'POST',
    body: { revision: updated.data.resource.revision },
  });
  assert.equal(corrupt.response.status, 422, corrupt.text);
  assert.equal(corrupt.data.error.code, 'payload_invalid');
  for (const secret of allSecrets) {
    assert.equal(corrupt.text.includes(secret), false, `422 恢复错误响应泄漏 ${secret}`);
  }
}

test('AC-D6-06 非数字资源/版本 ID 返回 400 invalid_parameter，数字不存在仍 404', async () => {
  const created = await api('/api/resources', {
    method: 'POST',
    body: { name: 'API ID 校验资源', slug: 'api-id-check', kind: 'raw', content: 'ids\n' },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.resource.id;
  const revision = created.data.resource.revision;

  const invalidCases = [
    ['GET', '/api/resources/abc/versions', undefined],
    ['GET', '/api/resources/abc/versions/diff?from=1&to=2', undefined],
    ['POST', '/api/resources/abc/versions/1/restore', { revision }],
    ['POST', `/api/resources/${resourceId}/versions/abc/restore`, { revision }],
    ['POST', `/api/resources/${resourceId}/versions/1.5/restore`, { revision }],
  ];
  for (const [method, pathname, body] of invalidCases) {
    const result = await api(pathname, { method, body });
    assert.equal(result.response.status, 400, `${method} ${pathname}: ${result.text}`);
    assert.equal(result.data.error.code, 'invalid_parameter', `${method} ${pathname}`);
  }

  const missingResource = await api('/api/resources/999999/versions');
  assert.equal(missingResource.response.status, 404);
  assert.equal(missingResource.data.error.code, 'resource_not_found');
  const missingDiff = await api(`/api/resources/${resourceId}/versions/diff?from=1&to=999999`);
  assert.equal(missingDiff.response.status, 404);
  assert.equal(missingDiff.data.error.code, 'version_not_found');
  const missingRestore = await api(`/api/resources/${resourceId}/versions/999999/restore`, {
    method: 'POST',
    body: { revision },
  });
  assert.equal(missingRestore.response.status, 404);
  assert.equal(missingRestore.data.error.code, 'version_not_found');
});

test('AC-D6-01 版本写入失败后内容回退仍生成新版本；无变化/纯元数据不重复', async () => {
  await runRevertedContentVersionTest();
});

async function runRevertedContentVersionTest() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: { name: 'API 回退资源', slug: 'api-revert', kind: 'raw', content: 'revert-a\n' },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.resource.id;
  const revision = created.data.resource.revision;

  const afterFailedSave = await assertFailedVersionSaveKeepsContent(resourceId, revision);
  const afterSameB = await assertUnchangedResaveNoDuplicate(resourceId, afterFailedSave);
  const afterReverted = await assertRevertedContentCreatesVersion(resourceId, afterSameB);
  await assertMetadataOnlyRenameNoVersion(resourceId, afterReverted);
}

async function assertFailedVersionSaveKeepsContent(resourceId, revision) {
  const conn = new Database(dbPath);
  conn.exec(
    `CREATE TRIGGER fail_api_revert_insert
       BEFORE INSERT ON resource_versions
     BEGIN
       SELECT RAISE(ABORT, 'revert version failure');
     END;`,
  );
  conn.close();
  let savedB;
  try {
    savedB = await api(`/api/resources/${resourceId}`, {
      method: 'PUT',
      body: { revision, content: 'revert-b\n' },
    });
    assert.equal(savedB.response.status, 200, savedB.text);
    assert.ok(savedB.data.warnings.includes('本次保存未生成版本'), savedB.text);
    assert.equal(savedB.data.resource.content, 'revert-b\n');
  } finally {
    const drop = new Database(dbPath);
    drop.exec('DROP TRIGGER IF EXISTS fail_api_revert_insert');
    drop.close();
  }
  const afterRevision = savedB.data.resource.revision;
  assert.equal((await api(`/api/resources/${resourceId}/versions`)).data.total, 1);
  return afterRevision;
}

async function assertUnchangedResaveNoDuplicate(resourceId, revision) {
  // B 未变化地再次保存：不生成重复版本。
  const sameB = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, content: 'revert-b\n' },
  });
  assert.equal(sameB.response.status, 200, sameB.text);
  assert.deepEqual(sameB.data.warnings, []);
  const afterRevision = sameB.data.resource.revision;
  assert.equal((await api(`/api/resources/${resourceId}/versions`)).data.total, 1);
  return afterRevision;
}

async function assertRevertedContentCreatesVersion(resourceId, revision) {
  // 回退到 A：与更新前 B 比较属于真实内容变化，必须补记 v2。
  const reverted = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, content: 'revert-a\n' },
  });
  assert.equal(reverted.response.status, 200, reverted.text);
  const afterRevision = reverted.data.resource.revision;
  const list = await api(`/api/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(list.data.total, 2);
  assert.equal(list.data.currentVersionNo, 2);
  assert.equal(list.data.items[0].versionNo, 2);
  assert.equal(list.data.items[0].summary.mode, 'lines');
  return afterRevision;
}

async function assertMetadataOnlyRenameNoVersion(resourceId, revision) {
  // 仅元数据（名称）变化：版本化 payload 未变，不生成版本。
  const renamed = await api(`/api/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, name: 'API 回退资源（重命名）', content: 'revert-a\n' },
  });
  assert.equal(renamed.response.status, 200, renamed.text);
  const listAfterRename = await api(`/api/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(listAfterRename.data.total, 2);
}

test('AC-D6-07 保留设置 API、非法值回滚与保存后清理', async () => {
  await runVersionRetentionSettingsTest();
});

async function runVersionRetentionSettingsTest() {
  await assertRetentionSettingValidation();
  await assertRetentionSettingUpdate();
  await createRetentionResourceWithVersions();
  await assertRetentionCleanupAfterLowering();
  await assertRetentionDefaultsRestored();
}

async function assertRetentionSettingValidation() {
  const initial = await api('/api/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.data.settings.versionRetentionCount, 50);
  assert.equal(initial.data.settings.versionRetentionDays, 180);
  const originalAiModel = initial.data.settings.aiModel;

  const invalid = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 9, aiModel: 'should-not-save' },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  assert.equal(invalid.data.error.code, 'invalid_retention');
  assert.equal(invalid.data.error.message, '保留版本数需为 10–200 的整数');
  const afterInvalid = await api('/api/settings');
  assert.equal(afterInvalid.data.settings.versionRetentionCount, 50);
  assert.equal(afterInvalid.data.settings.aiModel, originalAiModel);

  const invalidDays = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionDays: 29 },
  });
  assert.equal(invalidDays.response.status, 400);
  assert.equal(invalidDays.data.error.message, '保留天数需为 30–365 的整数');
}

async function assertRetentionSettingUpdate() {
  const updated = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 20, versionRetentionDays: 30 },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.data.settings.versionRetentionCount, 20);
  assert.equal(updated.data.settings.versionRetentionDays, 30);
  const partial = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 15 },
  });
  assert.equal(partial.response.status, 200, partial.text);
  assert.equal(partial.data.settings.versionRetentionCount, 15);
  assert.equal(partial.data.settings.versionRetentionDays, 30);
}

async function createRetentionResourceWithVersions() {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'API 保留策略资源',
      slug: 'api-retention',
      kind: 'raw',
      content: 'content-1\n',
    },
  });
  assert.equal(created.response.status, 201, created.text);
  retentionResource = created.data.resource;
  const aggregate = await api('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'API 保留策略文件聚合',
      slug: 'api-retention-file',
      kind: 'file',
      config: { format: 'raw', resourceIds: [retentionResource.id] },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  let revision = retentionResource.revision;
  for (let i = 2; i <= 16; i += 1) {
    const save = await api(`/api/resources/${retentionResource.id}`, {
      method: 'PUT',
      body: { revision, content: `content-${i}\n` },
    });
    assert.equal(save.response.status, 200, save.text);
    revision = save.data.resource.revision;
  }
  const beforeCleanup = await api(`/api/resources/${retentionResource.id}/versions?pageSize=200`);
  // 当前保留策略是 15，第 16 个版本创建时已自动清掉最旧一条。
  assert.equal(beforeCleanup.data.total, 15);
  assert.equal(beforeCleanup.data.items[0].versionNo, 16);
}

async function assertRetentionCleanupAfterLowering() {
  const lowered = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 10 },
  });
  assert.equal(lowered.response.status, 200, lowered.text);
  assert.equal(lowered.data.settings.versionRetentionCount, 10);
  const cleaned = await waitForTotal(retentionResource.id, 10);
  assert.equal(cleaned.data.total, 10);
  assert.equal(cleaned.data.items[0].versionNo, 16);
  assert.equal(cleaned.data.currentVersionNo, 16);
  assert.equal(
    cleaned.data.items.every((item) => item.versionNo > 6),
    true,
  );
  const publicContent = await publicGet(RETENTION_FILE_PATH);
  assert.equal(publicContent.response.status, 200);
  assert.equal(publicContent.text, 'content-16\n');
}

async function assertRetentionDefaultsRestored() {
  const defaults = await api('/api/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 50, versionRetentionDays: 180 },
  });
  assert.equal(defaults.response.status, 200, defaults.text);
  assert.equal(defaults.data.settings.versionRetentionCount, 50);
  assert.equal(defaults.data.settings.versionRetentionDays, 180);
}

test('AC-D6-08 重复启动幂等，版本与保留设置保留', async () => {
  const aiBefore = await api(`/api/resources/${aiResource.id}/versions`);
  assert.equal(aiBefore.response.status, 200, aiBefore.text);
  await stopServer();
  await startServer();
  await login();

  const aiAfter = await api(`/api/resources/${aiResource.id}/versions`);
  assert.equal(aiAfter.response.status, 200, aiAfter.text);
  assert.equal(aiAfter.data.total, aiBefore.data.total);
  assert.equal(aiAfter.data.currentVersionNo, aiBefore.data.currentVersionNo);
  assert.deepEqual(
    aiAfter.data.items.map((item) => item.versionNo),
    aiBefore.data.items.map((item) => item.versionNo),
  );
  assert.deepEqual(aiAfter.data.items[0].aiFlags, { allowPrivate: true, requiresAuth: true });

  const settings = await api('/api/settings');
  assert.equal(settings.data.settings.versionRetentionCount, 50);
  assert.equal(settings.data.settings.versionRetentionDays, 180);

  // 重启后仍可正常生成新版本。
  const current = await api(`/api/resources/${retentionResource.id}`);
  const next = await api(`/api/resources/${retentionResource.id}`, {
    method: 'PUT',
    body: { revision: current.data.resource.revision, content: 'after-restart\n' },
  });
  assert.equal(next.response.status, 200, next.text);
  const list = await api(`/api/resources/${retentionResource.id}/versions?pageSize=200`);
  assert.equal(list.data.currentVersionNo, 17);
  assert.equal(list.data.items[0].summary.mode, 'lines');
  const publicContent = await publicGet(RETENTION_FILE_PATH);
  assert.equal(publicContent.text, 'after-restart\n');
});
