// 订阅删除联动清空内容快照（S-33 收口）：联动清空、不外溢、清空失败容错、
// 审计 clearedAggregates、删除后公开链接不再回流已删节点、改名路径不触发联动。
// 真实 server.js + 本机桩引擎 + 临时 DATA_DIR；数据前缀 scf-，用后清理。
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
  ageCache,
  createAggregateViaApi,
  deleteAggregateQuietly,
  insertLegacyAggregateRow,
  listCacheRows,
  readCacheRow,
  setSubscriptionEnabled,
  waitFor,
} from './helpers/subscription-content-cache.ts';

const C0 = 'proxies:\n- name: scf-del-c0\n  type: ss\n';
const C1 = 'proxies:\n- name: scf-del-c1\n  type: ss\n';
const SHADOW = 'c2MtZGVsLXNoYWRvdwo=';
const TRIGGER = 'scf_del_clear_fail';
const INJECTED_ERROR = 'scf-del-injected-clear-failure';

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
type AuditRow = { target_name: string; detail: string };
type AggregateConfigRow = { config: string };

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
  return `scf-del-${label}-${sequence}`;
}

async function publicGet(
  pathname: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return getInstance().request(pathname, { auth: false, ...options });
}

async function createSubscriptionViaApi(name: string, extra: Record<string, unknown> = {}) {
  const res = await getInstance().request('/api/v1/subscriptions', {
    method: 'POST',
    body: { name, url: `https://upstream.example/${encodeURIComponent(name)}`, ...extra },
  });
  assert.equal(res.status, 201, res.text);
  return name;
}

async function deleteSubscriptionViaApi(name: string) {
  return getInstance().request(`/api/v1/subscriptions/${subscriptionIdForName(name)}`, {
    method: 'DELETE',
  });
}

async function createAggregate(slug: string, subscriptions: string[]) {
  return createAggregateViaApi(getInstance(), {
    slug,
    name: slug,
    kind: 'substore',
    subscriptions,
  });
}

async function createHiddenLink(name: string) {
  const link = await getInstance().request(
    `/api/v1/subscriptions/${subscriptionIdForName(name)}/actions/create-link`,
    { method: 'POST', body: {} },
  );
  assert.equal(link.status, 200, link.text);
  return { id: link.body.data.link.id, slug: link.body.data.link.slug };
}

function aggregateRow(id: number) {
  return getInstance().query.get('SELECT id, config, revision FROM aggregates WHERE id = ?', [
    Number(id),
  ]);
}

function stateRowCount(name: string) {
  return getInstance().query.get('SELECT COUNT(*) AS n FROM subscription_states WHERE name = ?', [
    name,
  ]).n;
}

function accessTokenRowCount(name: string) {
  return getInstance().query.get(
    'SELECT COUNT(*) AS n FROM subscription_access_tokens WHERE name = ?',
    [name],
  ).n;
}

function latestDeleteAudit(name: string): Record<string, unknown> | null {
  const rows = getInstance().query.all(
    'SELECT action, target_name, detail FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 10',
    ['subscription.delete'],
  );
  const targets = new Set([String(name), subscriptionIdForName(name)]);
  const row = rows.find((item: AuditRow): item is AuditRow =>
    targets.has(String(item.target_name)),
  );
  return row ? JSON.parse(row.detail) : null;
}

/**
 * SQLite 触发器注入：让指定聚合（可多个）的快照行删除抛错，模拟清空失败。
 * 触发器 WHEN 子句不允许宿主参数，聚合 id 强制整数后内联。
 * 返回卸载函数；必须先卸载再做聚合清理，避免级联删除被触发器拦截。
 */
function installClearFailureTrigger(...aggregateIds: number[]) {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  const ids = aggregateIds.map((id) => Math.trunc(Number(id)));
  assert.ok(
    ids.every((id) => Number.isInteger(id) && id > 0),
    '聚合 id 必须是正整数',
  );
  db.exec(
    `CREATE TRIGGER ${TRIGGER} BEFORE DELETE ON subscription_content_cache
       WHEN OLD.aggregate_id IN (${ids.join(', ')})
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

function insertTvboxCacheRow(aggregateId: number) {
  const db = new Database(getInstance().dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    db.prepare(
      'INSERT INTO aggregate_tvbox_cache (aggregate_id, content, cached_at, signature) VALUES (?, ?, ?, ?)',
    ).run(
      Number(aggregateId),
      'scf-del-tvbox-content',
      new Date().toISOString(),
      'scf-del-tvbox-sig',
    );
  } finally {
    db.close();
  }
}

function tvboxCacheContent(aggregateId: number) {
  return getInstance().query.get(
    'SELECT content FROM aggregate_tvbox_cache WHERE aggregate_id = ?',
    [Number(aggregateId)],
  );
}

/** 子进程 stdout 是异步管道，正断言稍作重试避免时序抖动。 */
async function waitForLog(text: string) {
  return waitFor(() => (getInstance().getLog().includes(text) ? true : null), { timeoutMs: 3000 });
}

test.before(async () => {
  stub = await startSubstoreStub();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-delete-'));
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

test('AC-01：删除订阅清空引用聚合全部格式快照，成员引用/revision 原样，既有联动照旧', async () => {
  const s1 = 'scf-del-a1-s1';
  const s2 = 'scf-del-a1-s2';
  // S1 带访问密钥 + 启停状态行 + 隐藏链接聚合，锁既有联动不回归。
  await createSubscriptionViaApi(s1, { accessToken: 'scf-del-token-a1' });
  await createSubscriptionViaApi(s2);
  const hidden = await createHiddenLink(s1);
  await setSubscriptionEnabled(getInstance(), s1, true);
  const a1 = await createAggregate(nextSlug('a1'), [s1, s2]);
  const a2 = await createAggregate(nextSlug('a2'), [s1]);
  try {
    getStub().state.downloadBodies = { ClashMeta: C0, V2Ray: SHADOW };
    await publicGet(`/sub/${a1.slug}`);
    await publicGet(`/sub/${a1.slug}?target=shadowrocket`);
    await publicGet(`/sub/${a2.slug}`);
    await publicGet(`/sub/${a2.slug}?target=shadowrocket`);
    await publicGet(`/sub/${hidden.slug}`);
    assert.equal(listCacheRows(getInstance(), a1.id).length, 2, 'A1 两格式快照');
    assert.equal(listCacheRows(getInstance(), a2.id).length, 2, 'A2 两格式快照');
    const a1Before = aggregateRow(a1.id);
    const a2Before = aggregateRow(a2.id);

    const res = await deleteSubscriptionViaApi(s1);
    assert.equal(res.status, 204, res.text);
    assert.equal(res.text, '');

    assert.equal(listCacheRows(getInstance(), a1.id).length, 0, 'A1 全格式清空');
    assert.equal(listCacheRows(getInstance(), a2.id).length, 0, 'A2 全格式清空');
    assert.deepEqual(aggregateRow(a1.id), a1Before, 'A1 行/成员引用/revision 不变');
    assert.deepEqual(aggregateRow(a2.id), a2Before, 'A2 行/成员引用/revision 不变');
    assert.equal(
      getInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE id = ?', [hidden.id]).n,
      0,
      '隐藏链接聚合行删除（既有联动）',
    );
    assert.equal(listCacheRows(getInstance(), hidden.id).length, 0, '隐藏聚合快照随 FK 级联');
    assert.equal(stateRowCount(s1), 0, '启停状态行删除（既有联动）');
    assert.equal(accessTokenRowCount(s1), 0, '访问密钥行删除（既有联动）');
    assert.equal(
      getStub().state.subscriptions.some((item) => item.name === s1),
      false,
      '引擎侧订阅已删',
    );

    const audit = latestDeleteAudit(s1);
    assert.ok(audit, '审计行存在');
    assert.equal(audit.clearedAggregates, 2, '清空计数为 2');
    assert.ok(!JSON.stringify(audit).includes('scf-del-c0'), '审计不含快照内容');
    assert.ok(!JSON.stringify(audit).includes('signature'), '审计不含签名');
  } finally {
    deleteAggregateQuietly(getInstance(), a1.id);
    deleteAggregateQuietly(getInstance(), a2.id);
    deleteAggregateQuietly(getInstance(), hidden.id);
  }
});

/** AC-02 专用世界：S1/S2 + 引用/对象成员/未引用/TVBox 聚合 + 两个隐藏链接快照。 */
async function seedNoSpilloverWorld(s1: string, s2: string) {
  await createSubscriptionViaApi(s1);
  await createSubscriptionViaApi(s2);
  const a1 = await createAggregate(nextSlug('b1'), [s1]);
  // 对象成员形态（{name}）：与 aggregateSubscriptionNames 同口径解析。
  const a3Slug = nextSlug('b3');
  const a3 = insertLegacyAggregateRow(getInstance(), {
    slug: a3Slug,
    name: 'scf-del-b3',
    config: { subscriptions: [{ name: s1 }] },
  });
  const b = await createAggregate(nextSlug('bb'), [s2]);
  // TVBox 聚合即使 config 引用了订阅名也不参与联动（kind 过滤）。
  const t = insertLegacyAggregateRow(getInstance(), {
    slug: nextSlug('bt'),
    name: 'scf-del-bt',
    kind: 'tvbox',
    config: { subscriptions: [s1] },
  });
  insertTvboxCacheRow(t);
  const h1 = await createHiddenLink(s1);
  const h2 = await createHiddenLink(s2);
  getStub().state.downloadBody = C0;
  await publicGet(`/sub/${a1.slug}`);
  await publicGet(`/sub/${a3Slug}`);
  await publicGet(`/sub/${b.slug}`);
  await publicGet(`/sub/${h1.slug}`);
  await publicGet(`/sub/${h2.slug}`);
  return { a1, a3, b, t, h1, h2 };
}

test('AC-02：联动不外溢——未引用聚合/隐藏链接/TVBox 不动，隐藏聚合不重复计数', async () => {
  const s1 = 'scf-del-b1-s1';
  const s2 = 'scf-del-b1-s2';
  const { a1, a3, b, t, h1, h2 } = await seedNoSpilloverWorld(s1, s2);
  try {
    assert.equal(listCacheRows(getInstance(), a1.id).length, 1);
    assert.equal(listCacheRows(getInstance(), a3).length, 1);
    assert.equal(listCacheRows(getInstance(), b.id).length, 1);
    assert.equal(listCacheRows(getInstance(), h1.id).length, 1);
    assert.equal(listCacheRows(getInstance(), h2.id).length, 1);
    const bBefore = aggregateRow(b.id);
    const h2RowsBefore = JSON.stringify(listCacheRows(getInstance(), h2.id));
    const tBefore = aggregateRow(t);
    const tvboxBefore = tvboxCacheContent(t);

    const res = await deleteSubscriptionViaApi(s1);
    assert.equal(res.status, 204, res.text);

    assert.equal(listCacheRows(getInstance(), a1.id).length, 0, '引用聚合清空');
    assert.equal(listCacheRows(getInstance(), a3).length, 0, '对象成员引用同样清空');
    assert.equal(listCacheRows(getInstance(), b.id).length, 1, '未引用聚合快照保留');
    assert.deepEqual(aggregateRow(b.id), bBefore, '未引用聚合行不动');
    assert.equal(
      JSON.stringify(listCacheRows(getInstance(), h2.id)),
      h2RowsBefore,
      'S2 隐藏链接快照保留',
    );
    assert.equal(
      getInstance().query.get('SELECT COUNT(*) AS n FROM aggregates WHERE id = ?', [h1.id]).n,
      0,
      'S1 隐藏链接聚合行删除（既有行为）',
    );
    assert.equal(listCacheRows(getInstance(), h1.id).length, 0, 'S1 隐藏聚合快照随级联消失');
    assert.deepEqual(aggregateRow(t), tBefore, 'TVBox 聚合行不动');
    assert.deepEqual(tvboxCacheContent(t), tvboxBefore, 'TVBox 缓存不动');
    const audit = latestDeleteAudit(s1);
    assert.ok(audit, '审计行存在');
    assert.equal(audit.clearedAggregates, 2, '隐藏聚合删除不计入新联动（A1 + 对象成员聚合）');

    const missing = await deleteSubscriptionViaApi('scf-del-missing');
    assert.equal(missing.status, 404, missing.text);
    assert.equal(
      getInstance().query.get(
        'SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND target_name = ?',
        ['subscription.delete', 'scf-del-missing'],
      ).n,
      0,
      '删除不存在订阅无审计行',
    );
    assert.equal(listCacheRows(getInstance(), b.id).length, 1, '联动未执行');
  } finally {
    deleteAggregateQuietly(getInstance(), a1.id);
    deleteAggregateQuietly(getInstance(), a3);
    deleteAggregateQuietly(getInstance(), b.id);
    deleteAggregateQuietly(getInstance(), t);
    deleteAggregateQuietly(getInstance(), h1.id);
    deleteAggregateQuietly(getInstance(), h2.id);
  }
});

test('AC-03：清空失败容错与部分成功——吞错告警、不阻断删除、失败者快照保留', async () => {
  const s1 = 'scf-del-c1-s1';
  await createSubscriptionViaApi(s1);
  const a1 = await createAggregate(nextSlug('c1'), [s1]);
  const a2 = await createAggregate(nextSlug('c2'), [s1]);
  let dropTrigger = null;
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${a1.slug}`);
    await publicGet(`/sub/${a2.slug}`);
    assert.equal(listCacheRows(getInstance(), a1.id).length, 1);
    assert.equal(listCacheRows(getInstance(), a2.id).length, 1);

    dropTrigger = installClearFailureTrigger(a1.id);
    const res = await deleteSubscriptionViaApi(s1);
    assert.equal(res.status, 204, res.text, '联动失败不阻断订阅删除');

    assert.equal(listCacheRows(getInstance(), a2.id).length, 0, 'A2 清空成功');
    assert.equal(listCacheRows(getInstance(), a1.id).length, 1, 'A1 清空失败快照保留');
    assert.equal(requireCacheRow(a1.id, 'mihomo').content, C0, '失败者快照内容原样');
    assert.equal(
      getStub().state.subscriptions.some((item) => item.name === s1),
      false,
      '引擎删除照常完成',
    );
    assert.equal(stateRowCount(s1), 0, '既有联动照常完成');

    assert.ok(await waitForLog('清空引用聚合内容快照失败'), 'warn 日志存在');
    const logText = getInstance().getLog();
    assert.ok(new RegExp(`"aggregateId":${a1.id}\\b`).test(logText), 'warn 日志含失败聚合 id');
    assert.ok(logText.includes('"error":"ERR_SQLITE_ERROR"'), 'warn 日志只含固定错误摘要');
    assert.ok(!logText.includes(INJECTED_ERROR), 'warn 日志不含触发器原始错误文本');
    assert.ok(!logText.includes('scf-del-c0'), '日志不含快照内容');
    assert.ok(!logText.includes('signature'), '日志不含签名');

    const audit = latestDeleteAudit(s1);
    assert.ok(audit, '审计行存在');
    assert.equal(audit.clearedAggregates, 1, '计数只含成功清空的 A2');
    assert.ok(!JSON.stringify(audit).includes(INJECTED_ERROR), '审计不含错误文本');
  } finally {
    if (dropTrigger) dropTrigger();
    deleteAggregateQuietly(getInstance(), a1.id);
    deleteAggregateQuietly(getInstance(), a2.id);
  }
});

test('AC-04：审计 clearedAggregates 场景矩阵（无引用 0、快照为 0 仍计 1）', async () => {
  // (d) 引用但快照行本为 0：清空调用成功即计入。
  const s3 = 'scf-del-d1-s3';
  await createSubscriptionViaApi(s3);
  const d = await createAggregate(nextSlug('d1'), [s3]);
  try {
    assert.equal(listCacheRows(getInstance(), d.id).length, 0, '前置：聚合无快照行');
    await deleteSubscriptionViaApi(s3);
    const auditD = latestDeleteAudit(s3);
    assert.ok(auditD, '审计行存在');
    assert.equal(auditD.clearedAggregates, 1, '(d) 快照行本为 0 仍计 1');
  } finally {
    deleteAggregateQuietly(getInstance(), d.id);
  }

  // (b) 无任何聚合引用：字段存在且为 0。
  const s4 = 'scf-del-d1-s4';
  await createSubscriptionViaApi(s4);
  await deleteSubscriptionViaApi(s4);
  const auditB = latestDeleteAudit(s4);
  assert.ok(auditB, '审计行存在');
  assert.ok('clearedAggregates' in auditB, '(b) 字段始终写入');
  assert.equal(auditB.clearedAggregates, 0, '(b) 无引用为 0');
});

test('AC-04：清空全部失败计 0；审计降级（删除前快照取不到）字段照写', async () => {
  // (c) 引用但清空全部失败：计数为 0，快照保留。
  const s5 = 'scf-del-e1-s5';
  await createSubscriptionViaApi(s5);
  const e1 = await createAggregate(nextSlug('e1'), [s5]);
  const e2 = await createAggregate(nextSlug('e2'), [s5]);
  let dropTrigger = null;
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${e1.slug}`);
    await publicGet(`/sub/${e2.slug}`);
    dropTrigger = installClearFailureTrigger(e1.id, e2.id);
    const res = await deleteSubscriptionViaApi(s5);
    assert.equal(res.status, 204, res.text);
    assert.equal(listCacheRows(getInstance(), e1.id).length, 1, 'e1 快照保留');
    assert.equal(listCacheRows(getInstance(), e2.id).length, 1, 'e2 快照保留');
    const auditAllFailed = latestDeleteAudit(s5);
    assert.ok(auditAllFailed, '审计行存在');
    assert.equal(auditAllFailed.clearedAggregates, 0, '(c) 全部失败计 0');
  } finally {
    if (dropTrigger) dropTrigger();
    deleteAggregateQuietly(getInstance(), e1.id);
    deleteAggregateQuietly(getInstance(), e2.id);
  }

  // 审计降级：删除前订阅快照取不到（/api/subs 失败），before 为 null，字段照写。
  const s6 = 'scf-del-e1-s6';
  await createSubscriptionViaApi(s6);
  // 本地可定位需要显式本地记录（state/token/体检/隐藏链接）；引擎读失败时不依赖聚合文本反查。
  await setSubscriptionEnabled(getInstance(), s6, true);
  const f = await createAggregate(nextSlug('ef'), [s6]);
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${f.slug}`);
    getStub().setBehavior({ kind: 'http-error', status: 500, pathPrefix: '/api/subs' });
    const res = await deleteSubscriptionViaApi(s6);
    assert.equal(res.status, 204, res.text);
    const audit = latestDeleteAudit(s6);
    assert.ok(audit, '审计行存在');
    assert.equal(typeof audit.hiddenLinks, 'number');
    assert.ok(!JSON.stringify(audit).includes('sourceHost'), '降级 detail 无来源主机');
    assert.equal(audit.clearedAggregates, 1, '降级场景字段照写');
  } finally {
    deleteAggregateQuietly(getInstance(), f.id);
  }
});

test('AC-05：删除后公开链接不再回流已删节点；编辑保存后恢复 fresh', async () => {
  const s1 = 'scf-del-f1-s1';
  const s2 = 'scf-del-f1-s2';
  await createSubscriptionViaApi(s1);
  await createSubscriptionViaApi(s2);
  const a = await createAggregate(nextSlug('f1'), [s1]);
  try {
    getStub().state.downloadBody = C0;
    const fresh = await publicGet(`/sub/${a.slug}`);
    assert.equal(fresh.status, 200, fresh.text);
    assert.equal(fresh.headers['x-subdeck-cache'], 'fresh');
    assert.equal(requireCacheRow(a.id, 'mihomo').content, C0, '快照已写入');

    // 对照：删除前同源故障会回退旧快照（回流机理存在）。
    getStub().setBehavior({ kind: 'http-error', status: 404, collection: `__subdeck_agg_${a.id}` });
    ageCache(getInstance(), a.id, 'mihomo');
    const stale = await publicGet(`/sub/${a.slug}`);
    assert.equal(stale.status, 200, stale.text);
    assert.equal(stale.text, C0, '删除前 stale 回退旧内容');
    assert.equal(stale.headers['x-subdeck-cache'], 'stale');

    getStub().setBehavior(null);
    const res = await deleteSubscriptionViaApi(s1);
    assert.equal(res.status, 204, res.text);
    assert.equal(listCacheRows(getInstance(), a.id).length, 0, '联动清空快照');

    getStub().setBehavior({ kind: 'http-error', status: 404, collection: `__subdeck_agg_${a.id}` });
    const afterDelete = await publicGet(`/sub/${a.slug}`);
    assert.equal(afterDelete.status, 502, afterDelete.text);
    assert.equal(afterDelete.text, 'Format Unavailable');
    assert.equal(afterDelete.headers['x-subdeck-cache'], undefined, '错误响应无缓存头');
    assert.equal(afterDelete.headers['x-subdeck-cache-age'], undefined, '错误响应无 Age');
    assert.ok(!afterDelete.text.includes('scf-del-c0'), '不再回流已删节点');

    // 编辑聚合替换成员并保存后恢复 fresh。
    getStub().setBehavior(null);
    getStub().state.downloadBody = C1;
    const detail = await getInstance().request(`/api/v1/aggregates/${a.id}`);
    assert.equal(detail.status, 200, detail.text);
    const current = detail.body.data;
    const saved = await getInstance().request(`/api/v1/aggregates/${a.id}`, {
      method: 'PUT',
      headers: { 'if-match': detail.headers.etag },
      body: {
        name: current.name,
        config: { ...current.config, subscriptions: [s2] },
      },
    });
    assert.equal(saved.status, 200, saved.text);
    const recovered = await publicGet(`/sub/${a.slug}`);
    assert.equal(recovered.status, 200, recovered.text);
    assert.equal(recovered.text, C1, '重新生成内容');
    assert.equal(recovered.headers['x-subdeck-cache'], 'fresh', '恢复 fresh');
    assert.ok(!recovered.text.includes('scf-del-c0'), '旧节点不回流');
  } finally {
    deleteAggregateQuietly(getInstance(), a.id);
  }
});

test('AC-07：订阅名称不可改（422），与内容快照/隐藏链接/状态无关', async () => {
  const s1 = 'scf-del-g1-s1';
  await createSubscriptionViaApi(s1);
  const hidden = await createHiddenLink(s1);
  // 状态行存在即可；成员保持启用以便公开生成写入快照。
  await setSubscriptionEnabled(getInstance(), s1, true);
  const a = await createAggregate(nextSlug('g1'), [s1]);
  try {
    getStub().state.downloadBody = C0;
    await publicGet(`/sub/${a.slug}`);
    await publicGet(`/sub/${hidden.slug}`);
    const rowBefore = requireCacheRow(a.id, 'mihomo');
    const aBefore = aggregateRow(a.id);

    const res = await getInstance().request(`/api/v1/subscriptions/${subscriptionIdForName(s1)}`, {
      method: 'PUT',
      body: { name: 'scf-del-g1-s1b' },
    });
    assert.equal(res.status, 422, res.text);
    assert.equal(res.body.error.code, 'subscription_name_immutable');

    assert.equal(listCacheRows(getInstance(), a.id).length, 1, '拒绝改名不清空可见聚合快照');
    const rowAfter = requireCacheRow(a.id, 'mihomo');
    assert.equal(rowAfter.content, rowBefore.content, '快照内容不变');
    assert.equal(rowAfter.cached_at, rowBefore.cached_at, '快照时间不变');
    assert.deepEqual(aggregateRow(a.id), aBefore, '聚合行/成员引用/revision 不变');
    const hiddenRow = getInstance().query.get('SELECT config FROM aggregates WHERE id = ?', [
      hidden.id,
    ]) as AggregateConfigRow;
    assert.deepEqual(JSON.parse(hiddenRow.config).subscriptions, [s1], '隐藏链接成员不变');
    assert.equal(stateRowCount(s1), 1, '状态行不变');
  } finally {
    deleteAggregateQuietly(getInstance(), a.id);
    deleteAggregateQuietly(getInstance(), hidden.id);
    await deleteSubscriptionViaApi(s1).catch(() => {});
  }
});
