/*
 * S4-19 C1 resource 同步矩阵（AC-03）：syncDueResources 单飞防重入、每轮最多 5 条、
 * 4MB 上限保留旧版本、revision CAS（手动保存/删除优先 skipped）、内容未变不加 revision、
 * 失败通知只带稳定错误类别不含 URL/查询串、成功清失败提醒状态、版本记录 source=sync。
 * fetch 全打桩、通知走本机 webhook stub，零真实外呼/真实通知；秘密不进断言失败消息。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyResourceSync,
  assertNoSecrets,
  createChannel,
  createLogger,
  db,
  deleteResource,
  dnsStub,
  fetchStub,
  findResourceById,
  insertResource,
  listDeliveries,
  resetWorld,
  resourceSync,
  secret,
  SYNTHETIC_WEBHOOK_URL,
  teardownWorld,
  textResponse,
  updateResource,
  waitForNotificationsIdle,
} from './helpers/s419-family-auth-resource.js';

test.after(() => {
  teardownWorld();
});

test.beforeEach(() => {
  resetWorld();
});

let resourceCounter = 0;

function makeResource(overrides = {}) {
  resourceCounter += 1;
  return insertResource({
    slug: `s419-res-${resourceCounter}`,
    name: `S419 资源 ${resourceCounter}`,
    kind: 'raw',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'old-s419\n',
    sourceUrl: `https://src-s419-${resourceCounter}.example.test/config.txt`,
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

function nextTick() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('SYNC-SINGLE-01 单飞防重入：并发第二次 skipped，完成后可再运行', async () => {
  const resource = makeResource();
  makeDue(resource);
  let releaseFetch;
  fetchStub.handler = () =>
    new Promise((resolve) => {
      releaseFetch = resolve;
    });
  const first = resourceSync.syncDueResources();
  await nextTick();
  assert.ok(fetchStub.log.length >= 1, 'SYNC-SINGLE-01 首轮已发起拉取');

  const busy = await resourceSync.syncDueResources();
  assert.deepEqual(
    Object.keys(busy),
    ['skipped', 'checked', 'updated', 'unchanged', 'failed'],
    'SYNC-SINGLE-01 返回键序',
  );
  assert.deepEqual(busy, { skipped: true, checked: 0, updated: 0, unchanged: 0, failed: 0 });

  releaseFetch(textResponse('new-s419\n'));
  const done = await first;
  assert.deepEqual(
    [done.skipped, done.checked, done.updated],
    [false, 1, 1],
    'SYNC-SINGLE-01 首轮完成应用更新',
  );

  const again = await resourceSync.syncDueResources();
  assert.equal(again.skipped, false, 'SYNC-SINGLE-01 标志复位后可再运行');
  assert.equal(again.checked, 0, 'SYNC-SINGLE-01 刚检查过未到间隔');
});

test('SYNC-LIMIT-01 每轮最多 5 条：7 条到期本轮处理 5 条，余 2 条下轮', async () => {
  const resources = [];
  for (let index = 0; index < 7; index += 1) {
    const resource = makeResource({ content: `old-${index}\n` });
    makeDue(resource);
    resources.push(resource);
  }
  let fetched = 0;
  fetchStub.handler = async (url, options, callIndex) => {
    fetched += 1;
    return textResponse(`fetched-${callIndex}\n`);
  };
  const first = await resourceSync.syncDueResources();
  assert.equal(first.checked, 5, 'SYNC-LIMIT-01 本轮至多 5 条');
  assert.equal(first.updated, 5);
  assert.equal(fetched, 5, 'SYNC-LIMIT-01 fetch 恰好 5 次');

  const second = await resourceSync.syncDueResources();
  assert.equal(second.checked, 2, 'SYNC-LIMIT-01 余 2 条下轮处理');
  assert.equal(second.updated, 2);
  assert.equal(fetched, 7, 'SYNC-LIMIT-01 两轮共 7 次');
  const remaining = resources.filter(
    (resource) => findResourceById(resource.id).revision === resource.revision,
  );
  assert.equal(remaining.length, 0, 'SYNC-LIMIT-01 全部资源完成同步');
});

test('SYNC-4MB-01 同步内容超过 4MB：保留旧版本并记录失败', async () => {
  const resource = makeResource();
  makeDue(resource);
  const huge = `${'x'.repeat(4 * 1024 * 1024 + 64)}\n`;
  fetchStub.handler = async () => textResponse(huge);
  const stats = await resourceSync.syncDueResources();
  assert.equal(stats.checked, 1);
  assert.equal(stats.failed, 1, 'SYNC-4MB-01 超限计入 failed');
  assert.equal(stats.updated, 0);

  const after = findResourceById(resource.id);
  assert.equal(after.content, 'old-s419\n', 'SYNC-4MB-01 旧内容保留');
  assert.equal(after.revision, resource.revision, 'SYNC-4MB-01 revision 不变');
  assert.equal(after.sourceError, '同步内容超过 4 MB，已保留旧版本');
});

test('SYNC-CAS-01 同步期间手动保存优先：skipped=modified，手动内容保留', async () => {
  const resource = makeResource();
  makeDue(resource);
  let releaseFetch;
  fetchStub.handler = () =>
    new Promise((resolve) => {
      releaseFetch = resolve;
    });
  const first = resourceSync.syncDueResources();
  await nextTick();
  assert.ok(fetchStub.log.length >= 1, 'SYNC-CAS-01 拉取进行中');

  updateResource(resource.id, { ...findResourceById(resource.id), content: 'manual-s419\n' });
  releaseFetch(textResponse('remote-s419\n'));
  const stats = await first;
  assert.equal(stats.checked, 1);
  assert.equal(stats.skipped, true, 'SYNC-CAS-01 同步期间手动修改优先 skipped');
  assert.equal(stats.updated, 0);

  const after = findResourceById(resource.id);
  assert.equal(after.content, 'manual-s419\n', 'SYNC-CAS-01 手动内容保留');
  assert.equal(after.revision, resource.revision + 1, 'SYNC-CAS-01 手动保存 bump revision');
  // markResourceSyncChecked：手动优先的轮次也刷新检查时间，本轮后不再到期。
  const again = await resourceSync.syncDueResources();
  assert.equal(again.checked, 0, 'SYNC-CAS-01 skipped 后刷新 source_checked_at');
});

test('SYNC-CAS-02 同步期间资源被删除：skipped 且不再写回', async () => {
  const resource = makeResource();
  makeDue(resource);
  let releaseFetch;
  fetchStub.handler = () =>
    new Promise((resolve) => {
      releaseFetch = resolve;
    });
  const first = resourceSync.syncDueResources();
  await nextTick();
  deleteResource(resource.id);
  releaseFetch(textResponse('remote-s419\n'));
  const stats = await first;
  assert.equal(stats.skipped, true, 'SYNC-CAS-02 删除后 skipped');
  assert.equal(stats.updated, 0);
  assert.equal(findResourceById(resource.id), null, 'SYNC-CAS-02 资源不存在');
});

test('SYNC-CAS-03 applyResourceSync 直接调用：CAS 分支矩阵', () => {
  const resource = makeResource({ content: 'base-s419\n' });
  assert.deepEqual(
    applyResourceSync(resource.id, resource.revision - 1, 'stale\n'),
    { changed: false, skipped: 'modified' },
    'SYNC-CAS-03 过期 revision 拒绝',
  );
  assert.equal(findResourceById(resource.id).content, 'base-s419\n');
  assert.deepEqual(
    applyResourceSync(9_999_999, 1, 'x'),
    { changed: false, skipped: 'deleted' },
    'SYNC-CAS-03 资源不存在',
  );
  assert.deepEqual(
    applyResourceSync(resource.id, resource.revision, 'base-s419\n'),
    { changed: false, skipped: '' },
    'SYNC-CAS-03 内容未变不加 revision',
  );
  assert.equal(findResourceById(resource.id).revision, resource.revision);
  assert.deepEqual(
    applyResourceSync(resource.id, resource.revision, 'next-s419\n'),
    { changed: true, skipped: '' },
    'SYNC-CAS-03 内容变化应用',
  );
  assert.equal(findResourceById(resource.id).revision, resource.revision + 1);
});

test('SYNC-REV-01 内容未变不加 revision；变化后版本记录 source=sync/actor=system', async () => {
  const unchanged = makeResource({ content: 'same-s419\n' });
  makeDue(unchanged);
  fetchStub.handler = async () => textResponse('same-s419\n');
  const stats = await resourceSync.syncDueResources();
  assert.equal(stats.unchanged, 1, 'SYNC-REV-01 未变计 unchanged');
  assert.equal(stats.updated, 0);
  const afterUnchanged = findResourceById(unchanged.id);
  assert.equal(afterUnchanged.revision, unchanged.revision, 'SYNC-REV-01 revision 不增');
  assert.ok(afterUnchanged.sourceSyncedAt, 'SYNC-REV-01 刷新同步时间');

  makeDue(unchanged);
  fetchStub.handler = async () => textResponse('changed-s419\n');
  const updated = await resourceSync.syncDueResources();
  assert.equal(updated.updated, 1);
  const afterChanged = findResourceById(unchanged.id);
  assert.equal(afterChanged.revision, unchanged.revision + 1, 'SYNC-REV-01 变化 revision+1');
  const version = db
    .prepare('SELECT source, actor FROM resource_versions WHERE resource_id = ? ORDER BY id DESC')
    .get(unchanged.id);
  assert.equal(version.source, 'sync', 'SYNC-REV-01 版本 source=sync');
  assert.equal(version.actor, 'system', 'SYNC-REV-01 版本 actor=system');
});

test('SYNC-NOTIF-01 失败通知只带稳定类别与 host，不含来源 URL/查询串', async () => {
  createChannel({
    name: 'S419 同步失败 Webhook',
    type: 'webhook',
    url: SYNTHETIC_WEBHOOK_URL,
    allowPrivate: true,
    events: ['source_sync_failed'],
  });
  const queryToken = secret('sync-url');
  const resource = makeResource({
    sourceUrl: `https://notify-s419.example.test/config.txt?token=${queryToken}`,
  });
  makeDue(resource);
  fetchStub.handler = async () => textResponse('offline', { status: 503 });

  const stats = await resourceSync.syncDueResources();
  assert.equal(stats.failed, 1);
  await waitForNotificationsIdle();

  const body = fetchStub.webhookBodies.at(-1);
  assert.ok(body, 'SYNC-NOTIF-01 通知已投递');
  assert.ok(body.includes('上游返回 HTTP 5xx'), 'SYNC-NOTIF-01 稳定错误类别');
  assert.ok(body.includes('host：notify-s419.example.test'), 'SYNC-NOTIF-01 只带 host');
  assert.equal(body.includes('/config.txt'), false, 'SYNC-NOTIF-01 不含路径');
  assertNoSecrets(body, 'SYNC-NOTIF-01');
  const delivery = listDeliveries().items.find(
    (item) => item.channelName === 'S419 同步失败 Webhook',
  );
  assert.equal(delivery.result, 'success', 'SYNC-NOTIF-01 投递成功');
});

/* SYNC-NOTIF-02 失败类别矩阵：fetch/dns stub 按例触发不同中文错误文案。 */
const abortError = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
const NOTIF_KIND_CASES = [
  {
    label: '请求超时',
    setup: () => {
      fetchStub.handler = async () => {
        throw abortError;
      };
    },
  },
  {
    label: 'DNS 解析失败',
    host: 'kind-dns-s419.example.test',
    setup: (host) => {
      dnsStub.set(host, 'throw');
    },
  },
  {
    label: '被安全策略阻止（内网/本机）',
    sourceUrl: 'http://127.0.0.1:9/config.txt',
  },
  {
    label: '上游返回 HTTP 4xx',
    setup: () => {
      fetchStub.handler = async () => textResponse('x', { status: 404 });
    },
  },
  {
    label: '上游返回 HTTP 5xx',
    setup: () => {
      fetchStub.handler = async () => textResponse('x', { status: 503 });
    },
  },
  {
    label: 'TLS 证书错误',
    setup: () => {
      fetchStub.handler = async () => {
        throw new Error('TLS 证书错误：self signed certificate');
      };
    },
  },
  {
    label: '网络连接失败',
    setup: () => {
      fetchStub.handler = async () => {
        throw new Error('ECONNREFUSED s419');
      };
    },
  },
];

test('SYNC-NOTIF-02 失败类别矩阵：七类中文关键词归一到稳定标签', async () => {
  createChannel({
    name: 'S419 类别矩阵 Webhook',
    type: 'webhook',
    url: SYNTHETIC_WEBHOOK_URL,
    allowPrivate: true,
    events: ['source_sync_failed'],
  });

  for (const [index, item] of NOTIF_KIND_CASES.entries()) {
    const host = item.host || `kind-s419-${index}.example.test`;
    const resource = makeResource({
      name: `S419 类别 ${index}`,
      sourceUrl: item.sourceUrl || `https://${host}/config.txt`,
    });
    makeDue(resource);
    fetchStub.handler = async () => textResponse('x');
    item.setup?.(host);
    const stats = await resourceSync.syncDueResources();
    assert.equal(stats.failed, 1, `SYNC-NOTIF-02 ${item.label} failed=1`);
    await waitForNotificationsIdle();
    const body = fetchStub.webhookBodies.at(-1);
    assert.ok(body, `SYNC-NOTIF-02 ${item.label} 已投递`);
    assert.ok(body.includes(`自动同步失败：${item.label}`), `SYNC-NOTIF-02 ${item.label} 稳定标签`);
    assert.ok(body.includes('。host：'), `SYNC-NOTIF-02 ${item.label} 含 host 段`);
    assert.equal(body.includes('/config.txt'), false, `SYNC-NOTIF-02 ${item.label} 不含路径`);
    assertNoSecrets(body, `SYNC-NOTIF-02 ${item.label}`);
    // 逐例清理资源与事件去重状态，频道保留到用例结束。
    db.exec('DELETE FROM resources');
    db.exec('DELETE FROM notification_event_state');
  }
});

test('SYNC-NOTIF-03 失败投递一次；成功清事件去重状态；再失败再次投递', async () => {
  createChannel({
    name: 'S419 状态清理 Webhook',
    type: 'webhook',
    url: SYNTHETIC_WEBHOOK_URL,
    allowPrivate: true,
    events: ['source_sync_failed'],
  });
  const resource = makeResource({ name: 'S419 状态清理资源' });
  const countBodies = () =>
    fetchStub.webhookBodies.filter((body) => body.includes('S419 状态清理资源')).length;

  makeDue(resource);
  fetchStub.handler = async () => textResponse('offline', { status: 503 });
  assert.equal((await resourceSync.syncDueResources()).failed, 1);
  await waitForNotificationsIdle();
  assert.equal(countBodies(), 1, 'SYNC-NOTIF-03 失败投递一次');

  makeDue(resource);
  fetchStub.handler = async () => textResponse('recovered-s419\n');
  const recovered = await resourceSync.syncDueResources();
  assert.equal(recovered.updated, 1, 'SYNC-NOTIF-03 成功同步');
  await waitForNotificationsIdle();
  assert.equal(countBodies(), 1, 'SYNC-NOTIF-03 成功不追加通知');
  assert.equal(findResourceById(resource.id).sourceError, '', 'SYNC-NOTIF-03 成功清失败状态');
  const stateRow = db
    .prepare('SELECT 1 AS present FROM notification_event_state WHERE event_key = ?')
    .get(String(resource.id));
  assert.equal(stateRow, undefined, 'SYNC-NOTIF-03 成功清除事件去重状态');

  // 通道级投递去重窗口最小 1 分钟：回拨首轮投递时间模拟窗口过期。
  db.exec("UPDATE notification_deliveries SET created_at = '2020-01-01T00:00:00.000Z'");
  makeDue(resource);
  fetchStub.handler = async () => textResponse('offline', { status: 503 });
  assert.equal((await resourceSync.syncDueResources()).failed, 1);
  await waitForNotificationsIdle();
  assert.equal(countBodies(), 2, 'SYNC-NOTIF-03 事件状态已清，窗口过后再失败再次投递');
});

test('SYNC-LOG-01 注入 logger：失败/成功日志带 resourceId，错误经 [url] 脱敏', async () => {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const urlToken = secret('log-url');
  const failing = makeResource({ name: 'S419 日志失败资源' });
  makeDue(failing);
  fetchStub.handler = async () => {
    throw new Error(`connect failed https://evil-s419.example.test/p/${urlToken}`);
  };
  const failed = await resourceSync.syncDueResources({ logger });
  assert.equal(failed.failed, 1);
  assert.equal(findResourceById(failing.id).content, 'old-s419\n');

  const records = lines.map((line) => JSON.parse(line));
  const warn = records.find((record) => record.message === '来源同步失败');
  assert.equal(warn.level, 'warn');
  assert.equal(warn.module, 'resource-sync');
  assert.equal(warn.context.resourceId, failing.id);
  assert.equal(warn.context.kind, 'raw');
  assert.ok(warn.context.error.includes('[url]'), 'SYNC-LOG-01 URL 被脱敏');
  assertNoSecrets(lines.join('\n'), 'SYNC-LOG-01');

  lines.length = 0;
  const updating = makeResource();
  makeDue(updating);
  fetchStub.handler = async () => textResponse('logged-s419\n');
  const updated = await resourceSync.syncDueResources({ logger });
  assert.equal(updated.updated, 1);
  const info = lines
    .map((line) => JSON.parse(line))
    .find((record) => record.message === '来源同步已更新');
  assert.equal(info.level, 'info');
  assert.equal(info.context.resourceId, updating.id);
  assert.equal(info.context.kind, 'raw');
});
