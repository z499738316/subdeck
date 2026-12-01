// 代理订阅内容快照单测：签名、成员预检、冷却边界、覆盖/失败、元数据与级联。
// 进程内临时 DATA_DIR；不启服务、不访问外网、不写仓库 data/。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HttpError } from '../src/errors.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-unit-'));
process.env.DATA_DIR = dataDir;
const { db } = await import('../src/db.js');
const {
  clearAggregateContentCache,
  getAggregateContentCacheInfo,
  inspectAggregateContentCache,
  isAllMembersDisabledError,
  markAggregateContentCacheFailure,
  saveAggregateContentCache,
} = await import('../src/aggregates.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function insertAggregateRow({
  id = 101,
  slug = 'scf-unit',
  revision = 1,
  accessToken = '',
  subscriptions = ['scf-sub-a'],
  collection = '',
} = {}) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO aggregates
       (id, slug, name, kind, collection, rule_ids, rule_policies, options, config,
        access_token, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, ?, ?, 'substore', ?, '[]', '{}', '{}', ?, ?, 1, 0, ?, ?, ?)`,
  ).run(
    Number(id),
    String(slug),
    String(slug),
    String(collection),
    JSON.stringify({ subscriptions }),
    accessToken || null,
    Number(revision),
    now,
    now,
  );
}

function aggregateOf({
  id = 101,
  slug = 'scf-unit',
  revision = 1,
  accessToken = '',
  subscriptions = ['scf-sub-a'],
} = {}) {
  return {
    id,
    slug,
    revision,
    accessToken,
    collection: '',
    config: { subscriptions },
  };
}

const FORMAT = { id: 'mihomo', label: 'mihomo', contentType: 'text/yaml; charset=utf-8' };
const OPTIONS = { includeUnsupportedProxy: false, prettyYaml: false, noFlow: false };
const HEX40 = /^[0-9a-f]{40}$/;

function signatureOf(aggregate, format = FORMAT, options = OPTIONS, now = Date.now()) {
  return inspectAggregateContentCache(aggregate, format, options, now).signature;
}

test('签名：逐字段变化都改变 sha1，且不依赖 publicBaseUrl/Host', () => {
  const base = aggregateOf();
  const baseSignature = signatureOf(base);
  assert.match(baseSignature, HEX40);
  assert.equal(signatureOf(base), baseSignature, '同输入确定性');

  const variants = [
    ['id', aggregateOf({ id: 102 })],
    ['slug', aggregateOf({ slug: 'scf-unit-2' })],
    ['revision', aggregateOf({ revision: 2 })],
    ['accessToken', aggregateOf({ accessToken: 'scf-access-token' })],
  ];
  for (const [label, variant] of variants) {
    assert.notEqual(signatureOf(variant), baseSignature, `${label} 必须改变签名`);
  }
  assert.notEqual(signatureOf(base, { ...FORMAT, id: 'shadowrocket' }), baseSignature, 'format id');
  for (const key of Object.keys(OPTIONS)) {
    assert.notEqual(
      signatureOf(base, FORMAT, { ...OPTIONS, [key]: true }),
      baseSignature,
      `options.${key}`,
    );
  }
  // 别名归一由 resolveAggregateFormat 处理，签名只接收解析后的 id：同 id 同签名。
  assert.equal(signatureOf(base, { ...FORMAT, id: 'mihomo' }), baseSignature);
});

test('签名：成员按配置顺序去重；停用与特殊字符均改变签名', () => {
  const ordered = aggregateOf({ subscriptions: ['scf-sub-a', 'scf-sub-b'] });
  const reversed = aggregateOf({ subscriptions: ['scf-sub-b', 'scf-sub-a'] });
  const duplicated = aggregateOf({ subscriptions: ['scf-sub-a', 'scf-sub-a', 'scf-sub-b'] });
  const orderedSignature = signatureOf(ordered);
  assert.notEqual(orderedSignature, signatureOf(reversed), '顺序');
  assert.equal(signatureOf(duplicated), orderedSignature, '去重');

  const special = aggregateOf({ subscriptions: ['scf-a,b', 'scf-"quoted"'] });
  const specialOther = aggregateOf({ subscriptions: ['scf-a', 'b', 'scf-"quoted"'] });
  assert.notEqual(signatureOf(special), signatureOf(specialOther), '特殊字符不碰撞');

  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, 0, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run('scf-sub-b', new Date().toISOString());
  try {
    const oneEnabled = aggregateOf({ subscriptions: ['scf-sub-a', 'scf-sub-b'] });
    assert.notEqual(signatureOf(oneEnabled), orderedSignature, '停用成员改变签名');
    const membership = inspectAggregateContentCache(oneEnabled, FORMAT, OPTIONS).membership;
    assert.deepEqual(membership.enabled, ['scf-sub-a']);
    assert.equal(membership.allDisabled, false);
  } finally {
    db.prepare('DELETE FROM subscription_states WHERE name = ?').run('scf-sub-b');
  }

  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, 0, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run('scf-sub-a', new Date().toISOString());
  try {
    const membership = inspectAggregateContentCache(aggregateOf(), FORMAT, OPTIONS).membership;
    assert.equal(membership.allDisabled, true);
  } finally {
    db.prepare('DELETE FROM subscription_states WHERE name = ?').run('scf-sub-a');
  }
});

test('冷却：299/300/301 秒边界与固定窗口（不滑动续期）', () => {
  insertAggregateRow({ id: 201, slug: 'scf-unit-cooldown' });
  const aggregate = aggregateOf({ id: 201, slug: 'scf-unit-cooldown' });
  const signature = signatureOf(aggregate);
  const base = Date.parse('2026-12-01T00:00:00.000Z');
  assert.equal(
    saveAggregateContentCache({
      aggregateId: 201,
      formatId: 'mihomo',
      signature,
      content: 'proxies: [scf-c0]\n',
      cachedAt: new Date(base - 90_000).toISOString(),
    }),
    true,
  );
  assert.equal(
    inspectAggregateContentCache(aggregate, FORMAT, OPTIONS, base).cooldownActive,
    false,
  );
  markAggregateContentCacheFailure({
    aggregateId: 201,
    formatId: 'mihomo',
    signature,
    failedAt: new Date(base).toISOString(),
    error: new HttpError(404, '订阅引擎返回 404'),
  });
  assert.equal(
    inspectAggregateContentCache(aggregate, FORMAT, OPTIONS, base + 299_000).cooldownActive,
    true,
  );
  assert.equal(
    inspectAggregateContentCache(aggregate, FORMAT, OPTIONS, base + 299_999).cooldownActive,
    true,
  );
  assert.equal(
    inspectAggregateContentCache(aggregate, FORMAT, OPTIONS, base + 300_000).cooldownActive,
    false,
  );
  assert.equal(
    inspectAggregateContentCache(aggregate, FORMAT, OPTIONS, base + 301_000).cooldownActive,
    false,
  );
});

test('成功覆盖内容并清空失败字段；失败只写匹配签名且不改内容', () => {
  insertAggregateRow({ id: 202, slug: 'scf-unit-overwrite' });
  const aggregate = aggregateOf({ id: 202, slug: 'scf-unit-overwrite' });
  const signature = signatureOf(aggregate);
  const t0 = '2026-12-01T00:00:00.000Z';
  saveAggregateContentCache({
    aggregateId: 202,
    formatId: 'mihomo',
    signature,
    content: 'proxies: [scf-c0]\n',
    cachedAt: t0,
  });
  markAggregateContentCacheFailure({
    aggregateId: 202,
    formatId: 'mihomo',
    signature,
    failedAt: '2026-12-01T00:01:00.000Z',
    error: new HttpError(504, '订阅引擎请求超时'),
  });
  let row = db.prepare('SELECT * FROM subscription_content_cache WHERE aggregate_id = 202').get();
  assert.equal(row.last_error, '订阅引擎请求超时');
  assert.equal(row.last_failed_at, '2026-12-01T00:01:00.000Z');
  assert.equal(row.content, 'proxies: [scf-c0]\n', '失败不覆盖内容');
  assert.equal(row.cached_at, t0, '失败不改 cached_at');

  // 失配签名不写失败字段。
  markAggregateContentCacheFailure({
    aggregateId: 202,
    formatId: 'mihomo',
    signature: 'f'.repeat(40),
    failedAt: '2026-12-01T00:02:00.000Z',
    error: new HttpError(502, '不应写入'),
  });
  row = db.prepare('SELECT * FROM subscription_content_cache WHERE aggregate_id = 202').get();
  assert.equal(row.last_failed_at, '2026-12-01T00:01:00.000Z');
  assert.equal(row.last_error, '订阅引擎请求超时');

  saveAggregateContentCache({
    aggregateId: 202,
    formatId: 'mihomo',
    signature,
    content: 'proxies: [scf-c1]\n',
    cachedAt: '2026-12-01T00:03:00.000Z',
  });
  row = db.prepare('SELECT * FROM subscription_content_cache WHERE aggregate_id = 202').get();
  assert.equal(row.content, 'proxies: [scf-c1]\n');
  assert.equal(row.cached_at, '2026-12-01T00:03:00.000Z');
  assert.equal(row.last_error, null);
  assert.equal(row.last_failed_at, null);
});

test('错误摘要只含类别/状态，不复制 URL、token 或 uuid', () => {
  insertAggregateRow({ id: 203, slug: 'scf-unit-error' });
  const aggregate = aggregateOf({ id: 203, slug: 'scf-unit-error' });
  const signature = signatureOf(aggregate);
  saveAggregateContentCache({
    aggregateId: 203,
    formatId: 'mihomo',
    signature,
    content: 'proxies: [scf-c0]\n',
    cachedAt: '2026-12-01T00:00:00.000Z',
  });
  const cases = [
    [404, '订阅引擎返回 404'],
    [504, '订阅引擎请求超时'],
    [503, '订阅引擎尚未启动'],
    [400, '订阅引擎返回 400'],
    [422, '订阅引擎返回 422'],
    [502, '订阅引擎返回异常'],
    [500, '内容生成失败'],
  ];
  for (const [status, expected] of cases) {
    const summary = markAggregateContentCacheFailure({
      aggregateId: 203,
      formatId: 'mihomo',
      signature,
      failedAt: '2026-12-01T00:00:00.000Z',
      error: new HttpError(
        status,
        'https://example.invalid/sub?token=scf-secret-token uuid=scf-node-uuid password=scf-pass',
      ),
    });
    assert.equal(summary, expected, `status ${status}`);
    const row = db
      .prepare('SELECT last_error FROM subscription_content_cache WHERE aggregate_id = 203')
      .get();
    assert.equal(row.last_error, expected);
    assert.ok(!row.last_error.includes('scf-secret-token'));
    assert.ok(!row.last_error.includes('scf-node-uuid'));
    assert.ok(!row.last_error.includes('example.invalid'));
    assert.ok(row.last_error.length <= 1000);
  }
});

test('空内容行按无快照；元数据白名单无 content/signature；清除与级联', () => {
  insertAggregateRow({ id: 204, slug: 'scf-unit-info', subscriptions: ['scf-sub-a', 'scf-sub-b'] });
  const aggregate = aggregateOf({
    id: 204,
    slug: 'scf-unit-info',
    subscriptions: ['scf-sub-a', 'scf-sub-b'],
  });
  const signature = signatureOf(aggregate);
  const content = 'proxies:\n- name: scf-节点\n';
  saveAggregateContentCache({
    aggregateId: 204,
    formatId: 'mihomo',
    signature,
    content,
    cachedAt: '2026-12-01T00:00:00.000Z',
  });
  saveAggregateContentCache({
    aggregateId: 204,
    formatId: 'shadowrocket',
    signature: signatureOf(aggregate, { ...FORMAT, id: 'shadowrocket' }),
    content: 'scf-shadow\n',
    cachedAt: '2026-12-01T00:00:00.000Z',
  });
  const info = getAggregateContentCacheInfo(204);
  assert.equal(info.length, 2);
  for (const entry of info) {
    assert.deepEqual(Object.keys(entry).sort(), [
      'bytes',
      'cachedAt',
      'formatId',
      'lastError',
      'lastFailedAt',
    ]);
    assert.equal(typeof entry.bytes, 'number');
  }
  assert.equal(
    info.find((entry) => entry.formatId === 'mihomo').bytes,
    Buffer.byteLength(content, 'utf8'),
  );
  assert.ok(!JSON.stringify(info).includes(content));

  db.prepare(
    "UPDATE subscription_content_cache SET content = '' WHERE aggregate_id = 204 AND format_id = 'mihomo'",
  ).run();
  const empty = inspectAggregateContentCache(aggregate, FORMAT, OPTIONS);
  assert.equal(empty.matched, false, '空内容视为无快照');
});

test('清除幂等与删除聚合级联清理', () => {
  const signature = signatureOf(aggregateOf({ id: 204, slug: 'scf-unit-info' }));
  saveAggregateContentCache({
    aggregateId: 204,
    formatId: 'mihomo',
    signature,
    content: 'proxies: [scf-clear]\n',
    cachedAt: '2026-12-01T00:00:00.000Z',
  });
  assert.equal(clearAggregateContentCache(204), 2);
  assert.equal(clearAggregateContentCache(204), 0, '幂等');

  saveAggregateContentCache({
    aggregateId: 204,
    formatId: 'mihomo',
    signature,
    content: 'proxies: [scf-cascade]\n',
    cachedAt: '2026-12-01T00:00:00.000Z',
  });
  db.prepare('DELETE FROM aggregates WHERE id = 204').run();
  assert.equal(
    db
      .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = 204')
      .get().n,
    0,
    '删除聚合级联清理快照',
  );
});

test('全停用来源标记可识别，引擎 503 不误判', () => {
  const hard = new HttpError(503, '全部停用', { code: 'aggregate_members_all_disabled' });
  assert.equal(isAllMembersDisabledError(hard), true);
  assert.equal(isAllMembersDisabledError(new HttpError(503, '订阅引擎尚未启动')), false);
  assert.equal(isAllMembersDisabledError(new HttpError(502, 'x')), false);
});

test('快照读/写库异常：读按无快照、写失败不改变成功响应', () => {
  const aggregate = aggregateOf({ id: 301, slug: 'scf-unit-dbfail' });
  db.exec('DROP TABLE subscription_content_cache');
  try {
    const inspected = inspectAggregateContentCache(aggregate, FORMAT, OPTIONS);
    assert.equal(inspected.matched, false, '读异常按无快照');
    assert.equal(inspected.cooldownActive, false);
    assert.equal(
      saveAggregateContentCache({
        aggregateId: 301,
        formatId: 'mihomo',
        signature: inspected.signature,
        content: 'proxies: []\n',
        cachedAt: '2026-12-01T00:00:00.000Z',
      }),
      false,
      '写失败返回 false 且不抛错',
    );
    assert.deepEqual(getAggregateContentCacheInfo(301), [], '元数据读异常按空');
  } finally {
    db.exec(`CREATE TABLE IF NOT EXISTS subscription_content_cache (
      aggregate_id   INTEGER NOT NULL,
      format_id      TEXT    NOT NULL,
      signature      TEXT    NOT NULL,
      content        TEXT    NOT NULL,
      cached_at      TEXT    NOT NULL,
      last_error     TEXT,
      last_failed_at TEXT,
      PRIMARY KEY (aggregate_id, format_id),
      FOREIGN KEY(aggregate_id) REFERENCES aggregates(id) ON DELETE CASCADE
    )`);
  }
});
