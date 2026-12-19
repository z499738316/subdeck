import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const LIMITED_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';
async function tr(fn) { try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, code: e.code || e.message }; } }
export async function activate(host) {
  const out = {};
  out.config = await tr(() => host.config.get());
  out.kv1 = await tr(() => host.storage.kv.get('k'));
  out.kv3 = await tr(() => host.storage.kv.get('k2'));
  out.kv2 = await tr(() => host.storage.kv.list());
  out.http = await tr(() => host.http.request({ url: 'https://example.com/' }));
  out.subs = await tr(() => host.subscriptions.list());
  out.aggs = await tr(() => host.aggregates.list());
  out.res = await tr(() => host.resources.list());
  out.notify = await tr(() => host.notifications.emit({ title: 't', message: 'm' }));
  out.log = await tr(() => host.log.write({ level: 'info', message: 'limited plugin log', meta: { a: 1 } }));
  out.logBad = await tr(() => host.log.write({ level: 'nope', message: 'x' }));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

async function waitJson(
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>,
  id: string,
  name: string,
) {
  const file = path.join(ctx.dataDir, 'plugins-data', id, name);
  await ctx.waitFor(() => fs.existsSync(file), { timeoutMs: 8000 });
  return JSON.parse(fs.readFileSync(file, 'utf8')) as JsonRecord;
}

test('受限插件：未声明方法均 permission_denied 并按方法节流写 api_denied，白名单方法可用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({
    id: 'zz-limited',
    permissions: { network: [], hostApi: ['config.read', 'log.write'] },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: LIMITED_ENTRY })));
  assert.equal(res.statusCode, 201, res.payload);
  const out = await waitJson(ctx, 'zz-limited', 'out.json');
  assert.equal(out.config.ok, true);
  assert.equal(out.log.ok, true);
  assert.equal(out.logBad.ok, false);
  assert.equal(out.logBad.code, 'invalid_params');
  for (const key of ['kv1', 'kv3', 'kv2', 'http', 'subs', 'aggs', 'res', 'notify']) {
    assert.equal(out[key].ok, false, `${key} should be denied`);
    assert.equal(out[key].code, 'permission_denied', `${key} code`);
  }
  const denied = ctx.audit('plugin_host.api_denied');
  const methods = denied.map((row) => (row.detail as Record<string, unknown>).method).sort();
  assert.deepEqual(methods, [
    'aggregates.list',
    'http.request',
    'notifications.emit',
    'resources.list',
    'storage.kv.get',
    'storage.kv.list',
    'subscriptions.list',
  ]);
  assert.equal(
    methods.filter((item) => item === 'storage.kv.get').length,
    1,
    'throttled same method within 60s',
  );
  for (const row of denied) {
    const detail = row.detail as JsonRecord;
    assert.equal(detail.pluginId, 'zz-limited');
    assert.equal(detail.version, '1.0.0');
    assert.equal(detail.reason, 'permission_denied');
    assert.equal(detail.result, 'denied');
    assert.deepEqual(Object.keys(detail).sort(), [
      'method',
      'pluginId',
      'reason',
      'result',
      'version',
    ]);
  }
  const logs = ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number };
  assert.ok(Number(logs.n) > 0);
});

const FULL_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';

async function tr(fn) { try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, code: e.code || e.message, fieldErrors: e.fieldErrors }; } }
export async function activate(host) {
  const out = {};
  const kv = {};
  kv.set = await tr(() => host.storage.kv.set('alpha', { a: 1 }));
  kv.get = await tr(() => host.storage.kv.get('alpha'));
  kv.missing = await tr(() => host.storage.kv.get('none'));
  kv.list = await tr(() => host.storage.kv.list('al'));
  kv.badKey = await tr(() => host.storage.kv.set('bad key', 1));
  kv.tooBig = await tr(() => host.storage.kv.set('big', 'x'.repeat(70 * 1024)));
  kv.del = await tr(() => host.storage.kv.delete('alpha'));
  kv.del2 = await tr(() => host.storage.kv.delete('alpha'));
  out.kv = kv;
  const created = await tr(() => host.subscriptions.create({
    name: 'zz-sub-one', displayName: 'One', remark: 'remark-one', tag: ['t1'], enabled: true,
    source: 'local', content: 'local node content', ua: 'UA/1.0', subUserinfo: 'info-one',
    noCache: true, noFlow: false, process: [{ type: 'script' }],
  }));
  out.subCreate = created;
  const sid = created.ok ? created.value.id : 'sub_missing';
  const rev1 = created.ok ? created.value.revision : 'rev_missing';
  out.subDuplicate = await tr(() => host.subscriptions.create({ name: 'zz-sub-one', source: 'local', content: 'dup' }));
  out.subList = await tr(() => host.subscriptions.list());
  out.subGet = await tr(() => host.subscriptions.get(sid));
  out.subUpdateMeta = await tr(() => host.subscriptions.update(sid, { displayName: 'Updated' }, rev1));
  const rev2 = out.subUpdateMeta.ok ? out.subUpdateMeta.value.revision : rev1;
  out.subUpdateContent = await tr(() => host.subscriptions.update(sid, { content: 'second local content' }, rev2));
  const rev3 = out.subUpdateContent.ok ? out.subUpdateContent.value.revision : rev2;
  out.subConflict = await tr(() => host.subscriptions.update(sid, { displayName: 'Bad' }, rev1));
  out.trigger = await tr(() => host.subscriptions.triggerSync(sid));
  out.aggList = await tr(() => host.aggregates.list());
  const aggId = out.aggList.ok ? out.aggList.value.items[0]?.id : 1;
  out.aggGet = await tr(() => host.aggregates.get(aggId));
  out.aggUpdate = await tr(() => host.aggregates.update(aggId, { enabled: false }, 1));
  out.aggConflict = await tr(() => host.aggregates.update(aggId, { enabled: true }, 1));
  out.resList = await tr(() => host.resources.list({ kind: 'file' }));
  out.resGet = await tr(() => host.resources.get(1));
  out.resFilterBad = await tr(() => host.resources.list({ bad: 1 }));
  out.notify = await tr(() => host.notifications.emit({ title: 'Hi', message: 'Body', level: 'warn' }));
  out.notifyBad = await tr(() => host.notifications.emit({ title: '', message: 'x' }));
  out.subDeleteConflict = await tr(() => host.subscriptions.delete(sid, rev1));
  out.subDelete = await tr(() => host.subscriptions.delete(sid, rev3));
  out.subAfterDelete = await tr(() => host.subscriptions.get(sid));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'out.json'), JSON.stringify(out));
}
export async function deactivate() {}
`;

const ALL_PERMS = [
  'storage.kv',
  'subscriptions.read',
  'subscriptions.write',
  'subscriptions.content.write',
  'aggregates.read',
  'aggregates.write',
  'resources.read',
  'notifications.emit',
  'log.write',
];

test('全权限插件：真实代理订阅 CRUD/CAS/triggerSync、聚合/资源/通知投影响应与写审计', async (t) => {
  const stub = await startSubstoreStub({ subscriptions: [] });
  t.after(() => stub.close());
  const ctx = await createPluginHostContext(t, { substoreBaseUrl: stub.origin });
  ctx.db
    .prepare(
      `INSERT INTO resources (slug, name, kind, format, rule_type, enabled, revision, created_at, updated_at, content, source_url)
       VALUES ('zz-res', '测试资源', 'file', 'text', 'proxy', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'SECRET-CONTENT', 'https://secret.invalid/x')`,
    )
    .run();
  ctx.db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, rule_ids, rule_policies, options, enabled, revision, created_at, updated_at, kind, config, hidden)
       VALUES ('zz-agg-one', '聚合一', '', '[]', '{}', '{}', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'rules', '{}', 0)`,
    )
    .run();
  const manifest = baseManifest({
    id: 'zz-full',
    permissions: { network: [], hostApi: ALL_PERMS as never },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: FULL_ENTRY })));
  assert.equal(res.statusCode, 201, res.payload);
  const out = await waitJson(ctx, 'zz-full', 'out.json');
  assertKvResults(out.kv);
  const sid = assertSubscriptionResults(out, stub);
  assertResourceResults(out);
  assertNotificationResults(out, ctx.notifications);
  assertWriteAudit(ctx, sid);
  assertEngineBodies(stub);
});

function assertKvResults(kv: JsonRecord) {
  assert.equal(kv.set.ok, true);
  assert.deepEqual(kv.get, { ok: true, value: { a: 1 } });
  assert.deepEqual(kv.missing, { ok: true, value: null });
  assert.deepEqual(kv.list, { ok: true, value: { keys: ['alpha'] } });
  assert.equal(kv.badKey.code, 'invalid_params');
  assert.equal(kv.tooBig.code, 'invalid_params');
  assert.deepEqual(kv.del, { ok: true, value: { deleted: true } });
  assert.deepEqual(kv.del2, { ok: true, value: { deleted: false } });
}

function assertSubscriptionResults(
  out: JsonRecord,
  stub: Awaited<ReturnType<typeof startSubstoreStub>>,
) {
  assert.equal(out.subCreate.ok, true, JSON.stringify(out.subCreate));
  const sid = out.subCreate.value.id as string;
  assert.match(sid, /^sub_[A-Za-z0-9_-]{43}$/);
  assert.equal(out.subCreate.value.name, 'zz-sub-one');
  assert.equal(out.subCreate.value.displayName, 'One');
  assert.equal(out.subCreate.value.source, 'local');
  assert.equal(out.subCreate.value.host, '');
  assert.equal(out.subCreate.value.urlCount, 0);
  assert.equal(out.subCreate.value.processCount, 1);
  assert.equal(out.subCreate.value.enabled, true);
  assert.match(out.subCreate.value.revision, /^[A-Za-z0-9_-]{1,64}$/);
  assert.match(out.subCreate.value.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(Object.keys(out.subCreate.value).sort(), [
    'displayName',
    'enabled',
    'host',
    'id',
    'mergeSources',
    'name',
    'noCache',
    'noFlow',
    'processCount',
    'remark',
    'revision',
    'source',
    'tag',
    'updatedAt',
    'urlCount',
  ]);
  assert.equal(out.subCreate.value.kind, undefined);
  assert.equal(out.subCreate.value.content, undefined);
  assert.equal(out.subCreate.value.url, undefined);
  assert.equal(out.subDuplicate.code, 'already_exists');
  assert.equal(out.subList.ok, true);
  assert.equal(out.subList.value.items.length, 1);
  assert.equal(out.subList.value.items[0].id, sid);
  assert.equal(out.subGet.value.id, sid);
  assert.equal(out.subUpdateMeta.ok, true, JSON.stringify(out.subUpdateMeta));
  assert.equal(out.subUpdateMeta.value.displayName, 'Updated');
  assert.notEqual(out.subUpdateMeta.value.revision, out.subCreate.value.revision);
  assert.equal(out.subUpdateContent.ok, true, JSON.stringify(out.subUpdateContent));
  assert.notEqual(out.subUpdateContent.value.revision, out.subUpdateMeta.value.revision);
  assert.equal(out.subConflict.code, 'revision_conflict');
  assert.deepEqual(out.trigger.value, { ok: true, id: sid, synced: true });
  assert.equal(out.aggList.value.items.length, 1);
  assert.equal(out.aggGet.value.name, '聚合一');
  assert.equal(out.aggUpdate.value.revision, 2);
  assert.equal(out.aggUpdate.value.enabled, false);
  assert.equal(out.aggConflict.code, 'revision_conflict');
  assert.equal(out.subDeleteConflict.code, 'revision_conflict');
  assert.deepEqual(out.subDelete.value, { deleted: true, id: sid });
  assert.equal(out.subAfterDelete.code, 'not_found');
  assert.equal(stub.state.subscriptions.length, 0);
  return sid;
}

function assertEngineBodies(stub: Awaited<ReturnType<typeof startSubstoreStub>>) {
  const post = stub.state.requests.find(
    (entry) => entry.method === 'POST' && entry.pathname === '/api/subs',
  );
  assert.ok(post);
  const body = post.body || {};
  assert.equal(body.name, 'zz-sub-one');
  assert.equal(body.content, 'local node content');
  assert.equal((body.process as Array<Record<string, unknown>>)?.[0]?.type, 'script');
  for (const forbidden of [
    'accessToken',
    'clearAccessToken',
    'link',
    'slug',
    'kind',
    'id',
    'enabled',
  ]) {
    assert.equal(Object.hasOwn(body, forbidden), false, `engine body leaked ${forbidden}`);
  }
  const patches = stub.state.requests.filter(
    (entry) => entry.method === 'PATCH' && entry.pathname === '/api/sub/zz-sub-one',
  );
  assert.equal(patches.length, 2);
  assert.equal(patches[0].body?.displayName, 'Updated');
  assert.equal(patches[1].body?.content, 'second local content');
}

function assertResourceResults(out: JsonRecord) {
  assert.equal(out.resList.ok, true);
  assert.equal(out.resList.value.items.length, 1);
  const item = out.resList.value.items[0];
  assert.deepEqual(Object.keys(item).sort(), [
    'enabled',
    'format',
    'id',
    'kind',
    'name',
    'revision',
    'ruleType',
    'updatedAt',
  ]);
  assert.equal(out.resGet.ok, true);
  assert.equal(out.resGet.value.name, '测试资源');
  const text = JSON.stringify(out.resList) + JSON.stringify(out.resGet);
  assert.equal(text.includes('SECRET-CONTENT'), false);
  assert.equal(text.includes('source_url'), false);
  assert.equal(text.includes('secret.invalid'), false);
  assert.equal(out.resFilterBad.code, 'invalid_params');
}

function assertNotificationResults(out: JsonRecord, notifications: Array<Record<string, unknown>>) {
  assert.equal(out.notify.ok, true);
  assert.deepEqual(out.notify.value, { matched: 1, queued: 1 });
  assert.equal(out.notifyBad.code, 'invalid_params');
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'Hi');
  assert.equal(notifications[0].message, 'Body');
  assert.equal(notifications[0].pluginId, 'zz-full');
}

function assertSubscriptionAuditRows(
  subscriptionWrites: Array<Record<string, unknown>>,
  sid: string,
) {
  assert.ok(subscriptionWrites.length >= 5);
  for (const row of subscriptionWrites) {
    const detail = row.detail as JsonRecord;
    assert.match(String(detail.method), /^subscriptions\./);
    if (detail.targetId !== undefined) assert.equal(detail.targetId, sid);
  }
  assert.ok(
    subscriptionWrites.some((row) => typeof (row.detail as JsonRecord).revision === 'string'),
  );
  assert.ok(
    subscriptionWrites.some(
      (row) =>
        (row.detail as JsonRecord).method === 'subscriptions.create' &&
        (row.detail as JsonRecord).targetId === sid &&
        (row.detail as JsonRecord).capability === 'subscriptions.content.write',
    ),
  );
}

function assertWriteAudit(ctx: Awaited<ReturnType<typeof createPluginHostContext>>, sid: string) {
  const writes = ctx.audit('plugin_host.api_write');
  const caps = writes.map((row) => (row.detail as JsonRecord).capability);
  for (const expected of [
    'storage.kv',
    'subscriptions.write',
    'subscriptions.content.write',
    'aggregates.write',
    'notifications.emit',
  ]) {
    assert.ok(caps.includes(expected), `missing capability ${expected}`);
  }
  const failed = writes.filter((row) => (row.detail as JsonRecord).result === 'failed');
  assert.ok(failed.some((row) => (row.detail as JsonRecord).errorCategory === 'revision_conflict'));
  const allowed = new Set([
    'pluginId',
    'version',
    'method',
    'capability',
    'targetType',
    'targetId',
    'revision',
    'result',
    'errorCategory',
  ]);
  const text = JSON.stringify(writes.map((row) => row.detail));
  for (const leaked of ['zz-sub-one', 'zz-sub-two', 'zz-sub-bad', 'SECRET-CONTENT', 'Body']) {
    assert.equal(text.includes(leaked), false, `audit leaked ${leaked}`);
  }
  for (const row of writes) {
    const detail = row.detail as JsonRecord;
    assert.equal(detail.pluginId, 'zz-full');
    assert.equal(detail.version, '1.0.0');
    for (const key of Object.keys(detail)) {
      assert.equal(allowed.has(key), true, `unexpected audit key ${key}`);
    }
    if (detail.targetId !== undefined) {
      assert.ok(['string', 'number'].includes(typeof detail.targetId));
      assert.ok(String(detail.targetId).length <= 64);
    }
  }
  const subscriptionRows = writes.filter(
    (row) => (row.detail as JsonRecord).targetType === 'subscription',
  );
  assertSubscriptionAuditRows(subscriptionRows, sid);
}
