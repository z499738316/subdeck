import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

type ApiResult = Awaited<ReturnType<typeof api>>;
type ResourceRef = { id: number; revision: number };
type VersionRef = { id: number };
type ApiOptions = {
  method?: string;
  body?: Record<string, unknown>;
  auth?: boolean;
  headers?: Record<string, string>;
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-versions-api-test-'));
generateSecretKey(path.join(dataDir, 'secret.key'));
const dbPath = path.join(dataDir, 'subdeck.db');

let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let rawResource: ResourceRef | null = null;
let rawFileAggregateId = 0;
let syncResource: ResourceRef | null = null;
let aiResource: ResourceRef | null = null;
let retentionResource: ResourceRef | null = null;

function requireRawResource(): ResourceRef {
  if (rawResource === null) throw new Error('rawResource 尚未初始化');
  return rawResource;
}

function requireSyncResource(): ResourceRef {
  if (syncResource === null) throw new Error('syncResource 尚未初始化');
  return syncResource;
}

function requireAiResource(): ResourceRef {
  if (aiResource === null) throw new Error('aiResource 尚未初始化');
  return aiResource;
}

function requireRetentionResource(): ResourceRef {
  if (retentionResource === null) throw new Error('retentionResource 尚未初始化');
  return retentionResource;
}

const USERNAME = 'versionstest';
const PASSWORD = 'versions-password-123';
// 公开出口是 file 聚合（资源直链已停用），路径在创建聚合时固定 slug。
const RAW_FILE_PATH = '/raw/api-raw-file';
const RETENTION_FILE_PATH = '/raw/api-retention-file';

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

async function waitForServer(timeoutMs = 30_000) {
  const proc = child;
  if (proc === null) throw new Error('临时服务尚未启动');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`临时服务提前退出（${proc.exitCode}）：\n${serverLog}`);
    }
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

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  serverLog = '';
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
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
  const proc = child;
  const stdout = proc.stdout;
  const stderr = proc.stderr;
  if (stdout === null || stderr === null) throw new Error('临时服务 stdio 未管道化');
  stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  stderr.on('data', (chunk) => {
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
  const result = await api('/api/v1/auth/login', {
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

async function api(
  pathname: string,
  { method = 'GET', body, auth = true, headers: extraHeaders = {} }: ApiOptions = {},
) {
  const headers = { ...extraHeaders };
  let payload = body;
  const needsResourceCas = method === 'PUT' && /^\/api\/v1\/resources\/\d+$/.test(pathname);
  const restoreMatch = pathname.match(
    /^\/api\/v1\/resources\/(\d+)\/versions\/\d+\/actions\/restore$/,
  );
  const syncMatch = pathname.match(/^\/api\/v1\/resources\/(\d+)\/actions\/sync$/);
  if (method === 'POST' && restoreMatch && payload !== undefined) payload = {};
  if (method === 'POST' && syncMatch && payload !== undefined) payload = {};
  const needsDeleteCas = method === 'DELETE' && /^\/api\/v1\/resources\/\d+$/.test(pathname);
  if (
    auth &&
    cookie &&
    !headers['if-match'] &&
    (needsResourceCas || needsDeleteCas || (method === 'POST' && (restoreMatch || syncMatch)))
  ) {
    const actionMatch = restoreMatch || syncMatch;
    let detailId = pathname;
    if (!needsResourceCas && !needsDeleteCas) {
      if (actionMatch === null) throw new Error('版本动作路径缺少资源 id');
      detailId = `/api/v1/resources/${actionMatch[1]}`;
    }
    const detail = await fetch(`${base}${detailId}`, {
      headers: { cookie },
    });
    const etag = detail.headers.get('etag');
    if (etag) headers['if-match'] = etag;
    if (needsResourceCas && detail.ok) {
      const current = (await detail.clone().json()).data;
      payload = { ...(body || {}) };
      delete payload.revision;
      if (payload.name === undefined) payload.name = current.name;
    }
  }
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (auth && cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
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

async function publicGet(pathname: string) {
  const response = await fetch(`${base}${pathname}`, { redirect: 'manual' });
  const text = await response.text();
  return { response, text };
}

async function waitForTotal(resourceId: number, expected: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let latest: ApiResult | null = null;
  while (Date.now() < deadline) {
    latest = await api(`/api/v1/resources/${resourceId}/versions?page=1&pageSize=200`);
    assert.equal(latest.response.status, 200, latest.text);
    if (latest.data.pagination.total === expected) return latest;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (latest === null) throw new Error('等待版本总数超时：未发出请求');
  return latest;
}

test.before(async () => {
  await startServer();
  const setup = await api('/api/v1/auth/setup', {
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
  const list = await api('/api/v1/resources/1/versions', { auth: false });
  assert.equal(list.response.status, 401, list.text);
  assert.equal(list.data.error.code, 'unauthorized');
  assert.equal(list.response.headers.get('cache-control'), 'no-store');

  const listWithToken = await api('/api/v1/resources/1/versions?token=public-token', {
    auth: false,
  });
  assert.equal(listWithToken.response.status, 401);

  const diff = await api('/api/v1/resources/1/versions/diff?from=1&to=2', { auth: false });
  assert.equal(diff.response.status, 401);
  assert.equal(diff.data.error.code, 'unauthorized');

  const restore = await api('/api/v1/resources/1/versions/1/actions/restore', {
    method: 'POST',
    auth: false,
    body: { revision: 1 },
  });
  assert.equal(restore.response.status, 401);
  assert.equal(restore.data.error.code, 'unauthorized');

  const settings = await api('/api/v1/settings', { auth: false });
  assert.equal(settings.response.status, 401);

  const missing = await api('/api/v1/resources/999999/versions');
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
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'API 通用资源',
      slug: 'api-raw',
      kind: 'raw',
      content: 'alpha\nbeta\n',
      enabled: true,
    },
  });
  assert.equal(created.response.status, 201, created.text);
  assert.deepEqual(created.data.data.warnings, []);
  rawResource = created.data.data.resource;
  assert.equal(requireRawResource().revision, 1);
  assert.equal(Object.hasOwn(requireRawResource(), 'publicPath'), false);
  assert.equal(Object.hasOwn(requireRawResource(), 'accessToken'), false);

  // 资源不再直接发布：通过 file 聚合观察版本变化对公开内容的影响。
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'API 通用文件聚合',
      slug: 'api-raw-file',
      kind: 'file',
      config: { format: 'raw', resourceIds: [requireRawResource().id] },
      accessToken: 'raw-access-secret',
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  rawFileAggregateId = aggregate.data.data.aggregate.id;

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
  const list1 = await api(`/api/v1/resources/${requireRawResource().id}/versions`);
  assert.equal(list1.response.status, 200, list1.text);
  assert.equal(list1.response.headers.get('cache-control'), 'no-store');
  const rawVersions = {
    total: list1.data.pagination.total,
    page: list1.data.pagination.page,
    pageSize: list1.data.pagination.pageSize,
    currentVersionNo: list1.data.meta.currentVersionNo,
    items: list1.data.data,
  };
  assert.equal(rawVersions.total, 1);
  assert.equal(rawVersions.page, 1);
  assert.equal(rawVersions.pageSize, 50);
  assert.equal(rawVersions.currentVersionNo, 1);
  assert.equal(rawVersions.items[0].source, 'manual');
  assert.equal(rawVersions.items[0].actor, 'admin'); // 3.0 资源版本 actor 由服务端固定 admin
  assert.equal(rawVersions.items[0].summary.mode, 'initial');
  assert.equal(rawVersions.items[0].aiFlags, null);
  const v1 = rawVersions.items[0];
  assert.equal(list1.text.includes('alpha'), false);
  assert.equal(list1.text.includes('payloadEncrypted'), false);
  return v1;
}

async function assertRawVersionUnchangedSave() {
  // 相同内容保存：不生成版本；新契约不接受 origin，来源只能由服务端判定。
  const same = await api(`/api/v1/resources/${requireRawResource().id}`, {
    method: 'PUT',
    body: { content: 'alpha\nbeta\n' },
  });
  assert.equal(same.response.status, 200, same.text);
  const listSame = await api(`/api/v1/resources/${requireRawResource().id}/versions`);
  assert.equal(listSame.data.pagination.total, 1);
  assert.equal(listSame.data.data[0].source, 'manual');
  return same;
}

async function assertRawVersionChangedSave(same: unknown, etag1: string) {
  const changed = await api(`/api/v1/resources/${requireRawResource().id}`, {
    method: 'PUT',
    body: { content: 'alpha\nGamma\n' },
  });
  assert.equal(changed.response.status, 200, changed.text);
  assert.deepEqual(changed.data.data.warnings, []);
  const list2 = await api(`/api/v1/resources/${requireRawResource().id}/versions`);
  assert.equal(list2.data.pagination.total, 2);
  assert.equal(list2.data.meta.currentVersionNo, 2);
  assert.equal(list2.data.data[0].source, 'manual');
  const v2 = list2.data.data[0];
  const secondPublic = await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`);
  assert.equal(secondPublic.text, 'alpha\nGamma\n');
  const etag2 = secondPublic.response.headers.get('etag');
  assert.notEqual(etag2, etag1);
  assert.ok(etag2);
  // 未变化时 ETag/304 仍按现有公开契约工作。
  const notModified = await fetch(`${base}${RAW_FILE_PATH}?token=raw-access-secret`, {
    headers: { 'if-none-match': etag2 },
  });
  assert.equal(notModified.status, 304);
  return { changed, v2 };
}

async function assertRawVersionDiff(v1: VersionRef, v2: VersionRef) {
  const diff = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/diff?from=${v1.id}&to=${v2.id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  assert.equal(diff.data.data.identical, false);
  assert.deepEqual(diff.data.data.fields, []);
  assert.ok(
    diff.data.data.lines.some(
      (line: { type: string; text: string }) => line.type === 'del' && line.text === 'beta',
    ),
  );
  assert.ok(
    diff.data.data.lines.some(
      (line: { type: string; text: string }) => line.type === 'add' && line.text === 'Gamma',
    ),
  );
  assert.ok(diff.data.data.counts.addedLines + diff.data.data.counts.removedLines > 0);
  assert.equal(diff.response.headers.get('cache-control'), 'no-store');

  const reverse = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/diff?from=${v2.id}&to=${v1.id}`,
  );
  assert.equal(reverse.response.status, 422);
  assert.equal(reverse.data.error.code, 'invalid_range');

  const crossDiff = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/diff?from=${v1.id}&to=999999`,
  );
  assert.equal(crossDiff.response.status, 404);
  assert.equal(crossDiff.data.error.code, 'not_found');
}

async function assertRawVersionRestoreFlow(v1: VersionRef, changed: ApiResult) {
  const conflict = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/${v1.id}/actions/restore`,
    {
      method: 'POST',
      headers: { 'if-match': `"rev-${requireRawResource().revision}"` },
    },
  );
  assert.equal(conflict.response.status, 412);
  assert.equal(conflict.data.error.code, 'precondition_failed');

  const current = changed.data.data.resource;
  const restored = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/${v1.id}/actions/restore`,
    {
      method: 'POST',
      body: { revision: current.revision },
    },
  );
  assert.equal(restored.response.status, 200, restored.text);
  assert.deepEqual(Object.keys(restored.data.data).sort(), [
    'resourceId',
    'revision',
    'updatedAt',
    'version',
    'warnings',
  ]);
  assert.deepEqual(restored.data.data.warnings, []);
  assert.equal(restored.data.data.version.source, 'restore');
  assert.equal(restored.data.data.version.restoredFromVersionNo, 1);
  assert.equal(restored.data.data.version.isCurrent, true);
  assert.equal(restored.text.includes('alpha'), false);
  assert.equal(restored.text.includes('sourceUrl'), false);
  assert.equal(restored.text.includes('accessToken'), false);
  assert.equal(restored.response.headers.get('cache-control'), 'no-store');
  return restored;
}

async function assertRawVersionRestoredPublicAndNoChange(
  v1: VersionRef,
  restored: ApiResult,
  etag1: string,
) {
  const restoredPublic = await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`);
  assert.equal(restoredPublic.text, 'alpha\nbeta\n');
  assert.equal(restoredPublic.response.headers.get('etag'), etag1);
  const stillProtected = await publicGet(RAW_FILE_PATH);
  assert.equal(stillProtected.response.status, 404);

  const noChange = await api(
    `/api/v1/resources/${requireRawResource().id}/versions/${v1.id}/actions/restore`,
    {
      method: 'POST',
      body: { revision: restored.data.revision },
    },
  );
  assert.equal(noChange.response.status, 409);
  assert.equal(noChange.data.error.code, 'no_change');
}

async function assertRawVersionFinalListAndDelete() {
  const list3 = await api(`/api/v1/resources/${requireRawResource().id}/versions`);
  assert.equal(list3.data.pagination.total, 3);
  assert.equal(list3.data.meta.currentVersionNo, 3);
  assert.equal(list3.data.data[0].restoredFromVersionNo, 1);
  assert.equal(
    list3.data.data.find((item: { versionNo: number }) => item.versionNo === 1).isCurrent,
    false,
  );

  // 删除资源级联删除版本；删除后版本接口 404、公开链接 404。
  const deleted = await api(`/api/v1/resources/${requireRawResource().id}`, { method: 'DELETE' });
  assert.equal(deleted.response.status, 204, deleted.text);
  const afterDelete = await api(`/api/v1/resources/${requireRawResource().id}/versions`);
  assert.equal(afterDelete.response.status, 404);
  // 旧资源直链 404；资源删除后 file 聚合全部成员不可用 → 502（聚合本身仍存在）。
  assert.equal((await publicGet('/raw/api-raw.txt?token=raw-access-secret')).response.status, 404);
  assert.equal(
    (await publicGet(`${RAW_FILE_PATH}.txt?token=raw-access-secret`)).response.status,
    404,
    '聚合旧 .txt 后缀即使存在也 404',
  );
  assert.equal((await publicGet(`${RAW_FILE_PATH}?token=raw-access-secret`)).response.status, 502);
  assert.equal((await publicGet(RAW_FILE_PATH)).response.status, 404);
  const aggregate = await api(`/api/v1/aggregates/${rawFileAggregateId}`);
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
  const created = await api('/api/v1/resources', {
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
  syncResource = created.data.data.resource;
  const first = await api(`/api/v1/resources/${requireSyncResource().id}/versions`);
  assert.equal(first.data.pagination.total, 1);
  assert.equal(first.data.data[0].source, 'manual');
}

async function assertSyncConflictNoVersion() {
  // revision 冲突在拉取来源前返回，不产生版本。
  const conflict = await api(`/api/v1/resources/${requireSyncResource().id}/actions/sync`, {
    method: 'POST',
    headers: { 'if-match': '"rev-999"' },
  });
  assert.equal(conflict.response.status, 412, conflict.text);
  assert.equal(conflict.data.error.code, 'precondition_failed');
  assert.equal(
    (await api(`/api/v1/resources/${requireSyncResource().id}/versions`)).data.pagination.total,
    1,
  );
}

async function assertSyncNoSourceRejected() {
  const noSource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'API 无来源资源',
      slug: 'api-no-source',
      kind: 'raw',
      content: 'plain\n',
    },
  });
  assert.equal(noSource.response.status, 201, noSource.text);
  const noSourceSync = await api(
    `/api/v1/resources/${noSource.data.data.resource.id}/actions/sync`,
    { method: 'POST' },
  );
  assert.equal(noSourceSync.response.status, 409, noSourceSync.text);
  assert.equal(noSourceSync.data.error.code, 'resource_no_source');
  assert.equal(
    (await api(`/api/v1/resources/${noSource.data.data.resource.id}/versions`)).data.pagination
      .total,
    1,
  );
}

async function assertSyncMissingResourceAndUnauthRejected() {
  const missing = await api('/api/v1/resources/999999/actions/sync', { method: 'POST' });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.data.error.code, 'not_found');

  const unauth = await api(`/api/v1/resources/${requireSyncResource().id}/actions/sync`, {
    method: 'POST',
    auth: false,
  });
  assert.equal(unauth.response.status, 401);
}

async function assertSyncForgedOriginStaysManual() {
  // 3.0 资源更新不接受 origin：客户端无法伪造 sync/restore 来源。
  const forged = await api(`/api/v1/resources/${requireSyncResource().id}`, {
    method: 'PUT',
    body: { origin: 'sync', content: 'manual-v2\n' },
  });
  assert.equal(forged.response.status, 422, forged.text);
  assert.ok(
    forged.data.error.fieldErrors.some((entry: { path: string }) => entry.path === 'body.origin'),
    forged.text,
  );
  const list2 = await api(`/api/v1/resources/${requireSyncResource().id}/versions`);
  assert.equal(list2.data.pagination.total, 1, '拒绝伪造来源不产生版本');

  const manual = await api(`/api/v1/resources/${requireSyncResource().id}`, {
    method: 'PUT',
    body: { content: 'manual-v2\n' },
  });
  assert.equal(manual.response.status, 200, manual.text);
  const list3 = await api(`/api/v1/resources/${requireSyncResource().id}/versions`);
  assert.equal(list3.data.pagination.total, 2);
  assert.equal(list3.data.data[0].source, 'manual');
}

test('AC-D6-02/03 AI 创建/保存来源与 aiFlags，列表不含密钥', async () => {
  await runAiOriginVersionTest();
});

async function runAiOriginVersionTest() {
  await createAiResourceFixture();
  const { list2 } = await assertAiOriginSaveStampedAi();
  const list3 = await assertNonAiOriginSaveStaysManual();
  await assertAiOriginDiff(list2, list3);
}

async function createAiResourceFixture() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'API AI 模型',
      slug: 'api-ai',
      kind: 'ai_model',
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
  aiResource = created.data.data.resource;
  const list1 = await api(`/api/v1/resources/${requireAiResource().id}/versions`);
  assert.equal(list1.data.pagination.total, 1);
  assert.equal(list1.data.data[0].source, 'manual');
  assert.deepEqual(list1.data.data[0].aiFlags, { allowPrivate: false, requiresAuth: true });
  assert.equal(list1.text.includes('sk-api-secret-key'), false);
  assert.equal(list1.text.includes('x-api-key'), false);
}

async function assertAiOriginSaveStampedAi() {
  // AI 面板直接保存：新契约不接受 origin，来源按 manual；只改模型名，不提交 Key。
  const saved = await api(`/api/v1/resources/${requireAiResource().id}`, {
    method: 'PUT',
    body: { ai: { model: 'gpt-4.1' } },
  });
  assert.equal(saved.response.status, 200, saved.text);
  const list2 = await api(`/api/v1/resources/${requireAiResource().id}/versions`);
  assert.equal(list2.data.pagination.total, 2);
  assert.equal(list2.data.data[0].source, 'manual');
  assert.equal(list2.data.meta.currentVersionNo, 2);
  assert.equal(list2.text.includes('sk-api-secret-key'), false);
  return { saved, list2 };
}

async function assertNonAiOriginSaveStaysManual() {
  // 再次保存仍按 manual。
  const manual = await api(`/api/v1/resources/${requireAiResource().id}`, {
    method: 'PUT',
    body: { ai: { model: 'gpt-4.2' } },
  });
  assert.equal(manual.response.status, 200, manual.text);
  const list3 = await api(`/api/v1/resources/${requireAiResource().id}/versions`);
  assert.equal(list3.data.pagination.total, 3);
  assert.equal(list3.data.data[0].source, 'manual');
  return list3;
}

async function assertAiOriginDiff(list2: ApiResult, list3: ApiResult) {
  const diff = await api(
    `/api/v1/resources/${requireAiResource().id}/versions/diff?from=${list2.data.data[1].id}&to=${list3.data.data[0].id}`,
  );
  assert.equal(diff.response.status, 200, diff.text);
  // 2026-11-26 契约：model 是上游名、mappings 是对外名；旧客户端只提交 model 时
  // 映射默认同名，因此兼容镜像 model 与模型列表都变化，不再抑制改名 diff。
  assert.deepEqual(
    diff.data.data.fields.map((field: { key: string }) => field.key),
    ['model', 'models'],
  );
  const modelsField = diff.data.data.fields.find(
    (field: { key: string }) => field.key === 'models',
  );
  assert.equal(modelsField.oldValue, '1 个：gpt-4o → gpt-4o');
  assert.equal(modelsField.newValue, '1 个：gpt-4.2 → gpt-4.2');
  assert.deepEqual(diff.data.data.lines, []);
  assert.equal(diff.data.data.redaction.applied, false);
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
  const versionsBefore = await api(`/api/v1/resources/${requireSyncResource().id}/versions`);
  try {
    const before = await api(`/api/v1/resources/${requireSyncResource().id}`);
    const saved = await api(`/api/v1/resources/${requireSyncResource().id}`, {
      method: 'PUT',
      body: {
        revision: before.data.data.revision,
        content: 'warning-save\n',
      },
    });
    assert.equal(saved.response.status, 200, saved.text);
    assert.ok(saved.data.data.warnings.includes('本次保存未生成版本'), saved.text);
    assert.equal(saved.data.data.resource.content, 'warning-save\n');
    const versionsAfter = await api(`/api/v1/resources/${requireSyncResource().id}/versions`);
    assert.equal(versionsAfter.data.pagination.total, versionsBefore.data.pagination.total);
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
  function bookContent(version: number) {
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

async function createUserInfoResourceFixture(
  bookContent: (version: number) => string,
  allSecrets: string[],
) {
  const created = await api('/api/v1/resources', {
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
  const resourceId = created.data.data.resource.id;
  const updated = await api(`/api/v1/resources/${resourceId}`, {
    method: 'PUT',
    body: { content: bookContent(2), revision: created.data.data.resource.revision },
  });
  assert.equal(updated.response.status, 200, updated.text);

  const list = await api(`/api/v1/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(list.response.status, 200, list.text);
  for (const secret of allSecrets) {
    assert.equal(list.text.includes(secret), false, `列表原始响应泄漏 ${secret}`);
  }
  const v1 = list.data.data.find((item: { versionNo: number }) => item.versionNo === 1);
  const v2 = list.data.data.find((item: { versionNo: number }) => item.versionNo === 2);
  assert.ok(v1 && v2);
  return { resourceId, updated, v1, v2 };
}

async function assertUserInfoDiffRedacted(
  resourceId: number,
  v1: VersionRef,
  v2: VersionRef,
  allSecrets: string[],
) {
  const diff = await api(`/api/v1/resources/${resourceId}/versions/diff?from=${v1.id}&to=${v2.id}`);
  assert.equal(diff.response.status, 200, diff.text);
  for (const secret of allSecrets) {
    assert.equal(diff.text.includes(secret), false, `diff 原始响应泄漏 ${secret}`);
  }
  assert.ok(diff.text.includes('https://••••@example.com/api?token=••••&api_key=••••'), diff.text);
  assert.ok(diff.text.includes('https://••••@second.example.com/feed?key=••••'), diff.text);
}

async function assertUserInfoRestoreConflictRedacted(
  resourceId: number,
  v1: VersionRef,
  updated: ApiResult,
  allSecrets: string[],
) {
  // 恢复错误响应也不能带出 JSON 值内的 URL userinfo/查询参数。
  const stale = await api(`/api/v1/resources/${resourceId}/versions/${v1.id}/actions/restore`, {
    method: 'POST',
    headers: { 'if-match': '"rev-1"' },
  });
  assert.equal(stale.response.status, 412, stale.text);
  assert.equal(stale.data.error.code, 'precondition_failed');
  for (const secret of allSecrets) {
    assert.equal(stale.text.includes(secret), false, `409 恢复错误响应泄漏 ${secret}`);
  }
}

async function assertUserInfoRestoreMissingRedacted(
  resourceId: number,
  updated: ApiResult,
  allSecrets: string[],
) {
  const missing = await api(`/api/v1/resources/${resourceId}/versions/999999/actions/restore`, {
    method: 'POST',
    body: { revision: updated.data.data.resource.revision },
  });
  assert.equal(missing.response.status, 404, missing.text);
  assert.equal(missing.data.error.code, 'version_not_found');
  for (const secret of allSecrets) {
    assert.equal(missing.text.includes(secret), false, `404 恢复错误响应泄漏 ${secret}`);
  }
}

async function assertUserInfoCorruptPayloadRedacted(
  resourceId: number,
  v1: VersionRef,
  updated: ApiResult,
  allSecrets: string[],
) {
  // 密文损坏：422 响应同样不得回显 payload 中的 URL。
  const conn = new Database(dbPath);
  conn
    .prepare('UPDATE resource_versions SET payload_encrypted = ? WHERE id = ?')
    .run('broken', v1.id);
  conn.close();
  const corrupt = await api(`/api/v1/resources/${resourceId}/versions/${v1.id}/actions/restore`, {
    method: 'POST',
    body: { revision: updated.data.data.resource.revision },
  });
  assert.equal(corrupt.response.status, 422, corrupt.text);
  assert.equal(corrupt.data.error.code, 'payload_invalid');
  for (const secret of allSecrets) {
    assert.equal(corrupt.text.includes(secret), false, `422 恢复错误响应泄漏 ${secret}`);
  }
}

test('AC-D6-06 非数字资源/版本 ID 返回 422，数字不存在仍 404', async () => {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: { name: 'API ID 校验资源', slug: 'api-id-check', kind: 'raw', content: 'ids\n' },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.data.resource.id;
  const revision = created.data.data.resource.revision;

  const invalidCases = [
    ['GET', '/api/v1/resources/abc/versions', undefined],
    ['GET', '/api/v1/resources/abc/versions/diff?from=1&to=2', undefined],
    ['POST', '/api/v1/resources/abc/versions/1/actions/restore', { revision }],
    ['POST', `/api/v1/resources/${resourceId}/versions/abc/actions/restore`, { revision }],
    ['POST', `/api/v1/resources/${resourceId}/versions/1.5/actions/restore`, { revision }],
  ] as Array<[string, string, Record<string, unknown> | undefined]>;
  for (const [method, pathname, body] of invalidCases) {
    const result = await api(pathname, { method, body });
    assert.equal(result.response.status, 422, `${method} ${pathname}: ${result.text}`);
    assert.equal(result.data.error.code, 'validation_failed', `${method} ${pathname}`);
  }

  const missingResource = await api('/api/v1/resources/999999/versions');
  assert.equal(missingResource.response.status, 404);
  assert.equal(missingResource.data.error.code, 'resource_not_found');
  const missingDiff = await api(`/api/v1/resources/${resourceId}/versions/diff?from=1&to=999999`);
  assert.equal(missingDiff.response.status, 404);
  assert.equal(missingDiff.data.error.code, 'not_found');
  const missingRestore = await api(
    `/api/v1/resources/${resourceId}/versions/999999/actions/restore`,
    {
      method: 'POST',
      body: { revision },
    },
  );
  assert.equal(missingRestore.response.status, 404);
  assert.equal(missingRestore.data.error.code, 'version_not_found');
});

test('AC-D6-01 版本写入失败后内容回退仍生成新版本；无变化/纯元数据不重复', async () => {
  await runRevertedContentVersionTest();
});

async function runRevertedContentVersionTest() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: { name: 'API 回退资源', slug: 'api-revert', kind: 'raw', content: 'revert-a\n' },
  });
  assert.equal(created.response.status, 201, created.text);
  const resourceId = created.data.data.resource.id;
  const revision = created.data.data.resource.revision;

  const afterFailedSave = await assertFailedVersionSaveKeepsContent(resourceId, revision);
  const afterSameB = await assertUnchangedResaveNoDuplicate(resourceId, afterFailedSave);
  const afterReverted = await assertRevertedContentCreatesVersion(resourceId, afterSameB);
  await assertMetadataOnlyRenameNoVersion(resourceId, afterReverted);
}

async function assertFailedVersionSaveKeepsContent(resourceId: number, revision: number) {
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
    savedB = await api(`/api/v1/resources/${resourceId}`, {
      method: 'PUT',
      body: { revision, content: 'revert-b\n' },
    });
    assert.equal(savedB.response.status, 200, savedB.text);
    assert.ok(savedB.data.data.warnings.includes('本次保存未生成版本'), savedB.text);
    assert.equal(savedB.data.data.resource.content, 'revert-b\n');
  } finally {
    const drop = new Database(dbPath);
    drop.exec('DROP TRIGGER IF EXISTS fail_api_revert_insert');
    drop.close();
  }
  const afterRevision = savedB.data.data.resource.revision;
  assert.equal((await api(`/api/v1/resources/${resourceId}/versions`)).data.pagination.total, 1);
  return afterRevision;
}

async function assertUnchangedResaveNoDuplicate(resourceId: number, revision: number) {
  // B 未变化地再次保存：不生成重复版本。
  const sameB = await api(`/api/v1/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, content: 'revert-b\n' },
  });
  assert.equal(sameB.response.status, 200, sameB.text);
  assert.deepEqual(sameB.data.data.warnings, []);
  const afterRevision = sameB.data.data.resource.revision;
  assert.equal((await api(`/api/v1/resources/${resourceId}/versions`)).data.pagination.total, 1);
  return afterRevision;
}

async function assertRevertedContentCreatesVersion(resourceId: number, revision: number) {
  // 回退到 A：与更新前 B 比较属于真实内容变化，必须补记 v2。
  const reverted = await api(`/api/v1/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, content: 'revert-a\n' },
  });
  assert.equal(reverted.response.status, 200, reverted.text);
  const afterRevision = reverted.data.data.resource.revision;
  const list = await api(`/api/v1/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(list.data.pagination.total, 2);
  assert.equal(list.data.meta.currentVersionNo, 2);
  assert.equal(list.data.data[0].versionNo, 2);
  assert.equal(list.data.data[0].summary.mode, 'lines');
  return afterRevision;
}

async function assertMetadataOnlyRenameNoVersion(resourceId: number, revision: number) {
  // 仅元数据（名称）变化：版本化 payload 未变，不生成版本。
  const renamed = await api(`/api/v1/resources/${resourceId}`, {
    method: 'PUT',
    body: { revision, name: 'API 回退资源（重命名）', content: 'revert-a\n' },
  });
  assert.equal(renamed.response.status, 200, renamed.text);
  const listAfterRename = await api(`/api/v1/resources/${resourceId}/versions?pageSize=200`);
  assert.equal(listAfterRename.data.pagination.total, 2);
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
  const initial = await api('/api/v1/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.data.data.settings.versionRetentionCount, 50);
  assert.equal(initial.data.data.settings.versionRetentionDays, 180);
  const originalAiModel = initial.data.data.settings.aiModel;

  const invalid = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 9, aiModel: 'should-not-save' },
  });
  assert.equal(invalid.response.status, 422, invalid.text);
  assert.equal(invalid.data.error.code, 'validation_failed');
  assert.equal(invalid.data.error.fieldErrors[0].path, 'body.versionRetentionCount');
  const afterInvalid = await api('/api/v1/settings');
  assert.equal(afterInvalid.data.data.settings.versionRetentionCount, 50);
  assert.equal(afterInvalid.data.data.settings.aiModel, originalAiModel);

  const invalidDays = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionDays: 29 },
  });
  assert.equal(invalidDays.response.status, 422);
  assert.equal(invalidDays.data.error.fieldErrors[0].path, 'body.versionRetentionDays');
}

async function assertRetentionSettingUpdate() {
  const updated = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 20, versionRetentionDays: 30 },
  });
  assert.equal(updated.response.status, 200, updated.text);
  assert.equal(updated.data.data.settings.versionRetentionCount, 20);
  assert.equal(updated.data.data.settings.versionRetentionDays, 30);
  const partial = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 15 },
  });
  assert.equal(partial.response.status, 200, partial.text);
  assert.equal(partial.data.data.settings.versionRetentionCount, 15);
  assert.equal(partial.data.data.settings.versionRetentionDays, 30);
}

async function createRetentionResourceWithVersions() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'API 保留策略资源',
      slug: 'api-retention',
      kind: 'raw',
      content: 'content-1\n',
    },
  });
  assert.equal(created.response.status, 201, created.text);
  retentionResource = created.data.data.resource;
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'API 保留策略文件聚合',
      slug: 'api-retention-file',
      kind: 'file',
      config: { format: 'raw', resourceIds: [requireRetentionResource().id] },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  let revision = requireRetentionResource().revision;
  for (let i = 2; i <= 16; i += 1) {
    const save = await api(`/api/v1/resources/${requireRetentionResource().id}`, {
      method: 'PUT',
      body: { revision, content: `content-${i}\n` },
    });
    assert.equal(save.response.status, 200, save.text);
    revision = save.data.data.resource.revision;
  }
  const beforeCleanup = await api(
    `/api/v1/resources/${requireRetentionResource().id}/versions?pageSize=200`,
  );
  // 当前保留策略是 15，第 16 个版本创建时已自动清掉最旧一条。
  assert.equal(beforeCleanup.data.pagination.total, 15);
  assert.equal(beforeCleanup.data.data[0].versionNo, 16);
}

async function assertRetentionCleanupAfterLowering() {
  const lowered = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 10 },
  });
  assert.equal(lowered.response.status, 200, lowered.text);
  assert.equal(lowered.data.data.settings.versionRetentionCount, 10);
  // 3.0 保留策略在版本写入时执行修剪（设置变更本身不立刻清理）。
  const saved = await api(`/api/v1/resources/${requireRetentionResource().id}`, {
    method: 'PUT',
    body: { content: 'content-17\n' },
  });
  assert.equal(saved.response.status, 200, saved.text);
  const cleaned = await waitForTotal(requireRetentionResource().id, 10);
  assert.equal(cleaned.data.pagination.total, 10);
  assert.equal(cleaned.data.data[0].versionNo, 17);
  assert.equal(cleaned.data.meta.currentVersionNo, 17);
  assert.equal(
    cleaned.data.data.every((item: { versionNo: number }) => item.versionNo > 7),
    true,
  );
  const publicContent = await publicGet(RETENTION_FILE_PATH);
  assert.equal(publicContent.response.status, 200);
  assert.equal(publicContent.text, 'content-17\n');
}

async function assertRetentionDefaultsRestored() {
  const defaults = await api('/api/v1/settings', {
    method: 'PUT',
    body: { versionRetentionCount: 50, versionRetentionDays: 180 },
  });
  assert.equal(defaults.response.status, 200, defaults.text);
  assert.equal(defaults.data.data.settings.versionRetentionCount, 50);
  assert.equal(defaults.data.data.settings.versionRetentionDays, 180);
}

test('AC-D6-08 重复启动幂等，版本与保留设置保留', async () => {
  const aiBefore = await api(`/api/v1/resources/${requireAiResource().id}/versions`);
  assert.equal(aiBefore.response.status, 200, aiBefore.text);
  await stopServer();
  await startServer();
  await login();

  const aiAfter = await api(`/api/v1/resources/${requireAiResource().id}/versions`);
  assert.equal(aiAfter.response.status, 200, aiAfter.text);
  assert.equal(aiAfter.data.pagination.total, aiBefore.data.pagination.total);
  assert.equal(aiAfter.data.meta.currentVersionNo, aiBefore.data.meta.currentVersionNo);
  assert.deepEqual(
    aiAfter.data.data.map((item: { versionNo: number }) => item.versionNo),
    aiBefore.data.data.map((item: { versionNo: number }) => item.versionNo),
  );
  assert.deepEqual(aiAfter.data.data[0].aiFlags, { allowPrivate: false, requiresAuth: true });

  const settings = await api('/api/v1/settings');
  assert.equal(settings.data.data.settings.versionRetentionCount, 50);
  assert.equal(settings.data.data.settings.versionRetentionDays, 180);

  // 重启后仍可正常生成新版本。
  const next = await api(`/api/v1/resources/${requireRetentionResource().id}`, {
    method: 'PUT',
    body: { content: 'after-restart\n' },
  });
  assert.equal(next.response.status, 200, next.text);
  const list = await api(
    `/api/v1/resources/${requireRetentionResource().id}/versions?pageSize=200`,
  );
  assert.equal(list.data.meta.currentVersionNo, 18);
  assert.equal(list.data.data[0].summary.mode, 'lines');
  const publicContent = await publicGet(RETENTION_FILE_PATH);
  assert.equal(publicContent.text, 'after-restart\n');
});
