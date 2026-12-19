// 订阅更新联动清空内容快照（R21）：内容相关字段实际变化后清空引用该订阅的 substore 聚合
// （含隐藏链接聚合）全部格式快照；元数据/同值/引擎失败不清空；单聚合失败容错脱敏告警；
// 清理后公开请求无 stale 回退。真实 server.js + 本机桩引擎 + 临时 DATA_DIR；前缀 scf-upd-。
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';
import { subscriptionIdForName } from '../src/modules/b3b/subscription-id.js';
import { startSubstoreStub } from './helpers/substore-stub-engine.ts';
import {
  createAggregateViaApi,
  deleteAggregateQuietly,
  listCacheRows,
  readCacheRow,
  waitFor,
} from './helpers/subscription-content-cache.ts';

const C0 = 'proxies:\n- name: scf-upd-c0\n  type: ss\n';
const C1 = 'proxies:\n- name: scf-upd-c1\n  type: ss\n';
const SHADOW = 'c2MtdXBkLXNoYWRvdwo=';
const TRIGGER = 'scf_upd_clear_fail';
const INJECTED_ERROR = 'scf-upd-injected-clear-failure';
const INITIAL_CONTENT = 'scf-upd-secret-content';
const INITIAL_UA = 'scf-upd-secret-ua';
const INITIAL_INFO = 'scf-upd-secret-info';
const INITIAL_PROCESS = [{ type: 'script', args: { a: 1, b: 2 } }];
const SECRET_MARKERS = [
  'scf-upd-c0',
  'scf-upd-c1',
  SHADOW,
  'signature',
  INITIAL_CONTENT,
  INITIAL_UA,
  INITIAL_INFO,
  'scf-upd-changed-content',
  'scf-upd-changed-ua',
  'scf-upd-changed-info',
  'scf-upd-token',
];

type Stub = Awaited<ReturnType<typeof startSubstoreStub>>;
type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type CacheRows = ReturnType<typeof listCacheRows>;
type AggregateRef = { id: number; slug: string };
interface World {
  s: string;
  s2: string;
  a1: AggregateRef;
  a2: AggregateRef;
  hidden: AggregateRef;
}
interface WorldRows {
  a1: CacheRows;
  a2: CacheRows;
  hidden: CacheRows;
}

let stub: Stub | null = null;
let instance: Instance | null = null;
let sequence = 0;

function getStub(): Stub {
  assert.ok(stub, 'stub 未启动');
  return stub;
}

function getInstance(): Instance {
  assert.ok(instance, 'instance 未启动');
  return instance;
}

function requireCacheRow(aggregateId: number, formatId: string) {
  const row = readCacheRow(getInstance(), aggregateId, formatId);
  assert.ok(row, `缺少快照行 ${aggregateId}/${formatId}`);
  return row;
}

function nextSlug(label: string) {
  sequence += 1;
  return `scf-upd-${label}-${sequence}`;
}

async function publicGet(
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return getInstance().request(pathname, { auth: false, ...options });
}

function updateSubscription(name: string, body: Record<string, unknown>) {
  return getInstance().request(`/api/v1/subscriptions/${subscriptionIdForName(name)}`, {
    method: 'PUT',
    body,
  });
}

async function createSubscriptionViaApi(name: string, extra: Record<string, unknown> = {}) {
  const res = await getInstance().request('/api/v1/subscriptions', {
    method: 'POST',
    body: {
      name,
      displayName: name,
      source: 'remote',
      url: `https://upstream.example/${name}`,
      content: INITIAL_CONTENT,
      ua: INITIAL_UA,
      subUserinfo: INITIAL_INFO,
      noCache: false,
      noFlow: false,
      mergeSources: '',
      process: INITIAL_PROCESS,
      ...extra,
    },
  });
  assert.equal(res.status, 201, res.text);
  return name;
}

async function createHiddenLink(name: string) {
  const link = await getInstance().request(
    `/api/v1/subscriptions/${subscriptionIdForName(name)}/actions/create-link`,
    { method: 'POST', body: {} },
  );
  assert.equal(link.status, 200, link.text);
  return { id: Number(link.body.data.link.id), slug: String(link.body.data.link.slug) };
}

async function createAggregate(slug: string, subscriptions: string[]) {
  return createAggregateViaApi(getInstance(), {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions,
  });
}

async function createWorld(label: string, extra: Record<string, unknown> = {}): Promise<World> {
  const s = `scf-upd-${label}-s1`;
  const s2 = `scf-upd-${label}-s2`;
  await createSubscriptionViaApi(s, extra);
  await createSubscriptionViaApi(s2);
  const hidden = await createHiddenLink(s);
  const a1 = await createAggregate(nextSlug(`${label}-a1`), [s, s2]);
  const a2 = await createAggregate(nextSlug(`${label}-a2`), [s2]);
  return { s, s2, a1, a2, hidden };
}

async function seedSnapshots(world: World) {
  getStub().state.downloadBodies = { ClashMeta: C0, V2Ray: SHADOW };
  getStub().state.downloadBody = C0;
  const items = [world.a1, world.a2, world.hidden];
  const paths = items.flatMap((item) => [
    `/sub/${item.slug}`,
    `/sub/${item.slug}?target=shadowrocket`,
  ]);
  for (const pathname of paths) {
    const res = await publicGet(pathname);
    assert.equal(res.status, 200, `${pathname}: ${res.text}`);
  }
  assert.equal(listCacheRows(getInstance(), world.a1.id).length, 2, 'A1 两格式快照');
  assert.equal(listCacheRows(getInstance(), world.a2.id).length, 2, 'A2 两格式快照');
  assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 2, 'H 两格式快照');
}

async function createSeededWorld(label: string, extra: Record<string, unknown> = {}) {
  const world = await createWorld(label, extra);
  await seedSnapshots(world);
  return world;
}

async function cleanupWorld(world: World) {
  await deleteAggregateQuietly(getInstance(), world.a1.id);
  await deleteAggregateQuietly(getInstance(), world.a2.id);
  await deleteAggregateQuietly(getInstance(), world.hidden.id);
  for (const name of [world.s, world.s2]) {
    await getInstance()
      .request(`/api/v1/subscriptions/${subscriptionIdForName(name)}`, { method: 'DELETE' })
      .catch(() => {});
  }
}

function rowsOf(world: World): WorldRows {
  return {
    a1: listCacheRows(getInstance(), world.a1.id),
    a2: listCacheRows(getInstance(), world.a2.id),
    hidden: listCacheRows(getInstance(), world.hidden.id),
  };
}

function assertRowsUnchanged(world: World, before: WorldRows, label = '') {
  assert.deepEqual(rowsOf(world), before, `${label} 快照行不变`);
}

function rawOf(name: string): Record<string, unknown> {
  const found = getStub().state.subscriptions.find((item) => item.name === name);
  assert.ok(found, `stub 缺少订阅 ${name}`);
  return found as Record<string, unknown>;
}

function assertSanitized(text: string, label: string) {
  for (const marker of SECRET_MARKERS) {
    assert.ok(!text.includes(marker), `${label}: 不应包含 ${marker}`);
  }
}

function assertUpdateAudit(targetName: string, label: string) {
  const row = getInstance().query.get(
    `SELECT detail FROM audit_logs
      WHERE action = 'subscription.update' AND target_name = ?
      ORDER BY id DESC LIMIT 1`,
    [targetName],
  ) as { detail: string } | undefined;
  assert.ok(row, `${label}: update 审计行存在`);
  const detail = JSON.parse(row.detail) as Record<string, unknown>;
  assert.deepEqual(Object.keys(detail).sort(), [
    'accessTokenChange',
    'accessTokenRequested',
    'displayNameChanged',
  ]);
  assert.ok(!row.detail.includes(INJECTED_ERROR), `${label}: 审计不含注入错误`);
  assert.ok(!row.detail.includes('upstream.example'), `${label}: 审计不含上游地址`);
  assertSanitized(row.detail, `${label} 审计`);
}

function assertUpdateResponseShape(res: { body: unknown }, label: string) {
  const body = res.body as { data?: { subscription?: Record<string, unknown> } };
  assert.deepEqual(Object.keys(body), ['data'], label);
  assert.deepEqual(Object.keys(body.data || {}), ['subscription'], label);
  const keys = Object.keys(body.data?.subscription || {}).sort();
  assert.deepEqual(keys, [
    'displayName',
    'enabled',
    'hasAccessToken',
    'host',
    'id',
    'link',
    'mergeSources',
    'name',
    'noCache',
    'noFlow',
    'processCount',
    'remark',
    'source',
    'tag',
  ]);
}

function assertCleared(world: World, label: string) {
  assert.equal(listCacheRows(getInstance(), world.a1.id).length, 0, `${label}: A1 全格式清空`);
  assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 0, `${label}: H 全格式清空`);
  assert.equal(listCacheRows(getInstance(), world.a2.id).length, 2, `${label}: A2 保留`);
  const hiddenRow = getInstance().query.get('SELECT config FROM aggregates WHERE id = ?', [
    world.hidden.id,
  ]) as { config: string } | undefined;
  assert.ok(hiddenRow, `${label}: 隐藏链接聚合行保留`);
  assert.deepEqual(JSON.parse(hiddenRow.config).subscriptions, [world.s]);
}

function installClearFailureTrigger(aggregateId: number) {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  const id = Math.trunc(Number(aggregateId));
  assert.ok(Number.isInteger(id) && id > 0, '聚合 id 必须是正整数');
  db.exec(
    `CREATE TRIGGER ${TRIGGER} BEFORE DELETE ON subscription_content_cache
       WHEN OLD.aggregate_id IN (${id})
       BEGIN SELECT RAISE(ABORT, '${INJECTED_ERROR}'); END`,
  );
  return () => {
    try {
      db.prepare(`DROP TRIGGER IF EXISTS ${TRIGGER}`).run();
    } finally {
      db.close();
    }
  };
}

async function waitForLog(text: string) {
  return waitFor(() => (getInstance().getLog().includes(text) ? true : null), { timeoutMs: 3000 });
}

async function exerciseFieldChange(label: string, patch: Record<string, unknown>) {
  const world = await createSeededWorld(label);
  try {
    const res = await updateSubscription(world.s, patch);
    assert.equal(res.status, 200, `${label}: ${res.text}`);
    assertUpdateResponseShape(res, label);
    assertSanitized(res.text, `${label} 响应`);
    assertUpdateAudit(world.s, label);
    assertCleared(world, label);
  } finally {
    await cleanupWorld(world);
  }
}

test.before(async () => {
  stub = await startSubstoreStub();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-update-'));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  instance = await startSyntheticInstance({
    preload: false,
    dataDir,
    env: { SUBSTORE_API_URL: stub.origin },
  });
  await instance.login();
});

test.after(async () => {
  try {
    if (instance) await instance.dispose();
  } finally {
    if (instance?.dataDir) fs.rmSync(instance.dataDir, { recursive: true, force: true });
    if (stub) await stub.close();
  }
});

test.afterEach(() => {
  getStub().setBehavior(null);
  getStub().resetRequests();
  delete getStub().state.downloadBody;
  delete getStub().state.downloadBodies;
});

test('AC-13：内容相关字段逐一实际变化清空 A1/H 全部格式快照，A2 保留', async () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['source', { source: 'local' }],
    ['merge-sources', { mergeSources: 'localFirst' }],
    ['url', { url: 'https://upstream.example/scf-upd-changed-url' }],
    ['content', { content: 'scf-upd-changed-content' }],
    ['ua', { ua: 'scf-upd-changed-ua' }],
    ['subuserinfo', { subUserinfo: 'scf-upd-changed-info' }],
    ['nocache', { noCache: true }],
    ['noflow', { noFlow: true }],
    ['process', { process: [{ type: 'script', args: { a: 2 } }] }],
  ];
  for (const [label, patch] of cases) await exerciseFieldChange(label, patch);
});

test('AC-13：仅元数据/访问密钥修改与提交同效果值不清空快照', async () => {
  const world = await createSeededWorld('meta');
  try {
    const before = rowsOf(world);
    const renamed = await updateSubscription(world.s, {
      displayName: 'scf-upd-meta-renamed',
      remark: 'scf-upd-meta-remark',
      tag: ['scf-upd-meta-tag'],
    });
    assert.equal(renamed.status, 200, renamed.text);
    assertUpdateResponseShape(renamed, 'meta');
    assertRowsUnchanged(world, before, '元数据');
    assertUpdateAudit('scf-upd-meta-renamed', 'meta');
    const token = await updateSubscription(world.s, { accessToken: 'scf-upd-token-abcdefgh' });
    assert.equal(token.status, 200, token.text);
    assertRowsUnchanged(world, before, '访问密钥');
    const same = await updateSubscription(world.s, {
      source: 'remote',
      mergeSources: '',
      url: `https://upstream.example/${world.s}`,
      content: INITIAL_CONTENT,
      ua: INITIAL_UA,
      subUserinfo: INITIAL_INFO,
      noCache: false,
      noFlow: false,
      process: [{ type: 'script', args: { b: 2, a: 1 } }],
    });
    assert.equal(same.status, 200, same.text);
    assertRowsUnchanged(world, before, '同效果值');
    assertUpdateAudit('scf-upd-meta-renamed', 'meta');
  } finally {
    await cleanupWorld(world);
  }
});

test('AC-13：存量 CRLF URL 仅在更新中归一化不视为内容变化', async () => {
  const base = 'https://upstream.example/scf-upd-legacy';
  const world = await createSeededWorld('crlf', {
    displayName: 'scf-upd-legacy-s',
    url: `${base}-a\n${base}-b`,
  });
  try {
    const before = rowsOf(world);
    const raw = rawOf(world.s);
    raw.url = `${base}-a\r${base}-b`;
    const res = await updateSubscription(world.s, { displayName: 'scf-upd-legacy-renamed' });
    assert.equal(res.status, 200, res.text);
    assert.equal(rawOf(world.s).url, `${base}-a\n${base}-b`, '存量 CR URL 统一为 LF');
    assertRowsUnchanged(world, before, 'CRLF 归一化');
    assertUpdateAudit('scf-upd-legacy-renamed', 'legacy');
  } finally {
    await cleanupWorld(world);
  }
});

test('AC-13：subUserInfo 大小写别名按有效值比较', async () => {
  const world = await createSeededWorld('alias');
  try {
    const before = rowsOf(world);
    const raw = rawOf(world.s);
    raw.subUserInfo = raw.subUserinfo;
    delete raw.subUserinfo;
    const same = await updateSubscription(world.s, { displayName: 'scf-upd-alias-renamed' });
    assert.equal(same.status, 200, same.text);
    assertRowsUnchanged(world, before, '别名同值');
    const res = await updateSubscription(world.s, { subUserinfo: 'scf-upd-changed-info' });
    assert.equal(res.status, 200, res.text);
    assert.equal(listCacheRows(getInstance(), world.a1.id).length, 0, '别名来源变更清空 A1');
    assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 0, '别名来源变更清空 H');
  } finally {
    await cleanupWorld(world);
  }
});

test('AC-13：引擎更新失败不清空快照', async () => {
  const world = await createSeededWorld('enginefail');
  try {
    const before = rowsOf(world);
    getStub().setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/api/sub/' });
    const res = await updateSubscription(world.s, { ua: 'scf-upd-changed-ua' });
    assert.equal(res.status, 503, res.text);
    assert.equal((res.body as { error?: { code?: string } }).error?.code, 'unavailable');
    assertRowsUnchanged(world, before, '引擎失败');
    assert.equal(rawOf(world.s).ua, INITIAL_UA, '引擎订阅未变');
    const count = getInstance().query.get(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'subscription.update' AND target_name = ?",
      [world.s],
    );
    assert.equal(Number(count?.n), 0, '失败更新无审计');
  } finally {
    getStub().setBehavior(null);
    await cleanupWorld(world);
  }
});

test('AC-13：单聚合清空失败不阻断更新，其他聚合照常清空且告警脱敏', async () => {
  const world = await createSeededWorld('clearfail');
  let dropTrigger: (() => void) | null = null;
  try {
    dropTrigger = installClearFailureTrigger(world.a1.id);
    const res = await updateSubscription(world.s, { content: 'scf-upd-changed-content' });
    assert.equal(res.status, 200, res.text);
    assertUpdateResponseShape(res, 'clearfail');
    assert.equal(listCacheRows(getInstance(), world.a1.id).length, 2, 'A1 失败快照保留');
    assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 0, 'H 继续清空');
    assert.equal(listCacheRows(getInstance(), world.a2.id).length, 2, 'A2 不动');
    assert.equal(requireCacheRow(world.a1.id, 'mihomo').content, C0, 'A1 快照内容原样');
    await waitForLog('清空引用聚合内容快照失败');
    const logText = getInstance().getLog();
    assert.ok(new RegExp(`"aggregateId":${world.a1.id}\\b`).test(logText), '日志含失败聚合 id');
    assert.ok(logText.includes('"error":"ERR_SQLITE_ERROR"'), '日志只含固定错误摘要');
    assert.ok(!logText.includes(INJECTED_ERROR), '日志不含触发器原始错误文本');
    assert.ok(!logText.includes('upstream.example'), '日志不含上游地址');
    assertSanitized(logText, '告警日志');
    assertUpdateAudit(world.s, 'clearfail');
  } finally {
    if (dropTrigger) dropTrigger();
    getStub().setBehavior(null);
    await cleanupWorld(world);
  }
});

test('AC-13：清空后引擎失败公开请求不回退旧快照，恢复后重新生成', async () => {
  const world = await createSeededWorld('nostale');
  try {
    const res = await updateSubscription(world.s, { subUserinfo: 'scf-upd-changed-info' });
    assert.equal(res.status, 200, res.text);
    assert.equal(listCacheRows(getInstance(), world.a1.id).length, 0);
    assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 0);
    getStub().setBehavior({ kind: 'http-error', status: 404 });
    for (const pathname of [`/sub/${world.a1.slug}`, `/sub/${world.hidden.slug}`]) {
      const failed = await publicGet(pathname);
      assert.equal(failed.status, 502, `${pathname}: ${failed.text}`);
      assert.equal(failed.text, 'Format Unavailable');
      assert.equal(failed.headers['x-subdeck-cache'], undefined);
      assert.equal(failed.headers['x-subdeck-cache-age'], undefined);
      assert.ok(!failed.text.includes('scf-upd-c0'), '错误响应不含旧快照');
    }
    assert.equal(listCacheRows(getInstance(), world.a1.id).length, 0);
    assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 0);
    getStub().setBehavior(null);
    delete getStub().state.downloadBodies;
    getStub().state.downloadBody = C1;
    const freshA1 = await publicGet(`/sub/${world.a1.slug}`);
    assert.equal(freshA1.status, 200, freshA1.text);
    assert.equal(freshA1.headers['x-subdeck-cache'], 'fresh');
    assert.equal(freshA1.text, C1);
    const freshH = await publicGet(`/sub/${world.hidden.slug}`);
    assert.equal(freshH.status, 200, freshH.text);
    assert.equal(freshH.text, C1);
    assert.equal(listCacheRows(getInstance(), world.a1.id).length, 1);
    assert.equal(listCacheRows(getInstance(), world.hidden.id).length, 1);
    assert.equal(listCacheRows(getInstance(), world.a2.id).length, 2, 'A2 快照不受影响');
  } finally {
    getStub().setBehavior(null);
    await cleanupWorld(world);
  }
});
