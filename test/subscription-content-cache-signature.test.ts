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
function requireCacheRow(aggregateId: number, formatId: string) {
  const row = readCacheRow(getInstance(), aggregateId, formatId);
  assert.ok(row, `缺少快照行 ${aggregateId}/${formatId}`);
  return row;
}

function nextSlug(label: string) {
  sequence += 1;
  return `scf-sig-${label}-${sequence}`;
}

async function publicGet(
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return getInstance().request(pathname, { auth: false, ...options });
}

async function createAggregate(slug: string, subscriptions: string[] = [SOURCE]) {
  return createAggregateViaApi(getInstance(), {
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
  getStub().setBehavior(null);
  getStub().resetRequests();
});

test('AC-05a/b/c：slug、revision、accessToken 单独变化后失配不回退且不写失败字段', async () => {
  const slug = nextSlug('base');
  const newSlug = nextSlug('renamed');
  const aggregate = await createAggregate(slug);
  try {
    getStub().state.downloadBody = C0;
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    getStub().setBehavior({ kind: 'http-error', status: 404 });

    setAggregateSlug(getInstance(), aggregate.id, newSlug);
    getStub().resetRequests();
    const oldLink = await publicGet(`/sub/${slug}`);
    assert.equal(oldLink.status, 404, '旧 slug 404');
    expectFailedGeneration(await publicGet(`/sub/${newSlug}`), 'slug 变化');
    assert.equal(requireCacheRow(aggregate.id, 'mihomo').last_failed_at, null);

    setAggregateSlug(getInstance(), aggregate.id, slug);
    setAggregateRevision(getInstance(), aggregate.id, 2);
    expectFailedGeneration(await publicGet(`/sub/${slug}`), 'revision 变化');
    assert.equal(requireCacheRow(aggregate.id, 'mihomo').last_failed_at, null);

    setAggregateRevision(getInstance(), aggregate.id, 1);
    setAggregateToken(getInstance(), aggregate.id, 'scf-access-token');
    expectFailedGeneration(
      await publicGet(`/sub/${slug}?token=scf-access-token`),
      'accessToken 变化',
    );
    assert.equal(requireCacheRow(aggregate.id, 'mihomo').last_failed_at, null);
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBody;
  }
});

test('AC-05d/e/h：格式与三个查询参数各自失配；clash 别名与 mihomo 共用快照', async () => {
  const slug = nextSlug('options');
  const aggregate = await createAggregate(slug);
  try {
    getStub().state.downloadBodies = { ClashMeta: C0, V2Ray: SNAP };
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    for (const key of ['includeUnsupportedProxy', 'prettyYaml', 'noFlow']) {
      expectFailedGeneration(await publicGet(`/sub/${slug}?${key}=true`), `参数 ${key}`);
    }
    expectFailedGeneration(
      await publicGet(`/sub/${slug}?target=shadowrocket`),
      '其它格式不得拿 mihomo 快照',
    );
    ageCache(getInstance(), aggregate.id, 'mihomo');
    const alias = await publicGet(`/sub/${slug}?target=clash`);
    assert.equal(alias.status, 200, 'clash 归一为 mihomo，共用快照');
    assert.equal(alias.text, C0);
    assert.equal(alias.headers['x-subdeck-format'], 'mihomo');
    assert.equal(alias.headers['x-subdeck-cache'], 'stale');
  } finally {
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBodies;
  }
});

test('AC-05f：停用成员后旧快照失配；恢复启用后旧快照重新命中', async () => {
  const slug = nextSlug('members');
  const aggregate = await createAggregate(slug, [SOURCE, SOURCE_B]);
  try {
    getStub().state.downloadBody = C0;
    assert.equal((await publicGet(`/sub/${slug}`)).status, 200);
    const snapshot = requireCacheRow(aggregate.id, 'mihomo');

    await setSubscriptionEnabled(getInstance(), SOURCE_B, false);
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    expectFailedGeneration(await publicGet(`/sub/${slug}`), '停用成员后');
    const afterDisable = requireCacheRow(aggregate.id, 'mihomo');
    assert.equal(afterDisable.content, snapshot.content, '失配不覆盖内容');
    assert.equal(afterDisable.last_failed_at, null, '失配不写失败字段');

    getStub().setBehavior(null);
    await setSubscriptionEnabled(getInstance(), SOURCE_B, true);
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    ageCache(getInstance(), aggregate.id, 'mihomo');
    const restored = await publicGet(`/sub/${slug}`);
    assert.equal(restored.status, 200);
    assert.equal(restored.text, C0);
    assert.equal(restored.headers['x-subdeck-cache'], 'stale');
  } finally {
    getStub().setBehavior(null);
    await setSubscriptionEnabled(getInstance(), SOURCE_B, true);
    deleteAggregateQuietly(getInstance(), aggregate.id);
    delete getStub().state.downloadBody;
  }
});
