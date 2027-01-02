import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBackup } from '../src/platform/backup.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import { restoreBackup } from '../src/platform/restore.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  createSubscriptionHostHarness,
  createSubscriptionViaHost,
  type JsonRecord,
  type SubscriptionHostHarness,
} from './helpers/plugin-host-subscriptions.ts';
import { MIGRATION_LATEST, MIGRATION_VERSIONS } from './helpers/structure-baseline.ts';

const C0 = 'proxies:\n- name: zz-ps-node-c0\n  type: ss\n';
const C1 = 'proxies:\n- name: zz-ps-node-c1\n  type: ss\n';
const C2 = 'proxies:\n- name: zz-ps-node-c2\n  type: ss\n';

function tempDir(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function pageCreateAggregate(
  h: SubscriptionHostHarness,
  slug: string,
  subscriptions: string[],
) {
  const res = await h.ctx.request('POST', '/api/v1/aggregates', {
    body: { name: slug, slug, kind: 'substore', config: { subscriptions } },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return (res.json() as { data: JsonRecord }).data.aggregate as JsonRecord;
}

async function pageCreateLink(h: SubscriptionHostHarness, id: string) {
  const res = await h.ctx.request('POST', `/api/v1/subscriptions/${id}/actions/create-link`, {
    body: {},
  });
  assert.equal(res.statusCode, 200, res.payload);
  return (res.json() as { data: JsonRecord }).data.link as JsonRecord;
}

function cacheCount(h: SubscriptionHostHarness, aggregateId: number): number {
  return Number(
    (
      h.ctx.db
        .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
        .get(Number(aggregateId)) as { n: number }
    ).n,
  );
}

function seedCache(h: SubscriptionHostHarness, aggregateId: number): void {
  h.ctx.db
    .prepare(
      `INSERT OR REPLACE INTO subscription_content_cache
         (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, 'mihomo', 'seed-sig', 'seed-content', '2026-01-01T00:00:00.000Z')`,
    )
    .run(Number(aggregateId));
}

async function currentRevision(h: SubscriptionHostHarness, id: string): Promise<string> {
  return ((await h.call('subscriptions.get', { id })) as JsonRecord).revision as string;
}

async function hostUpdate(
  h: SubscriptionHostHarness,
  id: string,
  input: Record<string, unknown>,
): Promise<JsonRecord> {
  return (await h.call('subscriptions.update', {
    id,
    input,
    expectedRevision: await currentRevision(h, id),
  })) as JsonRecord;
}

interface CacheWorld {
  h: SubscriptionHostHarness;
  id: string;
  aggId: number;
  hiddenId: number;
  aggSlug: string;
  hiddenSlug: string;
  etag0: string;
}

async function setupCacheWorld(t: { after(fn: () => unknown): unknown }): Promise<CacheWorld> {
  const h = await createSubscriptionHostHarness(t);
  const created = (await createSubscriptionViaHost(h, 'zz-ps-cache', {
    content: 'cache-seed-content',
    displayName: '缓存订阅',
  })) as JsonRecord;
  const id = created.id as string;
  const agg = await pageCreateAggregate(h, 'zz-ps-cache-agg', ['zz-ps-cache']);
  const aggId = Number(agg.id);
  const link = await pageCreateLink(h, id);
  h.stub.state.downloadBody = C0;
  const firstAgg = await h.publicGet(`/sub/${agg.slug as string}`);
  assert.equal(firstAgg.statusCode, 200, firstAgg.payload);
  assert.equal(firstAgg.payload, C0);
  const firstHidden = await h.publicGet(`/sub/${link.slug as string}`);
  assert.equal(firstHidden.statusCode, 200, firstHidden.payload);
  assert.equal(firstHidden.payload, C0);
  assert.ok(cacheCount(h, aggId) > 0);
  assert.ok(cacheCount(h, Number(link.id)) > 0);
  const etag0 = firstAgg.headers.etag;
  assert.ok(etag0);
  const notModified = await h.publicGet(`/sub/${agg.slug as string}`, { 'if-none-match': etag0 });
  assert.equal(notModified.statusCode, 304);
  return {
    h,
    id,
    aggId,
    hiddenId: Number(link.id),
    aggSlug: String(agg.slug),
    hiddenSlug: String(link.slug),
    etag0,
  };
}

async function assertMetadataDoesNotClear(w: CacheWorld): Promise<void> {
  await hostUpdate(w.h, w.id, { displayName: '缓存订阅2', remark: 'r2', tag: ['t2'] });
  assert.ok(cacheCount(w.h, w.aggId) > 0, '元数据更新不清快照');
  assert.ok(cacheCount(w.h, w.hiddenId) > 0, '元数据更新不清隐藏快照');
  const sameMeta = await hostUpdate(w.h, w.id, {
    displayName: '缓存订阅2',
    remark: 'r2',
    tag: ['t2'],
  });
  assert.ok(cacheCount(w.h, w.aggId) > 0, '同值提交不清快照');
  const current = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
  assert.equal(sameMeta.updatedAt, current.updatedAt);
  const aggAfterMeta = await w.h.publicGet(`/sub/${w.aggSlug}`);
  assert.equal(aggAfterMeta.statusCode, 200);
  assert.equal(aggAfterMeta.headers.etag, w.etag0, '元数据变化 ETag 不变');
}

const CONTENT_FIELD_STEPS: Array<Record<string, unknown>> = [
  { content: 'cache-step-1' },
  { ua: 'CacheUA/1' },
  { ua: 'CacheUA/2' },
  { subUserinfo: 'cache-info-1' },
  { process: [{ type: 'script', args: ['a'] }] },
  { noCache: true },
  { noFlow: true },
  { source: 'remote', url: 'https://r1.example.test/a' },
  { mergeSources: 'localFirst' },
  { url: 'https://r2.example.test/b' },
  { mergeSources: 'remoteFirst' },
  { source: 'local', mergeSources: '' },
];

async function assertContentFieldMatrix(w: CacheWorld): Promise<void> {
  for (const patch of CONTENT_FIELD_STEPS) {
    seedCache(w.h, w.aggId);
    seedCache(w.h, w.hiddenId);
    const before = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
    const updated = (await w.h.call('subscriptions.update', {
      id: w.id,
      input: patch,
      expectedRevision: before.revision,
    })) as JsonRecord;
    assert.notEqual(updated.revision, before.revision, JSON.stringify(patch));
    assert.equal(cacheCount(w.h, w.aggId), 0, `普通聚合快照未清：${JSON.stringify(patch)}`);
    assert.equal(cacheCount(w.h, w.hiddenId), 0, `隐藏聚合快照未清：${JSON.stringify(patch)}`);
  }
}

async function assertEnabledToggleKeepsCache(w: CacheWorld): Promise<void> {
  seedCache(w.h, w.aggId);
  seedCache(w.h, w.hiddenId);
  const enabledOff = await hostUpdate(w.h, w.id, { enabled: false });
  assert.equal(enabledOff.enabled, false);
  assert.ok(cacheCount(w.h, w.aggId) > 0, '启停不清快照');
  const disabledAgg = await w.h.publicGet(`/sub/${w.aggSlug}`);
  assert.equal(disabledAgg.statusCode, 503);
  assert.equal(disabledAgg.payload, 'All Subscriptions Disabled');
  const disabledHidden = await w.h.publicGet(`/sub/${w.hiddenSlug}`);
  assert.equal(disabledHidden.statusCode, 503);
  const enabledOn = await hostUpdate(w.h, w.id, { enabled: true });
  assert.equal(enabledOn.enabled, true);
  assert.ok(cacheCount(w.h, w.aggId) > 0);
}

async function assertEtagRefresh(w: CacheWorld): Promise<void> {
  w.h.ctx.db
    .prepare('DELETE FROM subscription_content_cache WHERE aggregate_id IN (?, ?)')
    .run(w.aggId, w.hiddenId);
  w.h.stub.state.downloadBody = C0;
  const beforeChange = await w.h.publicGet(`/sub/${w.aggSlug}`);
  assert.equal(beforeChange.statusCode, 200);
  assert.equal(beforeChange.payload, C0);
  const etagOld = beforeChange.headers.etag;
  assert.ok(etagOld);
  w.h.stub.state.downloadBody = C1;
  const changed = await hostUpdate(w.h, w.id, { content: 'cache-step-final' });
  assert.ok(changed.revision);
  assert.equal(cacheCount(w.h, w.aggId), 0);
  assert.equal(cacheCount(w.h, w.hiddenId), 0);
  const afterChange = await w.h.publicGet(`/sub/${w.aggSlug}`);
  assert.equal(afterChange.statusCode, 200);
  assert.equal(afterChange.payload, C1);
  const etagNew = afterChange.headers.etag;
  assert.ok(etagNew);
  assert.notEqual(etagNew, etagOld);
  const oldConditional = await w.h.publicGet(`/sub/${w.aggSlug}`, { 'if-none-match': etagOld });
  assert.equal(oldConditional.statusCode, 200);
  assert.equal(oldConditional.payload, C1);
  const newConditional = await w.h.publicGet(`/sub/${w.aggSlug}`, { 'if-none-match': etagNew });
  assert.equal(newConditional.statusCode, 304);
  const hiddenChange = await w.h.publicGet(`/sub/${w.hiddenSlug}`);
  assert.equal(hiddenChange.statusCode, 200);
  assert.equal(hiddenChange.payload, C1);
  assert.ok(cacheCount(w.h, w.hiddenId) > 0);
}

async function assertTriggerSyncClearsCaches(w: CacheWorld): Promise<string> {
  const beforeTrigger = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
  const synced = (await w.h.call('subscriptions.triggerSync', { id: w.id })) as JsonRecord;
  assert.deepEqual(synced, { ok: true, id: w.id, synced: true });
  assert.equal(cacheCount(w.h, w.aggId), 0, 'triggerSync 无条件清普通快照');
  assert.equal(cacheCount(w.h, w.hiddenId), 0, 'triggerSync 无条件清隐藏快照');
  const afterTrigger = (await w.h.call('subscriptions.get', { id: w.id })) as JsonRecord;
  assert.equal(afterTrigger.revision, beforeTrigger.revision);
  const freshAfterTrigger = await w.h.publicGet(`/sub/${w.aggSlug}`);
  assert.equal(freshAfterTrigger.statusCode, 200);
  assert.equal(freshAfterTrigger.payload, C1);
  assert.equal(freshAfterTrigger.headers['x-subdeck-cache'], 'fresh');
  const hiddenBeforeFail = await w.h.publicGet(`/sub/${w.hiddenSlug}`);
  assert.ok(hiddenBeforeFail.statusCode === 200);
  assert.ok(cacheCount(w.h, w.aggId) > 0);
  assert.ok(cacheCount(w.h, w.hiddenId) > 0);
  return freshAfterTrigger.headers.etag as string;
}

async function assertPartialClearFailure(w: CacheWorld, etagBeforeFail: string): Promise<void> {
  w.h.ctx.db.exec(
    `CREATE TRIGGER zz_ps_clear_fail BEFORE DELETE ON subscription_content_cache
     WHEN OLD.aggregate_id = ${w.aggId}
     BEGIN SELECT RAISE(ABORT, 'zz-ps-injected-clear-failure'); END`,
  );
  try {
    w.h.stub.state.downloadBody = C2;
    const partial = await hostUpdate(w.h, w.id, { content: 'cache-step-partial' });
    assert.ok(partial.revision);
    assert.ok(cacheCount(w.h, w.aggId) > 0, '单聚合快照清理失败保留旧快照');
    assert.equal(cacheCount(w.h, w.hiddenId), 0, '其他聚合照常清理');
    const lastAudit = w.h.audits
      .filter((row) => row.action === 'plugin_host.api_write')
      .map((row) => row.detail as JsonRecord)
      .filter((detail) => detail.method === 'subscriptions.update')
      .at(-1);
    assert.equal(lastAudit?.result, 'ok');
    assert.equal(JSON.stringify(w.h.audits).includes('zz-ps-injected-clear-failure'), false);
    const aggStale = await w.h.publicGet(`/sub/${w.aggSlug}`);
    assert.equal(aggStale.statusCode, 200);
    assert.equal(aggStale.headers.etag, etagBeforeFail, '清理失败聚合保留旧快照 ETag');
    const hiddenFresh = await w.h.publicGet(`/sub/${w.hiddenSlug}`);
    assert.equal(hiddenFresh.statusCode, 200);
    assert.equal(hiddenFresh.payload, C2);
  } finally {
    w.h.ctx.db.exec('DROP TRIGGER IF EXISTS zz_ps_clear_fail');
  }
  assert.equal(JSON.stringify(w.h.audits).includes(C0), false);
  assert.equal(JSON.stringify(w.h.audits).includes(C1), false);
}

test('AC-09 内容字段变化清快照/刷新 ETag，元数据/启停/同值不清，triggerSync 与单聚合失败容错', async (t) => {
  const w = await setupCacheWorld(t);
  await assertMetadataDoesNotClear(w);
  await assertContentFieldMatrix(w);
  await assertEnabledToggleKeepsCache(w);
  await assertEtagRefresh(w);
  const etagBeforeFail = await assertTriggerSyncClearsCaches(w);
  await assertPartialClearFailure(w, etagBeforeFail);
});

interface BackupWorld {
  h: SubscriptionHostHarness;
  id: string;
  link: JsonRecord;
  agg: JsonRecord;
  sourcePublic: Awaited<ReturnType<SubscriptionHostHarness['publicGet']>>;
  sourceProjection: JsonRecord;
}

async function setupBackupWorld(t: { after(fn: () => unknown): unknown }): Promise<BackupWorld> {
  const h = await createSubscriptionHostHarness(t);
  const created = (await createSubscriptionViaHost(h, 'zz-ps-backup', {
    content: 'backup-local-content',
    displayName: '备份订阅',
    remark: '备份备注',
    tag: ['b1'],
    ua: 'BackupUA',
    subUserinfo: 'backup-info',
    noCache: true,
    noFlow: false,
    process: [{ type: 'script' }],
  })) as JsonRecord;
  const id = created.id as string;
  const tokenRes = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { accessToken: 'token-backup-0123456789' },
  });
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const link = await pageCreateLink(h, id);
  const agg = await pageCreateAggregate(h, 'zz-ps-backup-agg', ['zz-ps-backup']);
  h.stub.state.downloadBody = C0;
  const sourcePublic = await h.publicGet(`/sub/${agg.slug as string}`);
  assert.equal(sourcePublic.statusCode, 200);
  const sourceProjection = (await h.call('subscriptions.get', { id })) as JsonRecord;
  const sourcePage = await h.ctx.request('GET', `/api/v1/subscriptions/${id}`);
  assert.equal(sourcePage.statusCode, 200, sourcePage.payload);
  assert.equal((sourcePage.json() as { data: JsonRecord }).data.content, 'backup-local-content');
  fs.mkdirSync(path.join(h.ctx.dataDir, 'substore'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(h.ctx.dataDir, 'substore', 'sentinel.txt'),
    'SUBSTORE-COLD-ONLY-SENTINEL',
  );
  return { h, id, link, agg, sourcePublic, sourceProjection };
}

function createOnlineBackupAndAssert(
  t: { after(fn: () => unknown): unknown },
  h: SubscriptionHostHarness,
): string {
  const backupRoot = tempDir(t, 'zz-ps-online-bak-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir: h.ctx.dataDir, backupDir, appVersion: '4.24.0' });
  const entries = fs
    .readdirSync(backupDir)
    .filter((name) => name !== '.backup-tmp-')
    .sort();
  assert.deepEqual(entries, ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db']);
  assert.equal(
    entries.some((name) => name.includes('substore')),
    false,
  );
  const manifestJson = JSON.parse(
    fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'),
  ) as { row_counts?: Record<string, number> };
  assert.ok(Number(manifestJson.row_counts?.subscription_content_cache || 0) >= 1);
  const sumText = fs.readFileSync(path.join(backupDir, 'SHA256SUMS'), 'utf8');
  assert.equal(sumText.includes('substore'), false);
  assert.equal(sumText.includes('SUBSTORE-COLD-ONLY-SENTINEL'), false);
  return backupDir;
}

async function assertColdRestore(
  t: { after(fn: () => unknown): unknown },
  w: BackupWorld,
): Promise<void> {
  w.h.ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const coldDir = tempDir(t, 'zz-ps-cold-') + path.sep + 'data';
  fs.cpSync(w.h.ctx.dataDir, coldDir, { recursive: true });
  assert.ok(fs.existsSync(path.join(coldDir, 'substore', 'sentinel.txt')));
  const stub2 = await startSubstoreStub({
    subscriptions: JSON.parse(JSON.stringify(w.h.stub.state.subscriptions)) as Array<
      Record<string, unknown>
    >,
    collections: JSON.parse(JSON.stringify(w.h.stub.state.collections)) as Array<
      Record<string, unknown>
    >,
  });
  t.after(() => stub2.close());
  stub2.state.downloadBody = C0;
  const restoredCold = await createSubscriptionHostHarness(t, {
    dataDir: coldDir,
    substoreBaseUrl: stub2.origin,
    clock: w.h.clock,
    skipAuthSetup: true,
  });
  const login = await restoredCold.ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  assert.equal(login.statusCode, 200, login.payload);
  restoredCold.ctx.cookie = String(login.headers['set-cookie'] || '').split(';')[0];
  const coldProjection = (await restoredCold.call('subscriptions.get', { id: w.id })) as JsonRecord;
  assert.deepEqual(coldProjection, w.sourceProjection);
  const coldPage = await restoredCold.ctx.request('GET', `/api/v1/subscriptions/${w.id}`);
  assert.equal(coldPage.statusCode, 200, coldPage.payload);
  assert.equal((coldPage.json() as { data: JsonRecord }).data.content, 'backup-local-content');
  const coldPublic = await restoredCold.publicGet(`/sub/${w.agg.slug as string}`);
  assert.equal(coldPublic.statusCode, 200);
  assert.equal(coldPublic.payload, w.sourcePublic.payload);
  assert.equal(coldPublic.headers.etag, w.sourcePublic.headers.etag);
  const hiddenHeaders = { 'x-access-token': 'token-backup-0123456789' };
  const sourceHidden = await w.h.publicGet(`/sub/${w.link.slug as string}`, hiddenHeaders);
  assert.equal(sourceHidden.statusCode, 200, sourceHidden.payload);
  const coldHidden = await restoredCold.publicGet(`/sub/${w.link.slug as string}`, hiddenHeaders);
  assert.equal(coldHidden.statusCode, 200, coldHidden.payload);
  assert.equal(coldHidden.payload, C0);
  assert.equal(coldHidden.headers.etag, sourceHidden.headers.etag);
}

async function assertOnlineRestoreEmpty(
  t: { after(fn: () => unknown): unknown },
  backupDir: string,
  w: BackupWorld,
): Promise<void> {
  const targetParent = tempDir(t, 'zz-ps-online-restore-');
  const target = path.join(targetParent, 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir, dataDir: target });
  assert.equal(restored.restored, true);
  const stub3 = await startSubstoreStub();
  t.after(() => stub3.close());
  const restoredOnline = await createSubscriptionHostHarness(t, {
    dataDir: target,
    substoreBaseUrl: stub3.origin,
    clock: w.h.clock,
    skipAuthSetup: true,
  });
  const onlineList = (await restoredOnline.call('subscriptions.list')) as {
    items: JsonRecord[];
  };
  assert.deepEqual(onlineList.items, [], '空引擎不把本地残留误报为真实订阅、不回退聚合');
  await assert.rejects(
    () => restoredOnline.call('subscriptions.get', { id: w.id }),
    (err) =>
      (err as { status?: number; extra?: { code?: string } }).status === 404 &&
      (err as { extra?: { code?: string } }).extra?.code === 'not_found',
  );
  const migrations = restoredOnline.ctx.db
    .prepare('SELECT version FROM schema_migrations ORDER BY version')
    .all()
    .map((row) => String((row as { version?: unknown }).version));
  assert.equal(migrations.at(-1), MIGRATION_LATEST);
  assert.equal(fs.existsSync(path.join(target, 'substore')), false);
}

test('AC-14 冷备/在线备份恢复：真实订阅与隐藏链接一致、在线备份不含 substore/不返回聚合', async (t) => {
  const w = await setupBackupWorld(t);
  const backupDir = createOnlineBackupAndAssert(t, w.h);
  await assertColdRestore(t, w);
  await assertOnlineRestoreEmpty(t, backupDir, w);
});

async function pageInteropCreateAndEdit(h: SubscriptionHostHarness): Promise<{
  id: string;
  hostEdit: JsonRecord;
}> {
  const pageCreate = await h.ctx.request('POST', '/api/v1/subscriptions', {
    body: {
      name: 'zz-ps-page',
      source: 'remote',
      url: 'https://page.example.test/sub',
      content: 'page-content',
      displayName: '页面订阅',
      accessToken: 'page-token-0123456789',
    },
  });
  assert.equal(pageCreate.statusCode, 201, pageCreate.payload);
  const pageSub = (pageCreate.json() as { data: JsonRecord }).data.subscription as JsonRecord;
  const id = subscriptionIdForName('zz-ps-page');
  assert.equal(pageSub.id, id);
  const hostView = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(hostView.id, id);
  assert.equal(hostView.name, 'zz-ps-page');
  assert.equal(hostView.displayName, '页面订阅');
  assert.equal(hostView.source, 'remote');
  assert.equal(hostView.host, 'page.example.test');
  assert.equal(hostView.urlCount, 1);
  assert.equal(hostView.hasAccessToken, undefined);
  assert.equal(hostView.link, undefined);
  assert.ok(hostView.updatedAt);
  const hostEdit = (await h.call('subscriptions.update', {
    id,
    input: { content: 'host-updated-content', displayName: '宿主改名' },
    expectedRevision: hostView.revision,
  })) as JsonRecord;
  const pageDetail = await h.ctx.request('GET', `/api/v1/subscriptions/${id}`);
  assert.equal(pageDetail.statusCode, 200, pageDetail.payload);
  const detail = (pageDetail.json() as { data: JsonRecord }).data;
  assert.equal(detail.content, 'host-updated-content');
  assert.equal(detail.displayName, '宿主改名');
  assert.equal(detail.hasAccessToken, true);
  return { id, hostEdit };
}

async function assertPageInteropDelete(
  h: SubscriptionHostHarness,
  id: string,
  staleRevision: string,
): Promise<void> {
  const pageEdit = await h.ctx.request('PUT', `/api/v1/subscriptions/${id}`, {
    body: { displayName: '页面再改' },
  });
  assert.equal(pageEdit.statusCode, 200, pageEdit.payload);
  await assert.rejects(
    () =>
      h.call('subscriptions.update', {
        id,
        input: { displayName: 'Stale' },
        expectedRevision: staleRevision,
      }),
    (err) =>
      (err as { status?: number; extra?: { code?: string } }).status === 409 &&
      (err as { extra?: { code?: string } }).extra?.code === 'revision_conflict',
  );
  const pageView = (await h.call('subscriptions.get', { id })) as JsonRecord;
  assert.equal(pageView.displayName, '页面再改');
  const link = await pageCreateLink(h, id);
  h.stub.state.downloadBody = C0;
  const hiddenHeaders = { 'x-access-token': 'page-token-0123456789' };
  const pubBefore = await h.publicGet(`/sub/${link.slug as string}`, hiddenHeaders);
  assert.equal(pubBefore.statusCode, 200, pubBefore.payload);
  const deleted = (await h.call('subscriptions.delete', {
    id,
    expectedRevision: pageView.revision,
  })) as JsonRecord;
  assert.deepEqual(deleted, { deleted: true, id });
  assert.equal((await h.ctx.request('GET', `/api/v1/subscriptions/${id}`)).statusCode, 404);
  assert.equal((await h.publicGet(`/sub/${link.slug as string}`, hiddenHeaders)).statusCode, 404);
}

test('AC-15 页面与宿主订阅互操作、旧 revision 冲突、删除后页面/隐藏链接失效', async (t) => {
  const h = await createSubscriptionHostHarness(t);
  const { id, hostEdit } = await pageInteropCreateAndEdit(h);
  await assertPageInteropDelete(h, id, String(hostEdit.revision));
  const pageList = await h.ctx.request('GET', '/api/v1/subscriptions');
  assert.equal(pageList.statusCode, 200);
  assert.equal(
    (pageList.json() as { data: JsonRecord[] }).data.some((item) => item.name === 'zz-ps-page'),
    false,
  );
});

function seedLegacyColumns(db: { exec(sql: string): unknown }): void {
  db.exec(`
    ALTER TABLE aggregates ADD COLUMN collection TEXT NOT NULL DEFAULT '';
    ALTER TABLE aggregates ADD COLUMN access_token TEXT;
    ALTER TABLE aggregates ADD COLUMN access_keys_migrated INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE aggregate_access_keys ADD COLUMN is_legacy INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE resources ADD COLUMN ai_budget TEXT NOT NULL DEFAULT '';
    ALTER TABLE resources ADD COLUMN ai_capabilities TEXT NOT NULL DEFAULT '[]';
  `);
}

test('AC-14 旧 4 条目备份恢复兼容且无新增 schema 迁移', async (t) => {
  const dataDir = tempDir(t, 'zz-ps-old4-src-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const source = initDb({ dataDir });
  source.db.exec(
    // 模拟 4.24.0 旧库：L2 三表与 011 起的表与记录均不存在（014 不改表，015–017 仅建表）。
    'DROP TABLE host_plugin_configs; DROP TABLE host_plugin_versions; DROP TABLE host_plugins;' +
      ' DROP TABLE IF EXISTS subscription_speedtest_results; DROP TABLE IF EXISTS ai_workbench_capabilities;' +
      ' DROP TABLE IF EXISTS ai_workbench_run_events; DROP TABLE IF EXISTS ai_workbench_messages;' +
      ' DROP TABLE IF EXISTS ai_workbench_runs; DROP TABLE IF EXISTS ai_workbench_conversations;' +
      ' DROP TABLE IF EXISTS ai_workbench_proposals; DROP TABLE IF EXISTS ai_workbench_knowledge_chunks;' +
      ' DROP TABLE IF EXISTS ai_workbench_triggers;' +
      ' DROP TABLE IF EXISTS ai_trigger_delivery_records;' +
      ' DROP TABLE IF EXISTS ai_workbench_outputs;' +
      ' DROP TABLE IF EXISTS ai_workbench_external_mcp_grants;' +
      ' DROP TABLE IF EXISTS ai_workbench_agents;' +
      " DELETE FROM schema_migrations WHERE version >= '011';",
  );
  seedLegacyColumns(source.db);
  source.db.close();
  const backupRoot = tempDir(t, 'zz-ps-old4-bak-');
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir, backupDir, appVersion: '4.24.0' });
  assert.deepEqual(
    fs
      .readdirSync(backupDir)
      .filter((name) => name !== '.backup-tmp-')
      .sort(),
    ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db'],
  );
  const target = path.join(tempDir(t, 'zz-ps-old4-dst-'), 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  const restored = restoreBackup({ backupDir, dataDir: target });
  assert.equal(restored.restored, true);
  const { db, applied } = initDb({ dataDir: target });
  try {
    assert.deepEqual(
      applied.map((item) => item.version),
      MIGRATION_VERSIONS.slice(MIGRATION_VERSIONS.indexOf('011')), // 现行链尾自动跟随
    );
    const versions = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => String((row as { version?: unknown }).version));
    assert.equal(versions.at(-1), MIGRATION_LATEST);
    assert.equal(versions.includes('011'), true);
  } finally {
    db.close();
  }
});
