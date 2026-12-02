/*
 * S4-13 C1：Sub-Store 隐藏链接 / 访问令牌域特征测试。
 *
 * - 只 import base（471c6b6）已有的 src/substore.js、src/db.js、
 *   src/modules/subscriptions/link.js 与现有 stub helper；不 import
 *   src/modules/substore/hidden-links/**（C2 才存在）。base 裸树
 *   （git archive，无 node_modules）可直接运行本文件。
 * - 期望值在 base 生成后固化到 fixtures/s413-substore-characterization.json
 *   （本文件持有的 hl/* 键）；除导出形状外其余断言为显式 deepEqual，
 *   不提供重新生成开关。
 * - 合成数据全部带 s413-hl- 前缀，URL 仅用 *.example.test；token 为合成值，
 *   断言其来源选择，但不把 token 原文写入快照/日志。临时 DATA_DIR 用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startSubstoreStub } from './helpers/substore-stub-engine.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s413hl-'));
process.env.DATA_DIR = dataDir;
delete process.env.SUBSTORE_API_URL;

const { db, getSetting, setSubscriptionAccessToken } = await import('../src/db.js');
const substore = await import('../src/substore.js');
const {
  createSubscription,
  deleteSubscription,
  findHiddenSubscriptionLink,
  listSubscriptionSummaries,
  setSubStoreApiUrl,
  subscriptionAccessInfo,
  subscriptionAccessTokenForLink,
  syncHiddenLinkAccessToken,
  updateSubscription,
} = substore;
const { ensureSubscriptionLink } = await import('../src/modules/subscriptions/link.js');

const FIXTURES = JSON.parse(
  fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'fixtures',
      's413-substore-characterization.json',
    ),
    'utf8',
  ),
);
const USED = new Set();

function expectSnapshot(id, value) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  assert.deepEqual(value, FIXTURES[id], `${id} 与 base 快照不一致`);
}

const TARGET = 's413-hl-target';
const OTHER = 's413-hl-other';
const NORMAL_AGG = 's413-hl-normal-agg';
let slugSeq = 0;

/** 直接种一行隐藏/普通聚合（损坏 config 用 rawConfig 覆盖），返回 id。 */
function seedAggregate(slug, { names, token = null, hidden = true, rawConfig, enabled = 1 }) {
  slugSeq += 1;
  const now = new Date().toISOString();
  const config = rawConfig !== undefined ? rawConfig : JSON.stringify({ subscriptions: names });
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(`s413-hl-slug-${slugSeq}`, slug, config, token, enabled, hidden ? 1 : 0, now, now);
  return Number(result.lastInsertRowid);
}

/** 与 H2 矩阵同形的行集：目标单成员 ×2、他人单成员、多成员、损坏、非数组、普通。 */
function seedMixedRows(targetToken = null) {
  const rows = {};
  rows.targetA = seedAggregate('s413-hl-mix-a', { names: [TARGET], token: targetToken });
  rows.targetB = seedAggregate('s413-hl-mix-b', { names: [TARGET] });
  rows.other = seedAggregate('s413-hl-mix-other', { names: [OTHER], token: 's413-hl-other-tok' });
  rows.multi = seedAggregate('s413-hl-mix-multi', {
    names: [TARGET, OTHER],
    token: 's413-hl-multi-tok',
  });
  rows.broken = seedAggregate('s413-hl-mix-broken', { names: [], rawConfig: '{oops' });
  rows.notArray = seedAggregate('s413-hl-mix-not-array', {
    names: [],
    rawConfig: JSON.stringify({ subscriptions: TARGET }),
  });
  rows.normal = seedAggregate(NORMAL_AGG, {
    names: [TARGET],
    token: 's413-hl-normal-tok',
    hidden: false,
  });
  return rows;
}

function aggregateRows() {
  return db
    .prepare(
      `SELECT id, slug, access_token AS accessToken, config, hidden, enabled
         FROM aggregates ORDER BY id`,
    )
    .all();
}

function rowById(id) {
  return aggregateRows().find((row) => row.id === id);
}

function clearTables() {
  db.exec(
    'DELETE FROM aggregates; DELETE FROM subscription_access_tokens; DELETE FROM subscription_states;',
  );
}

/** 还原干净基线：只留一个空 stub，本地表清空。 */
function resetWorld() {
  clearTables();
  stub.state.subscriptions = [];
  stub.state.collections = [];
  stub.setBehavior(null);
  stub.resetRequests();
}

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

function withCleanWorld(t) {
  resetWorld();
  t.after(resetWorld);
}

/* ------------------------------------------------------------------ */
/* H1 空库 / 无匹配                                                     */
/* ------------------------------------------------------------------ */

test('H1 空库无隐藏链接；对不存在名称 sync 不创建行、不抛错', (t) => {
  withCleanWorld(t);
  assert.equal(findHiddenSubscriptionLink(TARGET), null);
  assert.deepEqual(subscriptionAccessInfo(TARGET), {
    hasAccessToken: false,
    accessTokenMask: '',
  });
  assert.equal(subscriptionAccessTokenForLink(TARGET), '');
  syncHiddenLinkAccessToken(TARGET, 's413-hl-orphan-token');
  syncHiddenLinkAccessToken(TARGET, '');
  assert.equal(aggregateRows().length, 0);
  assert.equal(getSetting('ai_model', ''), '', 'sync 不应写 settings');
});

/* ------------------------------------------------------------------ */
/* H2 选择集合：损坏/多成员/非数组/普通聚合全部跳过                      */
/* ------------------------------------------------------------------ */

test('H2 混合配置：find 只暴露合法单成员隐藏行，link 字段无 token', (t) => {
  withCleanWorld(t);
  const rows = seedMixedRows('s413-hl-target-legacy');
  const link = findHiddenSubscriptionLink(TARGET);
  assert.ok(link, '目标单成员隐藏链接应存在');
  assert.ok([rows.targetA, rows.targetB].includes(link.id));
  assert.deepEqual(Object.keys(link).sort(), [
    'accessTokenMask',
    'enabled',
    'hasAccessToken',
    'hidden',
    'id',
    'kind',
    'name',
    'publicPath',
    'slug',
  ]);
  assert.equal(link.kind, 'substore');
  assert.equal(link.hidden, true);
  assert.equal(link.enabled, true);
  assert.equal(link.hasAccessToken, Boolean(rowById(link.id).accessToken));
  assert.equal(link.publicPath, `/sub/${link.slug}`);
  const serialized = JSON.stringify(link);
  for (const token of ['s413-hl-target-legacy', 's413-hl-other-tok', 's413-hl-multi-tok']) {
    assert.equal(serialized.includes(token), false, 'link 不得含明文 token');
    assert.equal(serialized.includes(encodeURIComponent(token)), false, 'link 不得含编码 token');
  }
  assert.equal(findHiddenSubscriptionLink(OTHER)?.id, rows.other);
  assert.equal(findHiddenSubscriptionLink(NORMAL_AGG), null, '普通聚合不是隐藏链接');
  assert.equal(findHiddenSubscriptionLink('s413-hl-mix-multi'), null);
  assert.equal(findHiddenSubscriptionLink('s413-hl-mix-broken'), null);
  assert.equal(findHiddenSubscriptionLink('s413-hl-mix-not-array'), null);
  assert.equal(findHiddenSubscriptionLink('s413-hl-unknown'), null);
});

/* ------------------------------------------------------------------ */
/* H3 token 来源优先级：加密表优先，缺失回退同名单成员旧隐藏聚合          */
/* ------------------------------------------------------------------ */

test('H3 加密表优先于旧隐藏聚合；清空后回退旧值；他人/损坏/多成员不供给', (t) => {
  withCleanWorld(t);
  const LEGACY = 's413-hl-legacy-token';
  const STORED = 's413-hl-stored-token';
  seedAggregate('s413-hl-h3-target', { names: [TARGET], token: LEGACY });
  seedAggregate('s413-hl-h3-other', { names: [OTHER], token: 's413-hl-h3-other-tok' });
  seedAggregate('s413-hl-h3-multi', { names: [TARGET, OTHER], token: 's413-hl-h3-multi-tok' });
  seedAggregate('s413-hl-h3-broken', { names: [], rawConfig: '{bad' });
  assert.equal(subscriptionAccessTokenForLink(TARGET), LEGACY, '仅旧值时回退旧值');
  setSubscriptionAccessToken(TARGET, STORED);
  assert.equal(subscriptionAccessTokenForLink(TARGET), STORED, '加密表优先');
  assert.equal(subscriptionAccessInfo(TARGET).hasAccessToken, true);
  setSubscriptionAccessToken(TARGET, '');
  assert.equal(subscriptionAccessTokenForLink(TARGET), LEGACY, '清空加密表后回退旧值');
  syncHiddenLinkAccessToken(TARGET, '');
  assert.equal(subscriptionAccessTokenForLink(TARGET), '', '旧值清空后才返回空');
  assert.deepEqual(subscriptionAccessInfo(TARGET), {
    hasAccessToken: false,
    accessTokenMask: '',
  });
  assert.equal(subscriptionAccessTokenForLink('s413-hl-h3-multi'), '', '多成员配置不供给');
  assert.equal(subscriptionAccessTokenForLink('s413-hl-h3-broken'), '', '损坏配置不供给');
});

/* ------------------------------------------------------------------ */
/* H4 同步目标与清空：只改同名单成员隐藏行，不创建链接                    */
/* ------------------------------------------------------------------ */

test('H4 sync 只更新同名单成员隐藏行；清空写 null；其余行逐字不变', (t) => {
  withCleanWorld(t);
  const rows = seedMixedRows();
  const before = aggregateRows();
  syncHiddenLinkAccessToken(TARGET, 's413-hl-sync-token');
  const after = aggregateRows();
  for (const row of after) {
    const original = before.find((item) => item.id === row.id);
    if (row.id === rows.targetA || row.id === rows.targetB) {
      assert.equal(row.accessToken, 's413-hl-sync-token', '同名单成员隐藏行被更新');
      assert.equal(row.config, original.config, 'config 不动');
    } else {
      assert.deepEqual(row, original, `非目标行 ${row.slug} 逐字不变`);
    }
  }
  syncHiddenLinkAccessToken(TARGET, '');
  for (const id of [rows.targetA, rows.targetB]) {
    assert.equal(rowById(id).accessToken, null, '清空后存 null');
  }
  assert.equal(rowById(rows.other).accessToken, 's413-hl-other-tok');
  assert.equal(rowById(rows.multi).accessToken, 's413-hl-multi-tok');
  assert.equal(rowById(rows.normal).accessToken, 's413-hl-normal-tok');
});

/* ------------------------------------------------------------------ */
/* H5 token change 边界：null/空/空白保持，clear 优先，长度边界           */
/* ------------------------------------------------------------------ */

test('H5 更新时 null/空/空白 token 保持原值；clear 优先且跳过 accessToken 校验', async (t) => {
  withCleanWorld(t);
  stub.state.subscriptions.push({
    name: TARGET,
    source: 'remote',
    url: 'https://s413.example.test/a',
  });
  await ensureSubscriptionLink(TARGET);
  for (const input of [{ accessToken: null }, { accessToken: '' }, { accessToken: '   ' }]) {
    await updateSubscription(TARGET, { accessToken: 's413-hl-h5-valid' });
    assert.equal(subscriptionAccessTokenForLink(TARGET), 's413-hl-h5-valid');
    await updateSubscription(TARGET, input);
    assert.equal(
      subscriptionAccessTokenForLink(TARGET),
      's413-hl-h5-valid',
      `${JSON.stringify(input)} 保持`,
    );
  }
  await updateSubscription(TARGET, { clearAccessToken: true, accessToken: 'x' });
  assert.equal(subscriptionAccessTokenForLink(TARGET), '', 'clear 优先且不校验 accessToken');
});

test('H5 token 长度 5/6/128/129 边界：非法在写上游前 400', async (t) => {
  withCleanWorld(t);
  stub.resetRequests();
  await assert.rejects(
    createSubscription({ name: TARGET, url: 'https://s413.example.test/b', accessToken: 'x1234' }),
    /访问密钥需为 6–128 个字符/,
  );
  assert.equal(stub.requestsFor('/api/subs').length, 0, '非法 token 不得触发上游');
  const accepted6 = await createSubscription({
    name: TARGET,
    url: 'https://s413.example.test/b',
    accessToken: 'x12345',
  });
  assert.equal(accepted6.hasAccessToken, true);
  assert.equal(subscriptionAccessTokenForLink(TARGET), 'x12345');
  const name128 = 's413-hl-h5-long';
  await createSubscription({
    name: name128,
    url: 'https://s413.example.test/b',
    accessToken: 'y'.repeat(128),
  });
  assert.equal(subscriptionAccessTokenForLink(name128).length, 128);
  stub.resetRequests();
  await assert.rejects(
    createSubscription({
      name: 's413-hl-h5-toolong',
      url: 'https://s413.example.test/b',
      accessToken: 'y'.repeat(129),
    }),
    /访问密钥/,
  );
  assert.equal(stub.requestsFor('/api/subs').length, 0);
});

/* ------------------------------------------------------------------ */
/* H6 改名：非目标行（损坏/多成员/他人/普通）无副作用                     */
/* ------------------------------------------------------------------ */

test('H6 改名迁移单成员隐藏行；多成员/损坏/他人/普通聚合零改动', async (t) => {
  withCleanWorld(t);
  const rows = seedMixedRows('s413-hl-h6-legacy');
  const before = aggregateRows();
  stub.state.subscriptions.push({
    name: TARGET,
    source: 'remote',
    url: 'https://s413.example.test/c',
  });
  setSubscriptionAccessToken(TARGET, 's413-hl-h6-token');
  const updated = await updateSubscription(TARGET, { name: 's413-hl-renamed' });
  assert.equal(updated.name, 's413-hl-renamed');
  assert.equal(findHiddenSubscriptionLink(TARGET), null, '旧名链接消失');
  const renamedLink = findHiddenSubscriptionLink('s413-hl-renamed');
  assert.ok(renamedLink, '新名单成员链接存在');
  assert.equal(subscriptionAccessTokenForLink('s413-hl-renamed'), 's413-hl-h6-token');
  for (const id of [rows.other, rows.multi, rows.broken, rows.notArray, rows.normal]) {
    assert.deepEqual(
      rowById(id),
      before.find((row) => row.id === id),
      `非目标行 ${id} 零改动`,
    );
  }
  const sameName = await updateSubscription('s413-hl-renamed', { name: 's413-hl-renamed' });
  assert.equal(sameName.name, 's413-hl-renamed');
  assert.equal(findHiddenSubscriptionLink('s413-hl-renamed')?.id, renamedLink.id);
});

/* ------------------------------------------------------------------ */
/* H7 删除选择集合：含目标的多成员隐藏聚合也清理；集合清理失败容错        */
/* ------------------------------------------------------------------ */

test('H7 删除按 names.includes 清理（多成员也删），他人/损坏行保留', async (t) => {
  withCleanWorld(t);
  const rows = seedMixedRows();
  stub.state.subscriptions.push({
    name: TARGET,
    source: 'remote',
    url: 'https://s413.example.test/d',
  });
  await deleteSubscription(TARGET);
  const remaining = aggregateRows().map((row) => row.id);
  assert.equal(remaining.includes(rows.targetA), false, '单成员目标行被删');
  assert.equal(remaining.includes(rows.targetB), false);
  assert.equal(remaining.includes(rows.multi), false, '含目标的多成员隐藏行也被删（base 语义）');
  for (const id of [rows.other, rows.broken, rows.notArray, rows.normal]) {
    assert.equal(remaining.includes(id), true, `他人/损坏/普通行 ${id} 保留`);
  }
});

test('H7 内部集合清理失败不阻断订阅删除与隐藏聚合删除', async (t) => {
  withCleanWorld(t);
  stub.state.subscriptions.push({
    name: TARGET,
    source: 'remote',
    url: 'https://s413.example.test/e',
  });
  await ensureSubscriptionLink(TARGET);
  const link = findHiddenSubscriptionLink(TARGET);
  assert.ok(link);
  stub.setBehavior({
    kind: 'http-error',
    pathPrefix: '/api/collection/',
    status: 500,
    message: 'boom https://s413-hl-evil.example.test/p?token=s413-hl-query-secret',
  });
  await deleteSubscription(TARGET);
  assert.equal(findHiddenSubscriptionLink(TARGET), null);
  assert.equal(subscriptionAccessTokenForLink(TARGET), '');
  assert.equal(
    stub.state.subscriptions.some((item) => item.name === TARGET),
    false,
  );
});

/* ------------------------------------------------------------------ */
/* H8 hostOf 经列表摘要观察：首个非空行决定 host                        */
/* ------------------------------------------------------------------ */

test('H8 摘要 host 取首个非空行 URL；首行非法即空；local 恒空', async (t) => {
  withCleanWorld(t);
  stub.state.subscriptions.push(
    {
      name: 's413-hl-host-ok',
      source: 'remote',
      url: 'https://s413-hl-first.example.test:8443/x',
    },
    {
      name: 's413-hl-host-multiline',
      source: 'remote',
      url: '\n https://s413-hl-second.example.test/y\nhttps://s413-hl-third.example.test/z',
    },
    {
      name: 's413-hl-host-bad-first',
      source: 'remote',
      url: 'not-a-url\nhttps://s413-hl-later.example.test/z',
    },
    { name: 's413-hl-host-empty', source: 'remote', url: '' },
    { name: 's413-hl-host-local', source: 'local', url: 'https://s413-hl-local.example.test/a' },
  );
  const summaries = await listSubscriptionSummaries();
  const hostOf = (name) => summaries.find((item) => item.name === name)?.host;
  assert.equal(hostOf('s413-hl-host-ok'), 's413-hl-first.example.test:8443');
  assert.equal(hostOf('s413-hl-host-multiline'), 's413-hl-second.example.test');
  assert.equal(hostOf('s413-hl-host-bad-first'), '', '首个非空行非法即空，不取第二行');
  assert.equal(hostOf('s413-hl-host-empty'), '');
  assert.equal(hostOf('s413-hl-host-local'), '', 'local 即使带 URL host 恒空');
});

/* ------------------------------------------------------------------ */
/* 导出面快照（S-export；与 CRUD 文件共享 fixtures 的 export 键）         */
/* ------------------------------------------------------------------ */

test('H9 substore 运行时导出形状（名称/typeof/arity 排序快照）', () => {
  const shape = Object.keys(substore)
    .map((name) => ({
      name,
      type: typeof substore[name],
      arity: typeof substore[name] === 'function' ? substore[name].length : null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  expectSnapshot('exports/substore', shape);
});

test('H10 本文件用到的 hl 快照键与 fixtures 一一对应', () => {
  const fixtureKeys = Object.keys(FIXTURES).filter((key) => key.startsWith('exports/substore'));
  assert.deepEqual([...USED].sort(), fixtureKeys.sort());
});

/* ------------------------------------------------------------------ */
/* H11 自定义 sk- / 旧 base64url 令牌原样保留                             */
/* ------------------------------------------------------------------ */

test('H11 自定义 sk- 与旧 base64url token 原样保存并作为链接 token 来源', (t) => {
  withCleanWorld(t);
  const SK_CUSTOM = 'sk-customValue_With-dash123';
  const LEGACY = 'legacy-token_With-url-Safe-123';
  const skRow = seedAggregate('s413-hl-h11-sk', { names: [TARGET], token: SK_CUSTOM });
  const legacyRow = seedAggregate('s413-hl-h11-legacy', { names: [OTHER], token: LEGACY });
  assert.equal(subscriptionAccessTokenForLink(TARGET), SK_CUSTOM, '自定义 sk- token 不被改写');
  assert.equal(subscriptionAccessTokenForLink(OTHER), LEGACY, '旧 base64url token 不被改写');
  const link = findHiddenSubscriptionLink(TARGET);
  assert.equal(link.hasAccessToken, true);
  assert.equal(JSON.stringify(link).includes(SK_CUSTOM), false, 'link 不得含明文 token');
  assert.equal(rowById(skRow).accessToken, SK_CUSTOM);
  assert.equal(rowById(legacyRow).accessToken, LEGACY);
});
