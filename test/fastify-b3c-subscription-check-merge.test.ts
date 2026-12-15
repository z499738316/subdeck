/*
 * F3 后端检查项：概览/详情输出 mergeSources，source 优先使用显式来源（本地保留 URL 不误判远程）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3c, createB3cApp, json } from './helpers/b3c-app.ts';
import { createSubstoreStub } from './helpers/b3c-stubs.ts';
import { firstUrlLine, urlLines } from '../src/modules/b3c/subscription/helpers.js';

type B3cContext = Awaited<ReturnType<typeof createB3cApp>>;
type Inventory = {
  subscriptionId: string;
  name: string;
  source: string;
  mergeSources: string;
  status: string;
  statusLabel: string;
  [key: string]: unknown;
};

const SUBS = [
  {
    name: '远程合并',
    displayName: '远程合并',
    source: 'remote',
    url: 'https://a.example.test/sub',
    mergeSources: 'localFirst',
  },
  {
    name: '本地保留URL',
    displayName: '本地保留URL',
    source: 'local',
    url: 'https://kept.example.test/old',
    content: 'local-content',
  },
  {
    name: '旧数据有URL',
    displayName: '旧数据有URL',
    url: 'https://legacy.example.test/sub',
  },
  { name: '旧数据无URL', displayName: '旧数据无URL', url: '' },
  {
    name: '非法优先级',
    displayName: '非法优先级',
    source: 'remote',
    url: 'https://bad.example.test/sub',
    mergeSources: 'bad',
  },
  {
    name: '旧数据CR多地址',
    displayName: '旧数据CR多地址',
    source: 'remote',
    url: 'https://one.example.test/sub\rhttps://two.example.test/sub',
  },
];

async function setup(t: TestContext) {
  const substore = createSubstoreStub(SUBS);
  const ctx = await createB3cApp({ substoreClient: substore });
  t.after(() => closeB3c(ctx));
  return { ctx, substore };
}

function itemNamed(items: Inventory[], name: string): Inventory {
  const item = items.find((entry) => entry.name === name);
  assert.ok(item, `缺少检查项 ${name}`);
  return item;
}

function assertOverviewItems(items: Inventory[]) {
  const merged = itemNamed(items, '远程合并');
  assert.equal(merged.source, 'remote');
  assert.equal(merged.mergeSources, 'localFirst');
  assert.notEqual(merged.status, 'local');

  const localUrl = itemNamed(items, '本地保留URL');
  assert.equal(localUrl.source, 'local', '本地保留 URL 不得误判为 remote');
  assert.equal(localUrl.mergeSources, '');
  assert.equal(localUrl.status, 'local');
  assert.equal(localUrl.statusLabel, '本地');

  const legacyUrl = itemNamed(items, '旧数据有URL');
  assert.equal(legacyUrl.source, 'remote');
  assert.equal(legacyUrl.mergeSources, '');

  const legacyLocal = itemNamed(items, '旧数据无URL');
  assert.equal(legacyLocal.source, 'local');

  const invalidMerge = itemNamed(items, '非法优先级');
  assert.equal(invalidMerge.source, 'remote');
  assert.equal(invalidMerge.mergeSources, '');

  const crMulti = itemNamed(items, '旧数据CR多地址');
  assert.equal(crMulti.multiAddress, true, '单独 CR 多地址与 firstUrlLine 口径一致');
}

async function assertDetailItems(ctx: B3cContext, items: Inventory[]) {
  for (const name of ['远程合并', '本地保留URL']) {
    const expected = itemNamed(items, name);
    const res = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/subscription-checks/${expected.subscriptionId}`,
      headers: { cookie: ctx.cookie },
    });
    assert.equal(res.statusCode, 200, res.payload);
    const detailItem = json(res).data.item as Inventory;
    assert.equal(detailItem.name, name);
    assert.equal(detailItem.source, expected.source);
    assert.equal(detailItem.mergeSources, expected.mergeSources);
    assert.equal(Object.hasOwn(detailItem, 'mergeSources'), true);
  }
}

test('F3 订阅检查概览/详情输出 mergeSources，本地保留 URL 仍判 local', async (t) => {
  const { ctx } = await setup(t);
  const overview = await ctx.request('GET', '/api/v1/subscription-checks/overview');
  assert.equal(overview.statusCode, 200, overview.payload);
  const items = json(overview).data as Inventory[];
  assert.equal(items.length, SUBS.length);
  assertOverviewItems(items);
  for (const item of items) {
    assert.equal(Object.hasOwn(item, 'mergeSources'), true, `${item.name} 缺少 mergeSources`);
  }
  await assertDetailItems(ctx, items);
});

test('安全返工：firstUrlLine 与 urlLines 对 CR/CRLF 分行口径一致', () => {
  const cr = 'https://one.example.test/sub\rhttps://two.example.test/sub';
  assert.equal(firstUrlLine(cr), 'https://one.example.test/sub');
  assert.deepEqual(urlLines('https://one.example.test/sub\r\n\r\nhttps://two.example.test/sub'), [
    'https://one.example.test/sub',
    'https://two.example.test/sub',
  ]);
});
