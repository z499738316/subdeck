/*
 * S4-13 C1：订阅/组合订阅归一化与 CRUD request 契约特征测试。
 *
 * - 只 import base（471c6b6）已有的 src/substore.js、src/db.js 与现有 stub；
 *   不 import C2 新目录。base 裸树（git archive，无 node_modules）可直接运行。
 * - 归一化与 CRUD/request 函数全部留守根文件（C2 不搬），本组锁住它们在
 *   拆分前后的请求方法、编码路径、请求体与上游失败副作用。
 * - 合成名称带 s413-crud- 前缀，URL 用 *.example.test；临时 DATA_DIR 用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s413crud-'));
process.env.DATA_DIR = dataDir;
delete process.env.SUBSTORE_API_URL;

const { db, setSubscriptionAccessToken } = await import('../src/db.js');
const {
  createCollection,
  createSubscription,
  deleteCollection,
  deleteSubscription,
  getSubscription,
  listCollections,
  listCollectionSummaries,
  listSubscriptionDetails,
  listSubscriptionSummaries,
  listSubscriptions,
  previewSubscription,
  setSubStoreApiUrl,
  subscriptionAccessTokenForLink,
  updateCollection,
  updateSubscription,
} = await import('../src/substore.js');
const { ensureSubscriptionLink } = await import('../src/modules/subscriptions/link.js');

let stub = null;

test.before(async () => {
  stub = await startSubstoreStub();
  setSubStoreApiUrl(stub.origin);
});

test.after(async () => {
  if (stub) await stub.close();
  setSubStoreApiUrl('');
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function resetWorld() {
  db.exec(
    'DELETE FROM aggregates; DELETE FROM subscription_access_tokens; DELETE FROM subscription_states;',
  );
  stub.state.subscriptions = [];
  stub.state.collections = [];
  stub.setBehavior(null);
  stub.resetRequests();
}

function withCleanWorld(t) {
  resetWorld();
  t.after(resetWorld);
}

function writes() {
  return stub.state.requests.filter((entry) => entry.method !== 'GET');
}

function lastWrite() {
  const list = writes();
  return list[list.length - 1];
}

/* ------------------------------------------------------------------ */
/* N1 subscription create 归一化请求体                                  */
/* ------------------------------------------------------------------ */

test('N1 最小 remote 创建：12 个规范字段与默认值，accessToken/未知字段不转发', async (t) => {
  withCleanWorld(t);
  await createSubscription({
    name: 's413-crud-min',
    url: 'https://s413-crud.example.test/min',
    accessToken: 's413-crud-token',
    unknownField: 's413-crud-unknown',
  });
  const request = lastWrite();
  assert.equal(request.method, 'POST');
  assert.equal(request.pathname, '/api/subs');
  assert.equal(request.search, '');
  assert.deepEqual(request.body, {
    name: 's413-crud-min',
    displayName: '',
    remark: '',
    source: 'remote',
    url: 'https://s413-crud.example.test/min',
    content: '',
    ua: '',
    subUserinfo: '',
    noCache: false,
    noFlow: false,
    mergeSources: '',
    tag: [],
    process: [],
  });
});

test('N1 全字段创建：空白文本归一、Boolean 语义、tag trim/filter、process 原样', async (t) => {
  withCleanWorld(t);
  const processValue = [{ type: 'Script Operator', name: 's413-crud-script' }];
  await createSubscription({
    name: 's413-crud-full',
    displayName: '  显示名  ',
    remark: '  备注  ',
    source: 'remote',
    url: '  https://s413-crud.example.test/full  ',
    content: '  本地内容原样保留首尾空白  ',
    ua: '  s413-ua  ',
    subUserinfo: '  upload=1  ',
    noCache: 'truthy-string',
    noFlow: 0,
    mergeSources: 'remoteFirst',
    tag: ['  a  ', '', null, 'b'],
    process: processValue,
  });
  assert.deepEqual(lastWrite().body, {
    name: 's413-crud-full',
    displayName: '显示名',
    remark: '备注',
    source: 'remote',
    url: 'https://s413-crud.example.test/full',
    content: '  本地内容原样保留首尾空白  ',
    ua: 's413-ua',
    subUserinfo: 'upload=1',
    noCache: true,
    noFlow: false,
    mergeSources: 'remoteFirst',
    tag: ['a', 'b'],
    process: processValue,
  });
});

test('N1 local 创建可无 url；remote 空 url + mergeSources 合法；缺两者 400', async (t) => {
  withCleanWorld(t);
  await createSubscription({ name: 's413-crud-local', source: 'local', content: 'proxies: []' });
  assert.equal(lastWrite().body.source, 'local');
  assert.equal(lastWrite().body.url, '');
  await createSubscription({ name: 's413-crud-merge', mergeSources: 'localFirst' });
  assert.equal(lastWrite().body.mergeSources, 'localFirst');
  await assert.rejects(
    createSubscription({ name: 's413-crud-no-url', source: 'remote' }),
    /远程订阅必须填写订阅地址/,
  );
});

/* ------------------------------------------------------------------ */
/* N2 update 省略字段与特殊名称编码                                      */
/* ------------------------------------------------------------------ */

test('N2 update 只写出现的字段；空对象不补默认；特殊名称完整编码', async (t) => {
  withCleanWorld(t);
  const special = 's413-crud sp?&#%';
  stub.state.subscriptions.push({
    name: special,
    source: 'remote',
    url: 'https://s413.example.test/u',
  });
  await updateSubscription(special, {});
  assert.deepEqual(lastWrite().body, {}, '空对象不补创建默认值');
  await updateSubscription(special, { remark: '  只改备注  ' });
  assert.deepEqual(lastWrite().body, { remark: '只改备注' });
  await updateSubscription(special, { name: 's413-crud-renamed' });
  assert.deepEqual(lastWrite().body, { name: 's413-crud-renamed' });
  assert.equal(lastWrite().pathname, `/api/sub/${special}`);
  assert.equal(lastWrite().search, '', '特殊字符不得变成 query/fragment');
  assert.equal(lastWrite().method, 'PATCH');
});

/* ------------------------------------------------------------------ */
/* N3 非法/边界输入：写上游前 400                                        */
/* ------------------------------------------------------------------ */

test('N3 名称/displayName/tag/process/mergeSources 边界与非法值', async (t) => {
  withCleanWorld(t);
  const url = 'https://s413.example.test/n3';
  const name128 = `s413-crud-${'n'.repeat(118)}`;
  assert.equal(name128.length, 128);
  await createSubscription({ name: name128, url });
  await assert.rejects(createSubscription({ name: 'n'.repeat(129), url }), /不能超过 128/);
  await assert.rejects(createSubscription({ name: 's413-crud/bad', url }), /不能包含/);
  await assert.rejects(createSubscription({ name: '   ', url }), /不能为空/);
  await createSubscription({ name: 's413-crud-dn200', url, displayName: 'd'.repeat(200) });
  await assert.rejects(
    createSubscription({ name: 's413-crud-dn201', url, displayName: 'd'.repeat(201) }),
    /字段内容过长/,
  );
  await assert.rejects(
    createSubscription({ name: 's413-crud-tag', url, tag: 'a' }),
    /标签必须是数组/,
  );
  await assert.rejects(
    createSubscription({ name: 's413-crud-proc', url, process: 'x' }),
    /处理流程必须是 JSON 数组/,
  );
  await assert.rejects(
    createSubscription({ name: 's413-crud-merge-bad', url, mergeSources: 'newest' }),
    /未知的合并来源方式/,
  );
  await assert.rejects(
    createSubscription({ name: 's413-crud-text-max', url, remark: 'r'.repeat(2001) }),
    /字段内容过长/,
  );
  assert.equal(writes().length, 2, '只有两次合法创建到达上游');
  await createSubscription({
    name: 's413-crud-tag100',
    url,
    tag: Array.from({ length: 120 }, (_, i) => `t${i}`),
  });
  assert.equal(lastWrite().body.tag.length, 100, 'tag 截断 100');
});

/* ------------------------------------------------------------------ */
/* N4 collection 归一化 + CRUD + 重名 409                                */
/* ------------------------------------------------------------------ */

test('N4 组合订阅创建/更新/删除的请求方法、编码路径与请求体', async (t) => {
  withCleanWorld(t);
  await createCollection({ name: 's413-crud-col', subscriptions: ['  a  ', '', 'b'] });
  assert.deepEqual(lastWrite(), {
    method: 'POST',
    pathname: '/api/collections',
    search: '',
    body: {
      name: 's413-crud-col',
      displayName: '',
      remark: '',
      subscriptions: ['a', 'b'],
      process: [],
      firstSubFlow: false,
      noFlow: false,
      tag: [],
    },
  });
  await createCollection({
    name: 's413-crud-col2',
    displayName: ' d ',
    remark: ' r ',
    subscriptions: ['a'],
    process: [{ name: 'x' }],
    firstSubFlow: 1,
    noFlow: '',
    tag: [' t '],
  });
  assert.deepEqual(lastWrite().body, {
    name: 's413-crud-col2',
    displayName: 'd',
    remark: 'r',
    subscriptions: ['a'],
    process: [{ name: 'x' }],
    firstSubFlow: true,
    noFlow: false,
    tag: ['t'],
  });
  const special = 's413-crud col?&#%';
  stub.state.collections.push({ name: special, subscriptions: ['a'] });
  await updateCollection(special, { remark: 'r2' });
  assert.equal(lastWrite().pathname, `/api/collection/${special}`);
  assert.equal(lastWrite().search, '');
  assert.deepEqual(lastWrite().body, { remark: 'r2' });
  await deleteCollection(special);
  assert.equal(lastWrite().method, 'DELETE');
  assert.equal(lastWrite().pathname, `/api/collection/${special}`);
  await listCollections();
  await listCollectionSummaries();
  const paths = stub.state.requests.map((entry) => `${entry.method} ${entry.pathname}`);
  assert.ok(paths.includes('GET /api/collections'));
});

test('N4 订阅/组合订阅重名 409 且不写上游', async (t) => {
  withCleanWorld(t);
  await createSubscription({ name: 's413-crud-dup', url: 'https://s413.example.test/dup' });
  await createCollection({ name: 's413-crud-dup-col', subscriptions: ['a'] });
  const writeCount = writes().length;
  await assert.rejects(
    createSubscription({ name: 's413-crud-dup', url: 'https://s413.example.test/dup2' }),
    /已存在/,
  );
  await assert.rejects(
    createCollection({ name: 's413-crud-dup-col', subscriptions: ['b'] }),
    /已存在/,
  );
  stub.state.subscriptions.push({ name: 's413-crud-other', source: 'remote' });
  stub.state.collections.push({ name: 's413-crud-other-col', subscriptions: [] });
  await assert.rejects(updateSubscription('s413-crud-other', { name: 's413-crud-dup' }), /已存在/);
  await assert.rejects(
    updateCollection('s413-crud-other-col', { name: 's413-crud-dup-col' }),
    /已存在/,
  );
  assert.equal(writes().length, writeCount, '重名预检失败不得产生任何上游写');
});

/* ------------------------------------------------------------------ */
/* N5 get/list/delete 方法路径                                           */
/* ------------------------------------------------------------------ */

test('N5 get 经列表查找；各列表方法与删除路径精确', async (t) => {
  withCleanWorld(t);
  const special = 's413-crud del?&#%';
  stub.state.subscriptions.push(
    { name: special, source: 'remote', url: 'https://s413.example.test/del' },
    { name: 's413-crud-b', source: 'remote', url: 'https://s413.example.test/b' },
  );
  const found = await getSubscription(special);
  assert.equal(found.name, special);
  await assert.rejects(getSubscription('s413-crud-missing'), /不存在/);
  assert.equal(
    stub.state.requests.every((entry) => entry.pathname === '/api/subs' && entry.method === 'GET'),
    true,
    'get 不请求 /api/sub/:name',
  );
  await listSubscriptions();
  await listSubscriptionDetails();
  await listSubscriptionSummaries();
  // S-33 删除联动返回契约：无引用聚合时计数为 0，字段始终存在。
  const deleted = await deleteSubscription(special);
  assert.deepEqual(deleted, { clearedAggregates: 0 });
  const deletion = lastWrite();
  assert.equal(deletion.method, 'DELETE');
  assert.equal(deletion.pathname, `/api/sub/${special}`);
  assert.equal(deletion.search, '');
});

/* ------------------------------------------------------------------ */
/* N6 preview 契约                                                       */
/* ------------------------------------------------------------------ */

test('N6 preview 默认 name/source/process 可被规范化输入覆盖；target=JSON', async (t) => {
  withCleanWorld(t);
  await previewSubscription({ url: 'https://s413.example.test/p' });
  let request = lastWrite();
  assert.equal(request.pathname, '/api/preview/sub');
  assert.equal(request.search, '?target=JSON');
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.body, {
    name: 'preview',
    source: 'remote',
    process: [],
    url: 'https://s413.example.test/p',
  });
  await previewSubscription({
    name: 's413-crud-preview',
    source: 'local',
    content: 'x',
    process: [{ name: 'p' }],
    displayName: ' d ',
  });
  request = lastWrite();
  assert.equal(request.body.name, 's413-crud-preview');
  assert.equal(request.body.source, 'local');
  assert.equal(request.body.displayName, 'd');
  assert.deepEqual(request.body.process, [{ name: 'p' }]);
});

/* ------------------------------------------------------------------ */
/* N7 上游写失败无副作用                                                 */
/* ------------------------------------------------------------------ */

test('N7 create 失败不保存 token；update 失败不改名 token/隐藏配置', async (t) => {
  withCleanWorld(t);
  stub.setBehavior({
    kind: 'http-error',
    pathPrefix: '/api/subs',
    status: 400,
    message: 's413-crud-bad',
  });
  await assert.rejects(
    createSubscription({
      name: 's413-crud-fail',
      url: 'https://s413.example.test/f',
      accessToken: 's413-crud-secret',
    }),
    /s413-crud-bad/,
  );
  assert.equal(subscriptionAccessTokenForLink('s413-crud-fail'), '', '失败不得保存 token');
  stub.setBehavior(null);
  stub.state.subscriptions.push({
    name: 's413-crud-up',
    source: 'remote',
    url: 'https://s413.example.test/u',
  });
  setSubscriptionAccessToken('s413-crud-up', 's413-crud-up-token');
  await ensureSubscriptionLink('s413-crud-up');
  const beforeRows = db.prepare('SELECT id, config, access_token FROM aggregates').all();
  stub.setBehavior({
    kind: 'http-error',
    pathPrefix: '/api/sub/',
    status: 500,
    message: 's413-crud-up-fail',
  });
  await assert.rejects(
    updateSubscription('s413-crud-up', { name: 's413-crud-up-new', accessToken: 's413-crud-next' }),
  );
  assert.equal(subscriptionAccessTokenForLink('s413-crud-up'), 's413-crud-up-token', 'token 保持');
  assert.equal(subscriptionAccessTokenForLink('s413-crud-up-new'), '', '新名无 token');
  assert.deepEqual(db.prepare('SELECT id, config, access_token FROM aggregates').all(), beforeRows);
});

test('N7 delete 失败不删 token/state/隐藏聚合；collection 写失败传播', async (t) => {
  withCleanWorld(t);
  stub.state.subscriptions.push({
    name: 's413-crud-del',
    source: 'remote',
    url: 'https://s413.example.test/x',
  });
  setSubscriptionAccessToken('s413-crud-del', 's413-crud-del-token');
  await ensureSubscriptionLink('s413-crud-del');
  stub.setBehavior({
    kind: 'http-error',
    pathPrefix: '/api/sub/',
    status: 503,
    message: 's413-crud-del-fail',
  });
  await assert.rejects(deleteSubscription('s413-crud-del'));
  assert.equal(subscriptionAccessTokenForLink('s413-crud-del'), 's413-crud-del-token');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM aggregates').get().c, 1, '隐藏聚合保留');
  stub.setBehavior({
    kind: 'envelope-error',
    pathPrefix: '/api/collections',
    message: 's413-crud-col-fail',
  });
  await assert.rejects(
    createCollection({ name: 's413-crud-cf', subscriptions: ['a'] }),
    /s413-crud-col-fail/,
  );
  assert.equal(
    stub.state.collections.some((item) => item.name === 's413-crud-cf'),
    false,
  );
});
