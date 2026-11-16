// P3 Sub-Store adapter 契约测试：真实 src/substore.js 直连本机桩引擎（无外网）。
// 覆盖状态码映射、envelope/格式异常、超时、连接失败、访问密钥与隐藏链接联动。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-substore-adapter-'));
process.env.DATA_DIR = dataDir;
delete process.env.SUBSTORE_API_URL;

const { HttpError } = await import('../src/errors.js');
const {
  findHiddenSubscriptionLink,
  getSubscription,
  createSubscription,
  deleteSubscription,
  listSubscriptionDetails,
  listSubscriptionSummaries,
  previewSubscription,
  setSubStoreApiUrl,
  setSubscriptionEnabled,
  updateSubscription,
  fetchCollectionContent,
} = await import('../src/substore.js');
const {
  deleteSubscriptionAccessToken,
  getSubscriptionAccessToken,
  listSubscriptionStates,
  setSubscriptionAccessToken,
  setSubscriptionEnabled: persistSubscriptionEnabled,
} = await import('../src/db.js');
const { ensureSubscriptionLink } = await import('../src/modules/subscriptions/link.js');

const TOKEN = 'adapter-token-0123456789';

let stub = null;

test.before(async () => {
  stub = await startSubstoreStub();
  setSubStoreApiUrl(stub.origin);
});

test.after(async () => {
  if (stub) await stub.close();
  setSubStoreApiUrl('');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function seedSubscription(name, extra = {}) {
  stub.state.subscriptions.push({
    name,
    source: 'remote',
    url: 'https://upstream.example/sub',
    ...extra,
  });
}

async function expectHttpError(fn, status, messagePart) {
  await assert.rejects(fn, (err) => {
    assert.ok(err instanceof HttpError, `应为 HttpError，实际 ${err?.name}`);
    assert.equal(err.status, status);
    if (messagePart) assert.ok(err.message.includes(messagePart), err.message);
    return true;
  });
}

test('列表摘要只暴露密钥掩码，详情保留服务端 url，访问密钥不落前端字段', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
  });
  seedSubscription('alpha', { displayName: 'Alpha', tag: ['t1'] });
  setSubscriptionAccessToken('alpha', TOKEN);
  const summaries = await listSubscriptionSummaries();
  const summary = summaries.find((item) => item.name === 'alpha');
  assert.equal(summary.hasAccessToken, true);
  assert.ok(summary.accessTokenMask);
  assert.ok(!summary.accessTokenMask.includes(TOKEN));
  assert.equal(summary.url, undefined);
  assert.equal(summary.link, null);
  assert.ok(!JSON.stringify(summary).includes(TOKEN));
  const details = await listSubscriptionDetails();
  assert.equal(details.find((item) => item.name === 'alpha').url, 'https://upstream.example/sub');
  deleteSubscriptionAccessToken('alpha');
});

test('getSubscription 不存在返回 404，存在返回完整条目与隐藏链接信息', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
  });
  await expectHttpError(() => getSubscription('missing'), 404, '不存在');
  seedSubscription('beta');
  const subscription = await getSubscription('beta');
  assert.equal(subscription.name, 'beta');
  assert.equal(subscription.link, null);
});

test('创建成功写引擎并保存密钥；重名 409 且不调用上游 POST', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
    deleteSubscriptionAccessToken('gamma');
  });
  const created = await createSubscription({
    name: 'gamma',
    url: 'https://upstream.example/gamma',
    accessToken: TOKEN,
  });
  assert.equal(created.name, 'gamma');
  assert.equal(created.hasAccessToken, true);
  assert.ok(stub.state.subscriptions.some((item) => item.name === 'gamma'));
  assert.equal(getSubscriptionAccessToken('gamma'), TOKEN);
  stub.resetRequests();
  await expectHttpError(
    () => createSubscription({ name: 'gamma', url: 'https://upstream.example/gamma-2' }),
    409,
    '已存在',
  );
  assert.equal(stub.requestsFor('/api/subs').filter((entry) => entry.method === 'POST').length, 0);
});

test('输入校验：名称/地址/密钥长度返回 400，且不写引擎', async () => {
  stub.resetRequests();
  await expectHttpError(() => createSubscription({ name: '', url: 'https://a.example' }), 400);
  await expectHttpError(() => createSubscription({ name: 'bad url', url: 'not-a-url' }), 400);
  await expectHttpError(
    () => createSubscription({ name: 'short-token', url: 'https://a.example', accessToken: '123' }),
    400,
    '访问密钥',
  );
  assert.equal(stub.requestsFor('/api/subs').length, 0);
});

test('改名联动隐藏链接/密钥/启停状态', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
    deleteSubscriptionAccessToken('renamed');
    persistSubscriptionEnabled('renamed', true);
  });
  seedSubscription('old-name');
  setSubscriptionAccessToken('old-name', TOKEN);
  persistSubscriptionEnabled('old-name', false);
  const { link } = await ensureSubscriptionLink('old-name');
  assert.ok(link);
  const updated = await updateSubscription('old-name', { name: 'renamed' });
  assert.equal(updated.name, 'renamed');
  assert.equal(getSubscriptionAccessToken('renamed'), TOKEN);
  assert.equal(getSubscriptionAccessToken('old-name'), '');
  assert.equal(findHiddenSubscriptionLink('old-name'), null);
  assert.equal(findHiddenSubscriptionLink('renamed').id, link.id);
  const states = listSubscriptionStates();
  assert.equal(states.get('renamed'), false);
  assert.equal(states.has('old-name'), false);
});

test('删除订阅清理隐藏链接与密钥；停用状态持久化并反映到列表', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
  });
  seedSubscription('doomed');
  setSubscriptionAccessToken('doomed', TOKEN);
  await ensureSubscriptionLink('doomed');
  assert.ok(findHiddenSubscriptionLink('doomed'));
  await deleteSubscription('doomed');
  assert.equal(findHiddenSubscriptionLink('doomed'), null);
  assert.equal(getSubscriptionAccessToken('doomed'), '');
  await expectHttpError(() => setSubscriptionEnabled('doomed', false), 404);
  seedSubscription('toggle');
  await setSubscriptionEnabled('toggle', false);
  const summaries = await listSubscriptionSummaries();
  assert.equal(summaries.find((item) => item.name === 'toggle').enabled, false);
  await setSubscriptionEnabled('toggle', true);
});

test('预览返回 original/processed 数量', async (t) => {
  t.after(() => {
    stub.state.subscriptions = [];
  });
  seedSubscription('preview-src');
  const result = await previewSubscription({ name: 'preview-src', url: 'https://a.example' });
  assert.deepEqual(result, { originalCount: 2, processedCount: 1 });
  const previewRequests = stub.requestsFor('/api/preview/sub');
  assert.equal(previewRequests.length, 1);
  assert.equal(previewRequests[0].body.name, 'preview-src');
  assert.equal(previewRequests[0].body.source, 'remote');
});

test('组合下载拼接 target 与格式选项查询参数', async () => {
  stub.resetRequests();
  const content = await fetchCollectionContent('__subdeck_agg_1', 'ClashMeta', {
    includeUnsupportedProxy: true,
    prettyYaml: true,
    noFlow: true,
  });
  assert.ok(content.includes('target=ClashMeta'));
  const request = stub.requestsFor('/download/collection/')[0];
  assert.equal(
    request.search,
    '?target=ClashMeta&includeUnsupportedProxy=true&prettyYaml=true&noFlow=true',
  );
});

test('上游 4xx 映射：400/404/409/413/422→400，其它→502', async (t) => {
  t.after(() => stub.setBehavior(null));
  const cases = [
    [400, 400],
    [404, 404],
    [409, 409],
    [413, 413],
    [422, 400],
    [500, 502],
    [503, 502],
  ];
  for (const [upstream, expected] of cases) {
    stub.setBehavior({ kind: 'http-error', status: upstream, message: `stub-${upstream}` });
    await expectHttpError(() => getSubscription('any'), expected, `stub-${upstream}`);
  }
});

test('error.details 中的 4xx 参与映射，非法 details 回退 HTTP 状态', async (t) => {
  t.after(() => stub.setBehavior(null));
  stub.setBehavior({ kind: 'http-error', status: 502, message: 'detail-map', details: 422 });
  await expectHttpError(() => getSubscription('any'), 400, 'detail-map');
  stub.setBehavior({ kind: 'http-error', status: 502, message: 'detail-bad', details: 599 });
  await expectHttpError(() => getSubscription('any'), 502, 'detail-bad');
});

test('envelope/格式异常映射 502：非法 JSON、空响应、status 非 success', async (t) => {
  t.after(() => stub.setBehavior(null));
  stub.setBehavior({ kind: 'raw', body: 'not-json' });
  await expectHttpError(() => getSubscription('any'), 502, '返回格式异常');
  stub.setBehavior({ kind: 'raw', body: '' });
  await expectHttpError(() => getSubscription('any'), 502, '返回格式异常');
  stub.setBehavior({ kind: 'envelope-error', message: '引擎拒绝' });
  await expectHttpError(() => getSubscription('any'), 502, '引擎拒绝');
});

test('连接失败映射 502；未配置引擎映射 503', async () => {
  const closed = await startSubstoreStub();
  const closedOrigin = closed.origin;
  await closed.close();
  setSubStoreApiUrl(closedOrigin);
  try {
    await expectHttpError(() => getSubscription('any'), 502, '无法连接订阅引擎');
  } finally {
    setSubStoreApiUrl(stub.origin);
  }
  setSubStoreApiUrl('');
  try {
    await expectHttpError(() => getSubscription('any'), 503, '尚未启动');
  } finally {
    setSubStoreApiUrl(stub.origin);
  }
});

async function withShortTimeout(fn) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms, ...args) =>
    realSetTimeout(callback, Number(ms) >= 19_000 && Number(ms) <= 90_000 ? 40 : ms, ...args);
  try {
    return await fn();
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
}

test('请求超时映射 504，下载超时同样映射 504', async (t) => {
  t.after(() => stub.setBehavior(null));
  stub.setBehavior({ kind: 'delay', delayMs: 300 });
  await expectHttpError(() => withShortTimeout(() => getSubscription('any')), 504, '请求超时');
  await expectHttpError(
    () =>
      withShortTimeout(async () => {
        await fetchCollectionContent('slow-collection', 'ClashMeta');
      }),
    504,
    '请求超时',
  );
});

test('S3-6b 删除订阅时隐藏集合清理失败走注入 logger：warn 级、module=substore、带 aggregateId，不含 URL/token', async (t) => {
  const { createLogger } = await import('../src/infra/logger.js');
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  t.after(() => {
    stub.state.subscriptions = [];
    stub.state.behavior = null;
  });
  seedSubscription('s36b-doomed');
  await ensureSubscriptionLink('s36b-doomed');
  const link = findHiddenSubscriptionLink('s36b-doomed');
  stub.state.behavior = {
    kind: 'http-error',
    pathPrefix: '/api/collection/',
    status: 500,
    message: 'boom https://evil.s36b.example/p/s36b-path-tok?token=s36b-query-tok',
  };
  await deleteSubscription('s36b-doomed', { logger });
  assert.equal(findHiddenSubscriptionLink('s36b-doomed'), null);
  const [record] = lines.map((line) => JSON.parse(line));
  assert.equal(record.level, 'warn');
  assert.equal(record.module, 'substore');
  assert.equal(record.message, '清理隐藏订阅链接集合失败');
  assert.deepEqual(Object.keys(record.context).sort(), ['aggregateId', 'error']);
  assert.equal(record.context.aggregateId, link.id);
  const text = lines.join('\n');
  assert.ok(!text.includes('s36b-path-tok') && !text.includes('s36b-query-tok'));
  assert.ok(!text.includes('evil.s36b.example/p'));
});
