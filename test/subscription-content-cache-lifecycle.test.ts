// 代理订阅内容快照生命周期：冷却边界、重启、全停用/引擎 503、多格式/跨聚合隔离、清理。
// 真实 server.js + 本机桩引擎 + 临时 DATA_DIR；数据前缀 scf-。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  ageCache,
  cacheHeaderValues,
  createAggregateViaApi,
  deleteAggregateQuietly,
  insertLegacyAggregateRow,
  listCacheRows,
  readCacheRow,
  setSubscriptionEnabled,
  updateCacheFields,
} from './helpers/subscription-content-cache.ts';

const SOURCE = 'scf-sub-a';
const C0 = 'proxies:\n- name: scf-c0\n  type: ss\n';
const C1 = 'proxies:\n- name: scf-c1\n  type: ss\n';
const SHADOW = 'c2Mtc2hhZG93Cg==';

type Stub = Awaited<ReturnType<typeof startSubstoreStub>>;
type HelperInstance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type InstanceRequestOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceResponse = Awaited<ReturnType<HelperInstance['request']>>;
type Instance = Omit<HelperInstance, 'request'> & {
  request: (pathname: string, options?: InstanceRequestOptions) => Promise<InstanceResponse>;
};
type CacheRow = {
  aggregate_id: number;
  format_id: string;
  signature: string;
  content: string;
  cached_at: string;
  last_error: string | null;
  last_failed_at: string | null;
};
type AggregateRef = { id: number };
type IsolationWorld = { slugA: string; slugB: string; aggA: AggregateRef; hiddenSlug: string };

let stub: Stub | null = null;
let instance: Instance | null = null;
let sequence = 0;

// 批次 10j：模块级夹具在 before/after 装配；访问器给出非空视图（未启动即失败）。
function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

// 批次 10j：快照行在用例内必存在；缺失即失败（与直接解引用等价的显式守卫）。
function requireCacheRow(aggregateId: number, formatId: string): CacheRow {
  const row = readCacheRow(getInstance(), aggregateId, formatId);
  assert.ok(row, `缺少快照行 ${aggregateId}/${formatId}`);
  return row;
}

function failedAtOf(row: CacheRow): string {
  assert.ok(row.last_failed_at, '缺少 last_failed_at');
  return row.last_failed_at;
}

function nextSlug(label: string) {
  sequence += 1;
  return `scf-${label}-${sequence}`;
}

async function publicGet(pathname: string, options: InstanceRequestOptions = {}) {
  return getInstance().request(pathname, { auth: false, ...options });
}

async function createAggregate(slug: string, extra: Record<string, unknown> = {}) {
  return createAggregateViaApi(getInstance(), {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions: [SOURCE],
    ...extra,
  });
}

function engineCalls() {
  return getStub().requestsFor('/download/collection/').length;
}

function assertStale(res: InstanceResponse, content: string, label: string) {
  assert.equal(res.status, 200, `${label}: ${res.text}`);
  assert.equal(res.text, content, `${label} 正文`);
  assert.equal(res.headers['x-subdeck-cache'], 'stale', `${label} cache`);
  assert.match(String(res.headers['x-subdeck-cache-age']), /^\d+$/, `${label} Age`);
}

function setFailedAgo(aggregateId: number, formatId: string, seconds: number) {
  updateCacheFields(getInstance(), aggregateId, formatId, {
    last_failed_at: new Date(Date.now() - seconds * 1000).toISOString(),
  });
}

test.before(async () => {
  stub = await startSubstoreStub({
    subscriptions: [{ name: SOURCE, source: 'remote', url: 'https://upstream.example/scf' }],
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-lifecycle-'));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  instance = await startSyntheticInstance({
    preload: false,
    dataDir,
    env: { SUBSTORE_API_URL: getStub().origin },
  });
  // 批次 10j：测试进程与 server 进程并发写同一临时库；WAL + busy_timeout 消除
  // `database is locked` 竞争（仅测试临时库，不改生产 DB 配置；无固定等待/重试）。
  const walDb = new Database(getInstance().dbPath);
  walDb.exec('PRAGMA busy_timeout = 5000');
  walDb.exec('PRAGMA journal_mode = WAL');
  walDb.close();
  await getInstance().login();
});

test.after(async () => {
  try {
    if (instance) await getInstance().dispose();
  } finally {
    if (instance?.dataDir) fs.rmSync(instance.dataDir, { recursive: true, force: true });
    if (stub) await getStub().close();
  }
});

test.afterEach(() => {
  getStub().setBehavior(null);
  getStub().resetRequests();
});

test('AC-03：299 秒不触达、300/301 秒触达；成功清零；成功后立即失败重新冷却', async () => {
  const slug = nextSlug('cooldown');
  const aggregate = await createAggregate(slug);
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${slug}`);
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    ageCache(getInstance(), aggregate.id, 'mihomo');
    assertStale(await publicGet(`/sub/${slug}`), C0, '首次失败');
    const failedAt = failedAtOf(requireCacheRow(aggregate.id, 'mihomo'));
    assert.ok(Date.parse(failedAt) > 0);

    setFailedAgo(aggregate.id, 'mihomo', 299);
    const before299 = failedAtOf(requireCacheRow(aggregate.id, 'mihomo'));
    getStub().resetRequests();
    assertStale(await publicGet(`/sub/${slug}`), C0, '窗口内');
    assert.equal(engineCalls(), 0, '299 秒内不触达上游');
    assert.equal(
      failedAtOf(requireCacheRow(aggregate.id, 'mihomo')),
      before299,
      '冷却固定窗口不滑动续期',
    );

    for (const seconds of [300, 301]) {
      setFailedAgo(aggregate.id, 'mihomo', seconds);
      getStub().resetRequests();
      assertStale(await publicGet(`/sub/${slug}`), C0, `${seconds} 秒触达`);
      assert.equal(engineCalls(), 1, `${seconds} 秒应触达上游`);
      const row = requireCacheRow(aggregate.id, 'mihomo');
      assert.ok(Date.parse(failedAtOf(row)) > Date.now() - 5000, '窗口过后失败刷新时间');
    }

    setFailedAgo(aggregate.id, 'mihomo', 305);
    getStub().setBehavior(null);
    getStub().state.downloadBody = C1;
    const recovered = await publicGet(`/sub/${slug}`);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.text, C1);
    assert.deepEqual(cacheHeaderValues(recovered), { cache: 'fresh', age: undefined });
    const row = requireCacheRow(aggregate.id, 'mihomo');
    assert.equal(row.content, C1);
    assert.equal(row.last_error, null);
    assert.equal(row.last_failed_at, null);

    getStub().setBehavior({ kind: 'http-error', status: 500 });
    getStub().resetRequests();
    ageCache(getInstance(), aggregate.id, 'mihomo');
    assertStale(await publicGet(`/sub/${slug}`), C1, '成功后立即失败');
    assert.equal(engineCalls(), 1, '成功后无旧冷却，立即尝试上游');
    assert.ok(Date.parse(failedAtOf(requireCacheRow(aggregate.id, 'mihomo'))) > 0);
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-04：进程重启后快照仍在，窗口内/外均 stale；重启本身不清空', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-restart-'));
  const slug = nextSlug('restart');
  let first = null;
  let second = null;
  try {
    first = await startSyntheticInstance({
      preload: false,
      env: { SUBSTORE_API_URL: getStub().origin },
      dataDir,
      cleanup: false,
    });
    await first.login();
    const aggregate = await createAggregateViaApi(first, {
      slug,
      name: slug,
      kind: 'substore',
      subscriptions: [SOURCE],
    });
    getStub().state.downloadBody = C0;
    assert.equal((await first.request(`/sub/${slug}`, { auth: false })).text, C0);
    await first.dispose();

    second = await startSyntheticInstance({
      preload: false,
      env: { SUBSTORE_API_URL: getStub().origin },
      dataDir,
      cleanup: true,
    });
    await second.login();
    assert.ok(
      second.query.get('SELECT 1 AS found FROM subscription_content_cache WHERE aggregate_id = ?', [
        aggregate.id,
      ]),
      '重启后快照行保留',
    );
    const writer = new Database(second.dbPath);
    writer.exec('PRAGMA busy_timeout = 5000');
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    try {
      ageCache(second, aggregate.id, 'mihomo');
      writer
        .prepare('UPDATE subscription_content_cache SET last_failed_at = ? WHERE aggregate_id = ?')
        .run(new Date(Date.now() - 100_000).toISOString(), aggregate.id);
      assertStale(await second.request(`/sub/${slug}`, { auth: false }), C0, '重启后窗口内');
      writer
        .prepare('UPDATE subscription_content_cache SET last_failed_at = ? WHERE aggregate_id = ?')
        .run(new Date(Date.now() - 305_000).toISOString(), aggregate.id);
      assertStale(await second.request(`/sub/${slug}`, { auth: false }), C0, '重启后窗口外');
    } finally {
      writer.close();
    }
  } finally {
    if (first) await first.dispose();
    if (second) await second.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
    delete getStub().state.downloadBody;
  }
});

test('AC-06：全停用 503 先于冷却/快照；引擎 503 与引擎未启动可回退', async () => {
  const allDisabledSlug = nextSlug('alldisabled');
  const allDisabled = await createAggregate(allDisabledSlug);
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${allDisabledSlug}`);
    updateCacheFields(getInstance(), allDisabled.id, 'mihomo', {
      last_failed_at: new Date().toISOString(),
    });
    await setSubscriptionEnabled(getInstance(), SOURCE, false);
    getStub().resetRequests();
    const disabled = await publicGet(`/sub/${allDisabledSlug}`);
    assert.equal(disabled.status, 503, disabled.text);
    assert.equal(disabled.text, 'All Subscriptions Disabled');
    assert.equal(disabled.headers['x-subdeck-cache'], undefined);
    assert.equal(engineCalls(), 0, '全停用不触达引擎');
    assert.ok(readCacheRow(getInstance(), allDisabled.id, 'mihomo'), '快照行保留但不使用');
    await setSubscriptionEnabled(getInstance(), SOURCE, true);

    getStub().setBehavior({ kind: 'http-error', status: 503, pathPrefix: '/download/collection/' });
    ageCache(getInstance(), allDisabled.id, 'mihomo');
    const engine503 = await publicGet(`/sub/${allDisabledSlug}`);
    assertStale(engine503, C0, '引擎自身 503 按生成失败回退');
    assert.notEqual(engine503.text, 'All Subscriptions Disabled');
  } finally {
    await setSubscriptionEnabled(getInstance(), SOURCE, true);
    deleteAggregateQuietly(getInstance(), allDisabled.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-06：引擎未启动有快照回退 stale，无快照 502 Format Unavailable', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-noengine-'));
  const slug = nextSlug('noengine');
  const missingSlug = nextSlug('noengine-missing');
  let withEngine = null;
  let withoutEngine = null;
  try {
    withEngine = await startSyntheticInstance({
      preload: false,
      env: { SUBSTORE_API_URL: getStub().origin },
      dataDir,
      cleanup: false,
    });
    await withEngine.login();
    const aggregate = await createAggregateViaApi(withEngine, {
      slug,
      name: slug,
      kind: 'substore',
      subscriptions: [SOURCE],
    });
    getStub().state.downloadBody = C0;
    assert.equal((await withEngine.request(`/sub/${slug}`, { auth: false })).text, C0);
    updateCacheFields(withEngine, aggregate.id, 'mihomo', { last_failed_at: null });
    await withEngine.dispose();

    withoutEngine = await startSyntheticInstance({ preload: false, dataDir, cleanup: true });
    await withoutEngine.login();
    insertLegacyAggregateRow(withoutEngine, {
      slug: missingSlug,
      name: missingSlug,
      config: { subscriptions: [SOURCE] },
    });
    ageCache(withoutEngine, aggregate.id, 'mihomo');
    const stale = await withoutEngine.request(`/sub/${slug}`, { auth: false });
    assertStale(stale, C0, '引擎未启动 + 快照');
    const missing = await withoutEngine.request(`/sub/${missingSlug}`, { auth: false });
    assert.equal(missing.status, 502, missing.text);
    assert.equal(missing.text, 'Format Unavailable');
    assert.equal(missing.headers['x-subdeck-cache'], undefined);
  } finally {
    if (withEngine) await withEngine.dispose();
    if (withoutEngine) await withoutEngine.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
    delete getStub().state.downloadBody;
  }
});

async function seedMultiFormatWorld(slugA: string, slugB: string) {
  getStub().state.downloadBodies = { ClashMeta: C0, V2Ray: SHADOW };
  await publicGet(`/sub/${slugA}`);
  await publicGet(`/sub/${slugA}?target=shadowrocket`);
  await publicGet(`/sub/${slugB}`);
  const link = await getInstance().request(
    `/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}/actions/create-link`,
    { method: 'POST', body: {} },
  );
  assert.equal(link.status, 200, link.text);
  await publicGet(`/sub/${link.body.data.link.slug}`);
  return { hiddenId: link.body.data.link.id, hiddenSlug: link.body.data.link.slug };
}

// 批次 10j：聚合指定格式注入 404 的等价局部别名（与原内联 setBehavior 同一对象）。
function failAggregateFormat(aggregateId: number, target: string): void {
  getStub().setBehavior({
    kind: 'http-error',
    status: 404,
    collection: `__subdeck_agg_${aggregateId}`,
    target,
  });
}

async function assertMultiFormatIsolation({ slugA, slugB, aggA, hiddenSlug }: IsolationWorld) {
  const app = getInstance();
  const stub = getStub();
  failAggregateFormat(aggA.id, 'ClashMeta');
  stub.resetRequests();
  const aMihomoAgedAt = ageCache(app, aggA.id, 'mihomo');
  assertStale(await publicGet(`/sub/${slugA}`), C0, 'A/mihomo stale');
  assert.equal(engineCalls(), 1);

  stub.resetRequests();
  ageCache(app, aggA.id, 'shadowrocket');
  const aShadow = await publicGet(`/sub/${slugA}?target=shadowrocket`);
  assert.equal(aShadow.status, 200);
  assert.equal(aShadow.text, SHADOW);
  assert.equal(aShadow.headers['x-subdeck-cache'], 'fresh');
  assert.equal(engineCalls(), 1);

  stub.resetRequests();
  const aggB = app.query.get('SELECT id FROM aggregates WHERE slug = ?', [slugB]);
  const hiddenAgg = app.query.get('SELECT id FROM aggregates WHERE slug = ?', [hiddenSlug]);
  if (aggB) ageCache(app, aggB.id, 'mihomo');
  if (hiddenAgg) ageCache(app, hiddenAgg.id, 'mihomo');
  const bFresh = await publicGet(`/sub/${slugB}`);
  assert.equal(bFresh.headers['x-subdeck-cache'], 'fresh');
  assert.equal(bFresh.text, C0);
  const hFresh = await publicGet(`/sub/${hiddenSlug}`);
  assert.equal(hFresh.headers['x-subdeck-cache'], 'fresh');
  assert.equal(engineCalls(), 2, 'B 与 H 各自触达引擎');

  const aMihomoAfter = requireCacheRow(aggA.id, 'mihomo');
  assert.equal(aMihomoAfter.content, C0);
  assert.equal(aMihomoAfter.cached_at, aMihomoAgedAt);
  assert.equal(requireCacheRow(aggA.id, 'shadowrocket').content, SHADOW);

  failAggregateFormat(aggA.id, 'V2Ray');
  stub.resetRequests();
  ageCache(app, aggA.id, 'shadowrocket');
  assertStale(await publicGet(`/sub/${slugA}?target=shadowrocket`), SHADOW, 'A/shadowrocket stale');
  const aMihomoUntouched = requireCacheRow(aggA.id, 'mihomo');
  assert.equal(aMihomoUntouched.content, C0);
  assert.equal(aMihomoUntouched.cached_at, aMihomoAgedAt);

  stub.setBehavior(null);
  updateCacheFields(app, aggA.id, 'shadowrocket', {
    last_failed_at: null,
    last_error: null,
  });
  setFailedAgo(aggA.id, 'mihomo', 0);
  stub.resetRequests();
  assertStale(await publicGet(`/sub/${slugA}`), C0, 'A/mihomo 冷却');
  assert.equal(engineCalls(), 0);
  if (aggB) ageCache(app, aggB.id, 'mihomo');
  await Promise.all([publicGet(`/sub/${slugA}?target=shadowrocket`), publicGet(`/sub/${slugB}`)]);
  assert.equal(engineCalls(), 2, 'A/mihomo 冷却不阻塞其它格式/聚合');
}

test('AC-07：多格式/跨聚合/隐藏链接隔离；删除 A 不影响 B/H', async () => {
  const slugA = nextSlug('multi-a');
  const slugB = nextSlug('multi-b');
  const aggA = await createAggregate(slugA);
  const aggB = await createAggregate(slugB);
  let hiddenId = 0;
  try {
    const hidden = await seedMultiFormatWorld(slugA, slugB);
    hiddenId = hidden.hiddenId;
    await assertMultiFormatIsolation({ slugA, slugB, aggA, ...hidden });
    await deleteAggregateQuietly(getInstance(), aggA.id);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 0, '删除 A 级联清理');
    assert.equal(listCacheRows(getInstance(), aggB.id).length, 1, 'B 快照保留');
    assert.equal(readCacheRow(getInstance(), hiddenId, 'mihomo') !== null, true, 'H 快照保留');
  } finally {
    deleteAggregateQuietly(getInstance(), aggA.id);
    deleteAggregateQuietly(getInstance(), aggB.id);
    deleteAggregateQuietly(getInstance(), hiddenId);
    delete getStub().state.downloadBodies;
  }
});

async function toggleAggregateEnabled(aggregateId: number, enabled: boolean) {
  const current = await getInstance().request(`/api/v1/aggregates/${aggregateId}`);
  const result = await getInstance().request(`/api/v1/aggregates/${aggregateId}/enabled`, {
    method: 'PUT',
    headers: { 'if-match': current.headers.etag },
    body: { enabled },
  });
  assert.equal(result.status, 200, result.text);
}

async function saveSameAggregateEdit(aggregateId: number) {
  const detail = await getInstance().request(`/api/v1/aggregates/${aggregateId}`);
  const current = detail.body.data;
  const saved = await getInstance().request(`/api/v1/aggregates/${aggregateId}`, {
    method: 'PUT',
    headers: { 'if-match': detail.headers.etag },
    body: { name: current.name, config: current.config },
  });
  assert.equal(saved.status, 200, saved.text);
}

test('AC-08：保存编辑/启停清空该聚合快照，其他聚合不变', async () => {
  const slugA = nextSlug('clear-a');
  const slugB = nextSlug('clear-b');
  const aggA = await createAggregate(slugA);
  const aggB = await createAggregate(slugB);
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${slugA}`);
    await publicGet(`/sub/${slugA}?target=shadowrocket`);
    await publicGet(`/sub/${slugB}`);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 2);
    assert.equal(listCacheRows(getInstance(), aggB.id).length, 1);

    await toggleAggregateEnabled(aggA.id, false);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 0, '启停清空 A');
    assert.equal(listCacheRows(getInstance(), aggB.id).length, 1, 'B 不变');

    getStub().setBehavior({ kind: 'http-error', status: 404 });
    const afterClear = await publicGet(`/sub/${slugA}`);
    assert.equal(afterClear.status, 404, 'A 已停用 → 404');
    assert.equal(afterClear.headers['x-subdeck-cache'], undefined);

    await toggleAggregateEnabled(aggA.id, true);
    getStub().setBehavior(null);
    await publicGet(`/sub/${slugA}`);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 1);

    await saveSameAggregateEdit(aggA.id);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 0, '保存编辑清空 A');
    assert.equal(listCacheRows(getInstance(), aggB.id).length, 1, 'B 仍不变');

    await publicGet(`/sub/${slugA}`);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 1);
    await deleteAggregateQuietly(getInstance(), aggA.id);
    assert.equal(listCacheRows(getInstance(), aggA.id).length, 0, '删除 A 级联');
    assert.equal(listCacheRows(getInstance(), aggB.id).length, 1, 'B 仍不变');
  } finally {
    deleteAggregateQuietly(getInstance(), aggA.id);
    deleteAggregateQuietly(getInstance(), aggB.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-05 补充：隐藏链接同步令牌不增 revision 也失配；不同 Host 命中同一快照', async () => {
  const slug = nextSlug('signature-extra');
  const aggregate = await createAggregate(slug);
  let hiddenId = 0;
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${slug}`);
    const snapshot = readCacheRow(getInstance(), aggregate.id, 'mihomo');
    assert.ok(snapshot);
    const link = await getInstance().request(
      `/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}/actions/create-link`,
      { method: 'POST', body: {} },
    );
    hiddenId = link.body.data.link.id;
    await publicGet(`/sub/${link.body.data.link.slug}`);
    const hiddenSnapshot = readCacheRow(getInstance(), hiddenId, 'mihomo');
    assert.ok(hiddenSnapshot);

    const token = await getInstance().request(
      `/api/v1/subscriptions/${subscriptionIdForName(SOURCE)}`,
      {
        method: 'PUT',
        body: { accessToken: 'scf-hidden-token' },
      },
    );
    assert.equal(token.status, 200, token.text);
    const revisionBefore = await getInstance().request(`/api/v1/aggregates/${hiddenId}`);
    assert.equal(revisionBefore.body.data.revision, 1, '同步令牌不增 revision');
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    const afterToken = await getInstance().request(`/sub/${link.body.data.link.slug}`, {
      auth: false,
      headers: { 'x-access-token': 'scf-hidden-token' },
    });
    assert.equal(afterToken.status, 502, '令牌变化后旧快照签名失配，不回退');

    getStub().setBehavior({ kind: 'http-error', status: 404 });
    const hostOne = await publicGet(`/sub/${slug}`);
    const hostTwo = await getInstance().request(`/sub/${slug}`, {
      auth: false,
      headers: { host: 'other.example' },
    });
    assert.equal(hostOne.status, 200, 'publicBaseUrl 不入签名：不同 Host 命中同一快照');
    assert.equal(hostTwo.status, 200);
    assert.equal(hostOne.text, hostTwo.text);
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    deleteAggregateQuietly(getInstance(), hiddenId);
    delete getStub().state.downloadBody;
  }
});
