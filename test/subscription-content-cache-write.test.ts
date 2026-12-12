/* 公开订阅内容未变化时只续期 cached_at，不重复全量写 content。 */
import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  ageCache,
  createAggregateViaApi,
  deleteAggregateQuietly,
  readCacheRow,
} from './helpers/subscription-content-cache.ts';

const SOURCE = 'scf-w-source';
const C0 = 'proxies:\n- name: scf-w0\n  type: ss\n';
const C1 = 'proxies:\n- name: scf-w1\n  type: ss\n';

type Stub = Awaited<ReturnType<typeof startSubstoreStub>>;
type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type CacheRow = {
  aggregate_id: number;
  format_id: string;
  signature: string;
  content: string;
  cached_at: string;
  last_error: string | null;
  last_failed_at: string | null;
};

let stub: Stub = null;
let instance: Instance = null;

test.before(async () => {
  stub = await startSubstoreStub({
    subscriptions: [{ name: SOURCE, source: 'remote', url: 'https://upstream.example/scf-w' }],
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

async function createAndGet(slug: string) {
  const aggregate = await createAggregateViaApi(instance, {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions: [SOURCE],
  });
  const res = await instance.request(`/sub/${slug}`, { auth: false });
  assert.equal(res.status, 200, res.text);
  return aggregate;
}

function installContentWriteSpy() {
  const db = new Database(instance.dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('CREATE TABLE cache_write_spy (n INTEGER NOT NULL)');
  db.exec('INSERT INTO cache_write_spy (n) VALUES (0)');
  db.exec(
    `CREATE TRIGGER spy_content_update AFTER UPDATE OF content ON subscription_content_cache
     BEGIN UPDATE cache_write_spy SET n = n + 1; END`,
  );
  return {
    count: () => (db.prepare('SELECT n FROM cache_write_spy').get() as { n: number }).n,
    close: () => {
      db.exec('DROP TRIGGER IF EXISTS spy_content_update');
      db.exec('DROP TABLE IF EXISTS cache_write_spy');
      db.close();
    },
  };
}

test('内容未变化：第二次请求只续期 cached_at，不 UPDATE content', async () => {
  const slug = 'scf-write-unchanged';
  stub.state.downloadBody = C0;
  const aggregate = await createAndGet(slug);
  try {
    const before = readCacheRow(instance, aggregate.id, 'mihomo') as CacheRow;
    const spy = installContentWriteSpy();
    try {
      stub.resetRequests();
      const cached = await instance.request(`/sub/${slug}`, { auth: false });
      assert.equal(cached.status, 200, cached.text);
      assert.equal(cached.text, C0);
      assert.equal(cached.headers['x-subdeck-cache'], 'fresh');
      assert.equal(
        stub.requestsFor('/download/collection/').length,
        0,
        '30 秒 TTL 内不得触达订阅引擎',
      );
      assert.equal(spy.count(), 0, 'TTL 内不得重写 content');

      ageCache(instance, aggregate.id, 'mihomo');
      const second = await instance.request(`/sub/${slug}`, { auth: false });
      assert.equal(second.status, 200, second.text);
      assert.equal(stub.requestsFor('/download/collection/').length, 1, 'TTL 过期后重新生成一次');
      assert.equal(spy.count(), 0, '内容未变化不得重写 content');
    } finally {
      spy.close();
    }
    const after = readCacheRow(instance, aggregate.id, 'mihomo') as CacheRow;
    assert.equal(after.content, C0);
    assert.ok(Date.parse(after.cached_at) > Date.parse(before.cached_at), 'cached_at 续期');
  } finally {
    stub.state.downloadBody = undefined;
    await deleteAggregateQuietly(instance, aggregate.id);
  }
});

test('内容变化：正常重写 content 并更新快照', async () => {
  const slug = 'scf-write-changed';
  stub.state.downloadBody = C0;
  const aggregate = await createAndGet(slug);
  try {
    const spy = installContentWriteSpy();
    try {
      stub.state.downloadBody = C1;
      ageCache(instance, aggregate.id, 'mihomo');
      const second = await instance.request(`/sub/${slug}`, { auth: false });
      assert.equal(second.status, 200, second.text);
      assert.equal(second.text, C1);
      assert.ok(spy.count() >= 1, '内容变化应重写 content');
    } finally {
      spy.close();
    }
    assert.equal(readCacheRow(instance, aggregate.id, 'mihomo').content, C1);
  } finally {
    stub.state.downloadBody = undefined;
    await deleteAggregateQuietly(instance, aggregate.id);
  }
});
