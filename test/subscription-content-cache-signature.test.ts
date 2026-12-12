// 签名逐项失配的 HTTP 证据（AC-05）：不是每次变化都能走管理更新（更新会主动清快照），
// 这里直接改临时库模拟「外部/隐藏同步」路径，专门验证签名失配不回退。
import assert from 'node:assert/strict';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  ageCache,
  createAggregateViaApi,
  deleteAggregateQuietly,
  readCacheRow,
  setAggregateRevision,
  setAggregateSlug,
  setAggregateToken,
  setSubscriptionEnabled,
} from './helpers/subscription-content-cache.ts';

const SOURCE = 'scf-sub-a';
const SOURCE_B = 'scf-sub-b';
const C0 = 'proxies:\n- name: scf-c0\n  type: ss\n';
const SNAP = 'c2Mtc25hcAo=';

type Stub = Awaited<ReturnType<typeof startSubstoreStub>>;
type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type HttpResult = {
  status: number;
  headers: Record<string, string>;
  text: string;
};

let stub: Stub = null;
let instance: Instance = null;
let sequence = 0;

function nextSlug(label: string) {
  sequence += 1;
  return `scf-sig-${label}-${sequence}`;
}

async function publicGet(
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return instance.request(pathname, { auth: false, ...options });
}

async function createAggregate(slug: string, subscriptions: string[] = [SOURCE]) {
  return createAggregateViaApi(instance, {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions,
  });
}

function expectFailedGeneration(res: HttpResult, label: string) {
  assert.equal(res.status, 502, `${label}: ${res.text}`);
  assert.equal(res.text, 'Format Unavailable', label);
  assert.equal(res.headers['x-subdeck-cache'], undefined, `${label} 不得回退`);
  assert.equal(res.headers['x-subdeck-cache-age'], undefined, label);
  assert.notEqual(res.text, C0, `${label} 不得返回旧快照正文`);
}

test.before(async () => {
  stub = await startSubstoreStub({
    subscriptions: [
      { name: SOURCE, source: 'remote', url: 'https://upstream.example/scf-a' },
      { name: SOURCE_B, source: 'remote', url: 'https://upstream.example/scf-b' },
    ],
  });
  instance = await startSyntheticInstance({
    preload: false,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
});

test.after(async () => {
  if (instance) await instance.dispose();
  if (stub) await stub.close();
});

test.afterEach(() => {
  stub.setBehavior(null);
  stub.resetRequests();
});

test('AC-05a/b/c：slug、revision、accessToken 单独变化后失配不回退且不写失败字段', async () => {
  const slug = nextSlug('base');
  const newSlug = nextSlug('renamed');
  const aggregate = await createAggregate(slug);
  try {
    stub.state.downloadBody = C0;
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    stub.setBehavior({ kind: 'http-error', status: 404 });

    setAggregateSlug(instance, aggregate.id, newSlug);
    stub.resetRequests();
    const oldLink = await publicGet(`/sub/${slug}`);
    assert.equal(oldLink.status, 404, '旧 slug 404');
    expectFailedGeneration(await publicGet(`/sub/${newSlug}`), 'slug 变化');
    assert.equal(readCacheRow(instance, aggregate.id, 'mihomo').last_failed_at, null);

    setAggregateSlug(instance, aggregate.id, slug);
    setAggregateRevision(instance, aggregate.id, 2);
    expectFailedGeneration(await publicGet(`/sub/${slug}`), 'revision 变化');
    assert.equal(readCacheRow(instance, aggregate.id, 'mihomo').last_failed_at, null);

    setAggregateToken(instance, aggregate.id, 'scf-access-token');
    expectFailedGeneration(
      await publicGet(`/sub/${slug}?token=scf-access-token`),
      'accessToken 变化',
    );
    assert.equal(readCacheRow(instance, aggregate.id, 'mihomo').last_failed_at, null);
  } finally {
    deleteAggregateQuietly(instance, aggregate.id);
    delete stub.state.downloadBody;
  }
});

test('AC-05d/e/h：格式与三个查询参数各自失配；clash 别名与 mihomo 共用快照', async () => {
  const slug = nextSlug('options');
  const aggregate = await createAggregate(slug);
  try {
    stub.state.downloadBodies = { ClashMeta: C0, V2Ray: SNAP };
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    stub.setBehavior({ kind: 'http-error', status: 404 });
    for (const key of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
      expectFailedGeneration(await publicGet(`/sub/${slug}?${key}=true`), `参数 ${key}`);
    }
    expectFailedGeneration(
      await publicGet(`/sub/${slug}?target=shadowrocket`),
      '其它格式不得拿 mihomo 快照',
    );
    ageCache(instance, aggregate.id, 'mihomo');
    const alias = await publicGet(`/sub/${slug}?target=clash`);
    assert.equal(alias.status, 200, 'clash 归一为 mihomo，共用快照');
    assert.equal(alias.text, C0);
    assert.equal(alias.headers['x-subdeck-format'], 'mihomo');
    assert.equal(alias.headers['x-subdeck-cache'], 'stale');
  } finally {
    deleteAggregateQuietly(instance, aggregate.id);
    delete stub.state.downloadBodies;
  }
});

test('AC-05f：停用成员后旧快照失配；恢复启用后旧快照重新命中', async () => {
  const slug = nextSlug('members');
  const aggregate = await createAggregate(slug, [SOURCE, SOURCE_B]);
  try {
    stub.state.downloadBody = C0;
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    const snapshot = readCacheRow(instance, aggregate.id, 'mihomo');

    await setSubscriptionEnabled(instance, SOURCE_B, false);
    stub.setBehavior({ kind: 'http-error', status: 404 });
    expectFailedGeneration(await publicGet(`/sub/${slug}`), '停用成员后');
    const afterDisable = readCacheRow(instance, aggregate.id, 'mihomo');
    assert.equal(afterDisable.content, snapshot.content, '失配不覆盖内容');
    assert.equal(afterDisable.last_failed_at, null, '失配不写失败字段');

    stub.setBehavior(null);
    await setSubscriptionEnabled(instance, SOURCE_B, true);
    stub.setBehavior({ kind: 'http-error', status: 404 });
    ageCache(instance, aggregate.id, 'mihomo');
    const restored = await publicGet(`/sub/${slug}`);
    assert.equal(restored.status, 200);
    assert.equal(restored.text, C0);
    assert.equal(restored.headers['x-subdeck-cache'], 'stale');
  } finally {
    stub.setBehavior(null);
    await setSubscriptionEnabled(instance, SOURCE_B, true);
    deleteAggregateQuietly(instance, aggregate.id);
    delete stub.state.downloadBody;
  }
});
