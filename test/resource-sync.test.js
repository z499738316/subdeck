import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-sync-test-'));
process.env.DATA_DIR = dataDir;

const { applyResourceSync, db, findResourceById, insertResource } = await import('../src/db.js');
const { syncDueResources } = await import('../src/resource-sync.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const {
  createChannel,
  listDeliveries,
  waitForNotificationsIdle,
} = await import('../src/notifications.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function textResponse(value) {
  return new Response(value, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

function makeResource(overrides = {}) {
  return insertResource({
    slug: `remote-${Math.random().toString(36).slice(2, 8)}`,
    name: '远程资源',
    kind: 'raw',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'old content\n',
    sourceUrl: 'https://1.1.1.1/config.txt',
    sourceAutoUpdate: true,
    sourceInterval: 300,
    accessToken: '',
    enabled: true,
    ...overrides,
  });
}

function makeDue(resource) {
  const old = new Date(Date.now() - 3600 * 1000).toISOString();
  db.prepare('UPDATE resources SET source_checked_at = ? WHERE id = ?').run(old, resource.id);
}

test('到期后自动拉取来源并更新内容', async () => {
  const resource = makeResource();
  makeDue(resource);
  globalThis.fetch = async () => textResponse('new content\n');

  const stats = await syncDueResources();
  assert.equal(stats.updated, 1);
  assert.equal(stats.checked, 1);

  const updated = findResourceById(resource.id);
  assert.equal(updated.content, 'new content\n');
  assert.equal(updated.revision, resource.revision + 1);
  assert.equal(updated.sourceError, '');
  assert.ok(updated.sourceSyncedAt);

  // 刚检查过，未到间隔不会再次拉取。
  let fetched = 0;
  globalThis.fetch = async () => {
    fetched += 1;
    return textResponse('ignored');
  };
  const again = await syncDueResources();
  assert.equal(again.checked, 0);
  assert.equal(fetched, 0);
});

test('来源内容没有变化时不增加 revision', async () => {
  const resource = makeResource({ content: 'same\n' });
  makeDue(resource);
  globalThis.fetch = async () => textResponse('same\n');

  const stats = await syncDueResources();
  assert.equal(stats.unchanged, 1);

  const updated = findResourceById(resource.id);
  assert.equal(updated.content, 'same\n');
  assert.equal(updated.revision, resource.revision);
  assert.ok(updated.sourceSyncedAt);
});

test('拉取失败时保留旧内容并记录错误', async () => {
  const resource = makeResource();
  makeDue(resource);
  globalThis.fetch = async () => new Response('offline', { status: 503 });

  const stats = await syncDueResources();
  assert.equal(stats.failed, 1);

  const updated = findResourceById(resource.id);
  assert.equal(updated.content, 'old content\n');
  assert.equal(updated.revision, resource.revision);
  assert.match(updated.sourceError, /HTTP 503/);
  assert.ok(updated.sourceCheckedAt);
});

test('自动同步失败派发脱敏通知，且不影响旧内容与同步结果', async () => {
  const resource = makeResource({
    sourceUrl: 'https://1.1.1.1/config.txt?token=secret-url-token',
  });
  makeDue(resource);
  createChannel({
    name: '同步失败 Webhook',
    type: 'webhook',
    url: 'http://127.0.0.1:18080/hook',
    allowPrivate: true,
    events: ['source_sync_failed'],
  });

  let notifyBody = '';
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).startsWith('http://127.0.0.1:18080/')) {
      notifyBody = String(options.body || '');
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('offline', { status: 503 });
  };

  const stats = await syncDueResources();
  assert.equal(stats.failed, 1);
  await waitForNotificationsIdle();

  const updated = findResourceById(resource.id);
  assert.equal(updated.content, 'old content\n');
  assert.match(updated.sourceError, /HTTP 503/);

  const delivery = listDeliveries().items.find(
    (item) => item.channelName === '同步失败 Webhook'
  );
  assert.equal(delivery.result, 'success');
  assert.match(notifyBody, /HTTP 5xx/);
  assert.match(notifyBody, /host：1\.1\.1\.1/);
  assert.ok(!notifyBody.includes('secret-url-token'));
  assert.ok(!notifyBody.includes('config.txt'));
});

test('同步期间资源被手动修改时跳过本次更新', () => {
  const resource = makeResource();
  const applied = applyResourceSync(resource.id, resource.revision - 1, 'stale\n');
  assert.deepEqual(applied, { changed: false, skipped: 'modified' });
  assert.equal(findResourceById(resource.id).content, 'old content\n');
});

test('自动更新配置会归一化并保存', () => {
  const normalized = normalizeResourceInput({
    name: '来源资源',
    slug: 'source-settings',
    kind: 'raw',
    sourceUrl: 'https://1.1.1.1/a.txt',
    sourceAutoUpdate: false,
    sourceInterval: 60,
    content: 'x',
  });
  assert.deepEqual(normalized.errors, []);
  assert.equal(normalized.value.sourceAutoUpdate, false);
  assert.equal(normalized.value.sourceInterval, 300);

  const created = insertResource(normalized.value);
  assert.equal(created.sourceAutoUpdate, false);
  assert.equal(created.sourceInterval, 300);
});

test('自动更新 Legado 规则时按真实子类型解析并补齐 ID', async () => {
  const resource = makeResource({
    kind: 'rules',
    ruleType: 'replace',
    behavior: 'classical',
    format: 'text',
    content: '[]\n',
    sourceUrl: 'https://1.1.1.1/replace.json',
  });
  makeDue(resource);
  globalThis.fetch = async () =>
    textResponse(
      JSON.stringify([{ pattern: '广告', replacement: '', name: '净化' }])
    );

  const stats = await syncDueResources();
  assert.equal(stats.updated, 1);
  assert.equal(stats.failed, 0);

  const updated = findResourceById(resource.id);
  const parsed = JSON.parse(updated.content);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].pattern, '广告');
  assert.equal(parsed[0].isRegex, true);
  assert.ok(parsed[0].id >= 9000000000000);
});

test('S3-6a 同步日志走注入 logger：warn/info 带 resourceId，不含 slug、URL 路径与 token', async () => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) }).child({ module: 'resource-sync' });
  const failing = makeResource({ slug: 's36a-fake-slug-failing' });
  makeDue(failing);
  globalThis.fetch = async () => {
    throw new Error('connect failed https://evil.example/p/tok-path-s36a?token=tok-query-s36a');
  };
  const stats = await syncDueResources({ logger });
  assert.equal(stats.failed, 1);
  assert.equal(findResourceById(failing.id).content, 'old content\n');
  const records = lines.map((line) => JSON.parse(line));
  const warn = records.find((record) => record.message === '来源同步失败');
  assert.equal(warn.level, 'warn');
  assert.equal(warn.module, 'resource-sync');
  assert.equal(warn.context.resourceId, failing.id);
  assert.equal(warn.context.kind, 'raw');
  assert.match(warn.context.error, /\[url\]/);
  const joined = lines.join('\n');
  for (const leaked of ['s36a-fake-slug', 'tok-path-s36a', 'tok-query-s36a', 'evil.example/p']) {
    assert.ok(!joined.includes(leaked), `日志不应包含 ${leaked}`);
  }

  lines.length = 0;
  const updating = makeResource({ slug: 's36a-fake-slug-updating' });
  makeDue(updating);
  globalThis.fetch = async () => textResponse('new content\n');
  assert.equal((await syncDueResources({ logger })).updated, 1);
  const info = lines.map((line) => JSON.parse(line)).find((record) => record.message === '来源同步已更新');
  assert.equal(info.level, 'info');
  assert.equal(info.module, 'resource-sync');
  assert.equal(info.context.resourceId, updating.id);
  assert.ok(!lines.join('\n').includes('s36a-fake-slug'));
});
