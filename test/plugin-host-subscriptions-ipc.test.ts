import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import { hostCallTimeoutError } from '../src/modules/plugin-host/ipc-child-messages.js';
import { defaultTimeoutFor } from '../src/modules/plugin-host/ipc-child-utils.js';
import {
  HOST_API_CALL_TIMEOUT_MS,
  SUBSCRIPTIONS_READ_TIMEOUT_MS,
  SUBSCRIPTIONS_WRITE_TIMEOUT_MS,
} from '../src/modules/plugin-host/types.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const FULL_TOKENS = [
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.content.write',
  'storage.kv',
  'http.request',
  'log.write',
];

const OLD_TEN_TOKENS = [
  'config.read',
  'storage.kv',
  'http.request',
  'subscriptions.read',
  'subscriptions.write',
  'aggregates.read',
  'aggregates.write',
  'resources.read',
  'notifications.emit',
  'log.write',
];

async function waitPluginOut(ctx: HostCtx, id: string, timeoutMs = 20_000): Promise<JsonRecord> {
  const file = path.join(ctx.dataDir, 'plugins-data', id, 'out.json');
  await ctx.waitFor(() => fs.existsSync(file), { timeoutMs });
  for (let i = 0; i < 50; i += 1) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (text.endsWith('}')) return JSON.parse(text) as JsonRecord;
    } catch {
      /* 写入中 */
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('插件输出读取失败');
}

function scanDirBytes(dir: string, needle: string): boolean {
  if (!fs.existsSync(dir)) return false;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (scanDirBytes(full, needle)) return true;
    } else if (entry.isFile() && fs.readFileSync(full).includes(Buffer.from(needle))) {
      return true;
    }
  }
  return false;
}

const BIG_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const out = {};
  const sentinel = 'SECRET-IPC-CONTENT-SENTINEL';
  let big = sentinel + 'a'.repeat(4 * 1024 * 1024 - sentinel.length);
  const created = await tr(() => host.subscriptions.create({
    name: 'zz-ipc-big', source: 'local', content: big, displayName: '大订阅',
  }));
  out.created = created;
  if (created.ok) {
    const id = created.value.id;
    out.keys = Object.keys(created.value).sort();
    out.meta = await tr(() => host.subscriptions.get(id));
    const over = await tr(() => host.subscriptions.create({
      name: 'zz-ipc-over', source: 'local', content: big + 'x',
    }));
    out.over = over;
    const overBytes = await tr(() => host.subscriptions.create({
      name: 'zz-ipc-over-bytes', source: 'local', content: 'a'.repeat(4 * 1024 * 1024 - 1) + '中',
    }));
    out.overBytes = overBytes;
    big = '';
    const escaped = String.fromCharCode(92).repeat(4 * 1024 * 1024);
    const updated = await tr(() => host.subscriptions.update(
      id, { content: escaped }, created.value.revision,
    ));
    out.updated = updated;
    out.after = await tr(() => host.subscriptions.get(id));
  }
  out.kvBig = await tr(() => host.storage.kv.set('big', 'x'.repeat(1024 * 1024 + 100)));
  out.logBig = await tr(() => host.log.write({ level: 'info', message: 'x'.repeat(1024 * 1024 + 100) }));
  out.httpBig = await tr(() => host.http.request({ url: 'https://example.test/', body: 'x'.repeat(1024 * 1024 + 100) }));
  const conc = await Promise.all(
    Array.from({ length: 8 }, (_, i) => tr(() => host.storage.kv.set('k' + i, i))),
  );
  out.concOk = conc.every((item) => item.ok);
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

function assertBigIpcOut(out: JsonRecord): void {
  assert.equal(out.created.ok, true, JSON.stringify(out.created));
  assert.equal(out.created.value.name, 'zz-ipc-big');
  assert.equal(out.created.value.content, undefined);
  assert.equal(out.keys.length, 15);
  assert.equal(out.keys.includes('content'), false);
  assert.equal(out.meta.ok, true);
  assert.equal(out.meta.value.id, out.created.value.id);
  assert.equal(out.over.ok, false);
  assert.equal(out.over.code, 'invalid_params');
  assert.equal(out.overBytes.ok, false);
  assert.equal(out.overBytes.code, 'invalid_params');
  assert.equal(out.updated.ok, true, JSON.stringify(out.updated));
  assert.equal(out.updated.value.revision !== out.created.value.revision, true);
  assert.equal(out.after.ok, true);
  assert.equal(out.after.value.revision, out.updated.value.revision);
  for (const key of ['kvBig', 'logBig', 'httpBig']) {
    assert.equal(out[key].ok, false, key);
    assert.equal(out[key].code, 'invalid_params', key);
  }
  assert.equal(out.concOk, true);
}

function assertBigIpcStorageAndAudit(
  ctx: HostCtx,
  stub: Awaited<ReturnType<typeof startSubstoreStub>>,
  out: JsonRecord,
): void {
  assert.equal(stub.state.subscriptions.length, 1);
  const stored = stub.state.subscriptions[0] as JsonRecord;
  assert.equal(stored.name, 'zz-ipc-big');
  assert.equal(String(stored.content).length, 4 * 1024 * 1024);
  assert.equal(String(stored.content).charCodeAt(0), 92, '最坏 JSON 转义内容写入成功');
  const outFile = path.join(ctx.dataDir, 'plugins-data', 'zz-ipc-big-plugin', 'out.json');
  assert.equal(fs.readFileSync(outFile, 'utf8').includes('SECRET-IPC-CONTENT-SENTINEL'), false);
  assert.equal(
    scanDirBytes(path.join(ctx.dataDir, 'plugins-data', 'zz-ipc-big-plugin'), 'SECRET-IPC-CONTENT'),
    false,
  );
  const auditRows = ctx.db
    .prepare('SELECT detail FROM audit_logs')
    .all()
    .map((row) => String((row as { detail?: unknown }).detail || ''));
  const auditText = auditRows.join('\n');
  assert.equal(auditText.includes('SECRET-IPC-CONTENT'), false);
  assert.equal(auditText.includes('\\\\'.repeat(16)), false);
  const okAudits = ctx.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  assert.ok(
    okAudits.some(
      (detail) =>
        detail.method === 'subscriptions.create' &&
        detail.result === 'ok' &&
        detail.capability === 'subscriptions.content.write' &&
        detail.targetId === out.created.value.id &&
        detail.revision === out.created.value.revision,
    ),
  );
  assert.ok(
    okAudits.some(
      (detail) =>
        detail.method === 'subscriptions.update' &&
        detail.result === 'ok' &&
        detail.targetId === out.created.value.id &&
        detail.revision === out.updated.value.revision,
    ),
  );
  assert.ok(
    okAudits.some(
      (detail) => detail.result === 'failed' && detail.errorCategory === 'invalid_params',
    ),
  );
}

test('T2 IPC：4 MiB content/转义膨胀端到端、4 MiB+1 拒绝、其他 API 1 MiB/并发 8 与审计脱敏', async (t) => {
  const stub = await startSubstoreStub();
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  const manifest = baseManifest({
    id: 'zz-ipc-big-plugin',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: FULL_TOKENS as never },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: BIG_ENTRY })));
  assert.equal(res.statusCode, 201, res.payload);
  const out = await waitPluginOut(ctx, 'zz-ipc-big-plugin');
  assertBigIpcOut(out);
  assertBigIpcStorageAndAudit(ctx, stub, out);
});

const OLD_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const out = {};
  const listed = await tr(() => host.subscriptions.list());
  out.list = listed;
  if (listed.ok && listed.value.items.length) {
    const item = listed.value.items[0];
    out.get = await tr(() => host.subscriptions.get(item.id));
    out.contentWrite = await tr(() => host.subscriptions.update(
      item.id, { content: 'not allowed' }, item.revision,
    ));
    out.metaWrite = await tr(() => host.subscriptions.update(
      item.id, { displayName: 'OldMeta' }, item.revision,
    ));
    out.trigger = await tr(() => host.subscriptions.triggerSync(item.id));
    const meta = out.metaWrite.ok ? out.metaWrite.value : null;
    if (meta) {
      out.afterMeta = await tr(() => host.subscriptions.get(item.id));
    }
  }
  out.createContent = await tr(() => host.subscriptions.create({
    name: 'zz-old-create', source: 'local', content: 'x',
  }));
  out.createMetaOnly = await tr(() => host.subscriptions.create({ name: 'zz-old-meta-only' }));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

test('T2 旧 10-token manifest 兼容：加载/运行、内容写被拒、元数据/刷新可用、权限与错误码安全透传', async (t) => {
  const stub = await startSubstoreStub({
    subscriptions: [
      {
        name: 'zz-old',
        source: 'remote',
        url: 'https://old.example.test/sub',
        displayName: 'Old',
      },
    ],
  });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  const manifest = baseManifest({
    id: 'zz-ipc-old-manifest',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: OLD_TEN_TOKENS as never },
  });
  const installed = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest, entry: OLD_ENTRY })),
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  const out = await waitPluginOut(ctx, 'zz-ipc-old-manifest');
  assert.equal(out.list.ok, true);
  assert.equal(out.list.value.items.length, 1);
  assert.equal(out.list.value.items[0].updatedAt, null);
  assert.equal(out.get.ok, true);
  assert.equal(out.contentWrite.ok, false);
  assert.equal(out.contentWrite.code, 'permission_denied');
  assert.equal(out.metaWrite.ok, true, JSON.stringify(out.metaWrite));
  assert.equal(out.metaWrite.value.displayName, 'OldMeta');
  assert.equal(out.trigger.ok, true);
  assert.deepEqual(out.trigger.value, {
    ok: true,
    id: out.list.value.items[0].id,
    synced: true,
  });
  assert.equal(out.createContent.ok, false);
  assert.equal(out.createContent.code, 'permission_denied');
  assert.equal(out.createMetaOnly.ok, false);
  assert.equal(out.createMetaOnly.code, 'invalid_params');
  const denied = ctx.audit('plugin_host.api_denied').map((row) => row.detail as JsonRecord);
  assert.ok(
    denied.some(
      (detail) => detail.method === 'subscriptions.update' && detail.reason === 'permission_denied',
    ),
  );
  assert.ok(
    denied.some(
      (detail) => detail.method === 'subscriptions.create' && detail.reason === 'permission_denied',
    ),
  );
  assert.equal(JSON.stringify(denied).includes('SECRET'), false);
});

const ENGINE_ERROR_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const out = {};
  out.list = await tr(() => host.subscriptions.list());
  out.get = await tr(() => host.subscriptions.get('sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'));
  out.update = await tr(() => host.subscriptions.update(
    'sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { displayName: 'x' }, 'rev_x',
  ));
  out.del = await tr(() => host.subscriptions.delete(
    'sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'rev_x',
  ));
  out.trigger = await tr(() => host.subscriptions.triggerSync(
    'sub_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

function assertEngineErrorPassthrough(out: JsonRecord): void {
  for (const key of ['list', 'get', 'update', 'del', 'trigger']) {
    assert.equal(out[key].ok, false, key);
    assert.equal(out[key].code, 'engine_unavailable', `${key}: ${JSON.stringify(out[key])}`);
    assert.equal(String(out[key].message).includes('ENGINE-IPC-SENTINEL'), false);
  }
}

test('T2 子进程错误类别安全透传：engine_unavailable 不落 internal', async (t) => {
  const stub = await startSubstoreStub();
  t.after(() => stub.close());
  stub.setBehavior({
    kind: 'http-error',
    method: 'GET',
    pathPrefix: '/api/subs',
    status: 500,
    message: 'ENGINE-IPC-SENTINEL',
  });
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  const manifest = baseManifest({
    id: 'zz-ipc-engine-err',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: FULL_TOKENS as never },
  });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: ENGINE_ERROR_ENTRY }))))
      .statusCode,
    201,
  );
  const out = await waitPluginOut(ctx, 'zz-ipc-engine-err');
  assertEngineErrorPassthrough(out);
});

function assertTimeoutOutcome(ctx2: HostCtx, out2: JsonRecord, displayName: unknown): void {
  assert.equal(out2.list.ok, true);
  assert.equal(out2.update.ok, false);
  assert.equal(out2.update.code, 'engine_unavailable');
  assert.equal(out2.update.message, '订阅引擎不可用');
  assert.equal(out2.after.ok, true);
  assert.equal(out2.after.value.displayName, '');
  assert.equal(displayName, undefined);
  const writes = ctx2.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  const failure = writes.find((detail) => detail.method === 'subscriptions.update');
  assert.equal(failure?.result, 'failed');
  assert.equal(failure?.errorCategory, 'engine_unavailable');
  assert.equal(
    writes.some((detail) => detail.method === 'subscriptions.update' && detail.result === 'ok'),
    false,
  );
}

test('T2 注入短超时无成功返回：engine_unavailable + 失败审计 + 引擎无迟到修改', async (t) => {
  const stub2 = await startSubstoreStub({
    subscriptions: [{ name: 'zz-slow', source: 'remote', url: 'https://slow.example.test/sub' }],
  });
  t.after(() => stub2.close());
  stub2.setBehavior({
    kind: 'delay',
    method: 'PATCH',
    pathPrefix: '/api/sub/',
    delayMs: 300,
  });
  const ctx2 = await createPluginHostContext(t, {
    substoreBaseUrl: stub2.origin,
    timings: { subscriptionWriteTimeoutMs: 120 },
  });
  const manifest2 = baseManifest({
    id: 'zz-ipc-timeout',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: FULL_TOKENS as never },
  });
  const started = Date.now();
  assert.equal(
    (
      await installUpload(
        ctx2,
        filesToZip(pluginFiles({ manifest: manifest2, entry: TIMEOUT_ENTRY })),
      )
    ).statusCode,
    201,
  );
  const out2 = await waitPluginOut(ctx2, 'zz-ipc-timeout');
  assert.ok(Date.now() - started < 5000);
  assertTimeoutOutcome(ctx2, out2, stub2.state.subscriptions[0].displayName);
});

const TIMEOUT_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const out = {};
  const listed = await tr(() => host.subscriptions.list());
  out.list = listed;
  const item = listed.ok ? listed.value.items[0] : null;
  out.update = await tr(() => host.subscriptions.update(
    item.id, { displayName: 'TooSlow' }, item.revision,
  ));
  out.after = await tr(() => host.subscriptions.get(item.id));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

const LARGE_CONCURRENCY_ENTRY = `import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const big = 'b'.repeat(1024 * 1024 + 50);
  const results = await Promise.all(
    [1, 2, 3].map((index) => tr(() => host.subscriptions.create({
      name: 'zz-ipc-conc-' + index, source: 'local', content: big,
    }))),
  );
  const after = await tr(() => host.subscriptions.create({
    name: 'zz-ipc-conc-after', source: 'local', content: 'small',
  }));
  const out = {
    results: results.map((item) => ({
      ok: item.ok,
      code: item.ok ? '' : item.code,
      id: item.ok ? item.value.id : '',
    })),
    after: { ok: after.ok, code: after.ok ? '' : after.code },
  };
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

test('T2 大型订阅写请求并发有界（在途 ≤2）：第 3 个快速拒绝且其他方法可用', async (t) => {
  const stub = await startSubstoreStub();
  t.after(() => stub.close());
  stub.setBehavior({
    kind: 'delay',
    method: 'POST',
    pathPrefix: '/api/subs',
    delayMs: 150,
  });
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  const manifest = baseManifest({
    id: 'zz-ipc-conc',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: FULL_TOKENS as never },
  });
  assert.equal(
    (
      await installUpload(
        ctx,
        filesToZip(pluginFiles({ manifest, entry: LARGE_CONCURRENCY_ENTRY })),
      )
    ).statusCode,
    201,
  );
  const out = await waitPluginOut(ctx, 'zz-ipc-conc');
  assert.equal(out.results.filter((item: JsonRecord) => item.ok).length, 2);
  const rejected = out.results.filter((item: JsonRecord) => !item.ok);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].code, 'rate_limited');
  assert.equal(out.after.ok, true);
  assert.equal(stub.state.subscriptions.length, 3);
});

async function installAndWait(ctx: HostCtx, pluginId: string, entry: string): Promise<JsonRecord> {
  const manifest = baseManifest({
    id: pluginId,
    permissions: { network: [], allowPrivateNetwork: false, hostApi: FULL_TOKENS as never },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.equal(res.statusCode, 201, res.payload);
  return waitPluginOut(ctx, pluginId);
}

function slowReadEntry(id: string): string {
  return `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || ''), fieldErrors: e && e.fieldErrors }; }
}
export async function activate(host) {
  const out = {};
  const started = Date.now();
  out.list = await tr(() => host.subscriptions.list());
  out.get = await tr(() => host.subscriptions.get(${JSON.stringify(id)}));
  out.elapsed = Date.now() - started;
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;
}

function assertPluginUnavailable(out: JsonRecord, keys: string[]): void {
  for (const key of keys) {
    assert.equal(out[key].ok, false, key);
    assert.equal(out[key].code, 'engine_unavailable', JSON.stringify(out[key]));
    assert.equal(out[key].message, '订阅引擎不可用');
  }
}

test('T2 B1 慢引擎 list/get：真实 IPC 返回 engine_unavailable 而非 internal', async (t) => {
  const subName = 'zz-ipc-slow-sub';
  const stub = await startSubstoreStub({
    subscriptions: [{ name: subName, source: 'local', content: 'x' }],
  });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, {
    substoreBaseUrl: stub.origin,
    timings: { subscriptionReadTimeoutMs: 150 },
  });
  stub.setBehavior({
    kind: 'delay',
    method: 'GET',
    pathPrefix: '/api/subs',
    delayMs: 700,
  });
  const started = Date.now();
  const out = await installAndWait(
    ctx,
    'zz-ipc-slow-read',
    slowReadEntry(subscriptionIdForName(subName)),
  );
  assert.ok(Date.now() - started < 5000);
  assertPluginUnavailable(out, ['list', 'get']);
  assert.ok(out.elapsed < 600, `elapsed=${out.elapsed}`);
  const writes = ctx.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  assert.equal(
    writes.some((detail) => detail.result === 'ok'),
    false,
  );
});

function seedPendingCleanup(ctx: HostCtx, name: string): void {
  ctx.db
    .prepare('INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)')
    .run(
      'subscription_engine_cleanup_v1',
      JSON.stringify({ names: [name], hiddenIds: [] }),
      '2026-01-01T00:00:00.000Z',
    );
}

const PENDING_CREATE_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const started = Date.now();
  const create = await tr(() => host.subscriptions.create({
    name: 'zz-ipc-pending-new', source: 'local', content: 'x',
  }));
  const out = { create, elapsed: Date.now() - started };
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

function assertPendingCreateOutcome(
  ctx: HostCtx,
  stub: Awaited<ReturnType<typeof startSubstoreStub>>,
  pendingName: string,
): void {
  const posts = stub.state.requests.filter(
    (entry) => entry.method === 'POST' && entry.pathname === '/api/subs',
  );
  assert.equal(posts.length, 0, '不得继续创建订阅');
  assert.equal(
    stub.state.subscriptions.some((item) => item.name === 'zz-ipc-pending-new'),
    false,
  );
  const pending = ctx.db
    .prepare("SELECT value FROM app_meta WHERE key = 'subscription_engine_cleanup_v1'")
    .get() as { value?: string };
  assert.deepEqual(JSON.parse(String(pending?.value)), { names: [pendingName], hiddenIds: [] });
  const metaCount = ctx.db
    .prepare("SELECT COUNT(*) AS n FROM app_meta WHERE key LIKE 'subscription_host_meta_v1:%'")
    .get() as { n: number };
  assert.equal(Number(metaCount.n), 0);
  const writes = ctx.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  const creates = writes.filter((detail) => detail.method === 'subscriptions.create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0].result, 'failed');
  assert.equal(creates[0].errorCategory, 'engine_unavailable');
  assert.equal(
    writes.some((detail) => detail.result === 'ok'),
    false,
  );
}

test('T2 B1 慢待清理对账：受剩余预算约束、无后续副作用与迟到成功审计', async (t) => {
  const pendingName = 'zz-ipc-pending';
  const stub = await startSubstoreStub({
    subscriptions: [{ name: pendingName, source: 'local', content: 'x' }],
  });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, {
    substoreBaseUrl: stub.origin,
    timings: { subscriptionWriteTimeoutMs: 180 },
  });
  seedPendingCleanup(ctx, pendingName);
  stub.setBehavior({
    kind: 'delay',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
    delayMs: 700,
  });
  const out = await installAndWait(ctx, 'zz-ipc-pending-create', PENDING_CREATE_ENTRY);
  assertPluginUnavailable(out, ['create']);
  assert.ok(out.elapsed < 2000, `elapsed=${out.elapsed}`);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assertPendingCreateOutcome(ctx, stub, pendingName);
});

async function seedPageSubscriptionWithLink(
  ctx: HostCtx,
  name: string,
): Promise<{ id: string; hiddenId: number }> {
  const created = await ctx.request('POST', '/api/v1/subscriptions', {
    body: { name, source: 'local', content: 'slow-delete-content' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = String(
    ((created.json() as { data: { subscription: JsonRecord } }).data.subscription as JsonRecord).id,
  );
  const link = await ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(link.statusCode, 200, link.payload);
  const hidden = ((link.json() as { data: { link: JsonRecord } }).data.link as JsonRecord).id;
  return { id, hiddenId: Number(hidden) };
}

function slowDeleteEntry(id: string): string {
  return `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || '') }; }
}
export async function activate(host) {
  const out = {};
  out.get = await tr(() => host.subscriptions.get(${JSON.stringify(id)}));
  if (out.get.ok) {
    const started = Date.now();
    out.del = await tr(() => host.subscriptions.delete(${JSON.stringify(id)}, out.get.value.revision));
    out.elapsed = Date.now() - started;
  }
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;
}

function assertSlowDeleteOutcome(
  ctx: HostCtx,
  stub: Awaited<ReturnType<typeof startSubstoreStub>>,
  seeded: { id: string; hiddenId: number },
): void {
  const details = ctx.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  const deletes = details.filter((detail) => detail.method === 'subscriptions.delete');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].result, 'failed');
  assert.equal(deletes[0].errorCategory, 'engine_unavailable');
  assert.equal(
    details.some((detail) => detail.method === 'subscriptions.delete' && detail.result === 'ok'),
    false,
  );
  const pending = ctx.db
    .prepare("SELECT value FROM app_meta WHERE key = 'subscription_engine_cleanup_v1'")
    .get() as { value?: string };
  assert.ok(JSON.parse(String(pending?.value)).hiddenIds.includes(seeded.hiddenId));
  assert.ok(
    stub.state.collections.some((item) => String(item.name) === `__subdeck_agg_${seeded.hiddenId}`),
  );
}

test('T2 B1 慢隐藏集合清理 delete：预算内失败、只写失败审计且无迟到成功', async (t) => {
  const stub = await startSubstoreStub();
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, {
    substoreBaseUrl: stub.origin,
    timings: { subscriptionWriteTimeoutMs: 250 },
  });
  const seeded = await seedPageSubscriptionWithLink(ctx, 'zz-ipc-slow-del');
  stub.setBehavior({
    kind: 'delay',
    method: 'DELETE',
    pathPrefix: '/api/collection/',
    delayMs: 900,
  });
  const started = Date.now();
  const out = await installAndWait(ctx, 'zz-ipc-slow-delete', slowDeleteEntry(seeded.id));
  assert.ok(Date.now() - started < 5000);
  assert.equal(out.get.ok, true, JSON.stringify(out.get));
  assertPluginUnavailable(out, ['del']);
  assert.ok(out.elapsed < 2000, `elapsed=${out.elapsed}`);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assertSlowDeleteOutcome(ctx, stub, seeded);
});

test('T2 B1 慢引擎子删除：预算内 engine_unavailable、本地不变且只写失败审计', async (t) => {
  const name = 'zz-ipc-slow-subdel';
  const stub = await startSubstoreStub({
    subscriptions: [{ name, source: 'local', content: 'x' }],
  });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, {
    substoreBaseUrl: stub.origin,
    timings: { subscriptionWriteTimeoutMs: 180 },
  });
  stub.setBehavior({
    kind: 'delay',
    method: 'DELETE',
    pathPrefix: '/api/sub/',
    delayMs: 700,
  });
  const out = await installAndWait(
    ctx,
    'zz-ipc-slow-subdel-plugin',
    slowDeleteEntry(subscriptionIdForName(name)),
  );
  assert.equal(out.get.ok, true, JSON.stringify(out.get));
  assertPluginUnavailable(out, ['del']);
  assert.ok(out.elapsed < 2000, `elapsed=${out.elapsed}`);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.ok(stub.state.subscriptions.some((item) => item.name === name));
  const pending = ctx.db
    .prepare("SELECT value FROM app_meta WHERE key = 'subscription_engine_cleanup_v1'")
    .get();
  assert.equal(pending, undefined);
  const deletes = ctx
    .audit('plugin_host.api_write')
    .map((row) => row.detail as JsonRecord)
    .filter((detail) => detail.method === 'subscriptions.delete');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].result, 'failed');
  assert.equal(deletes[0].errorCategory, 'engine_unavailable');
});

const RENAME_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
async function tr(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code || 'ERR', message: String(e && e.message || ''), fieldErrors: e && e.fieldErrors }; }
}
export async function activate(host) {
  const out = {};
  const listed = await tr(() => host.subscriptions.list());
  out.list = listed;
  if (listed.ok && listed.value.items.length) {
    const item = listed.value.items[0];
    out.rename = await tr(() => host.subscriptions.update(item.id, { name: 'zz-ipc-renamed' }, item.revision));
  }
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

test('T2 IPC 安全 fieldErrors 透传：rename 字段固定文案且无引擎写入', async (t) => {
  const stub = await startSubstoreStub({
    subscriptions: [{ name: 'zz-ipc-rename', source: 'local', content: 'x' }],
  });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  const out = await installAndWait(ctx, 'zz-ipc-rename-plugin', RENAME_ENTRY);
  assert.equal(out.rename.ok, false);
  assert.equal(out.rename.code, 'invalid_params');
  assert.deepEqual(out.rename.fieldErrors, [{ path: 'input.name', message: '订阅名称不可变' }]);
  assert.equal(
    stub.state.requests.some((entry) => entry.method === 'PATCH'),
    false,
  );
  const writes = ctx.audit('plugin_host.api_write').map((row) => row.detail as JsonRecord);
  assert.ok(
    writes.some(
      (detail) =>
        detail.method === 'subscriptions.update' &&
        detail.result === 'failed' &&
        detail.errorCategory === 'invalid_params',
    ),
  );
});

test('T2 IPC 超时映射与预算常量：订阅方法统一 engine_unavailable 且先于 IPC 定时器', () => {
  const methods = [
    'subscriptions.list',
    'subscriptions.get',
    'subscriptions.create',
    'subscriptions.update',
    'subscriptions.delete',
    'subscriptions.triggerSync',
  ];
  for (const method of methods) {
    assert.deepEqual(hostCallTimeoutError(method), {
      code: 'engine_unavailable',
      message: '订阅引擎不可用',
    });
  }
  assert.deepEqual(hostCallTimeoutError('storage.kv.get'), {
    code: 'internal',
    message: '宿主 API 调用超时',
  });
  assert.equal(SUBSCRIPTIONS_READ_TIMEOUT_MS, HOST_API_CALL_TIMEOUT_MS);
  assert.ok(SUBSCRIPTIONS_READ_TIMEOUT_MS < defaultTimeoutFor('subscriptions.list'));
  assert.ok(SUBSCRIPTIONS_WRITE_TIMEOUT_MS < defaultTimeoutFor('subscriptions.delete'));
});
