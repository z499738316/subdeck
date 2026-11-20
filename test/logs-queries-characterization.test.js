/*
 * logs 查询过滤域特征测试（S4-11）：拆分前锁定 getResourceAvailability、
 * accessFilters/listAccessLogs（过滤 + 分页 + 排序 + channelNameOf）、
 * auditFilters/listAuditLogs 的完整输出与 logs 导出面。
 *
 * - 只 import base（49468ae）上已有的 src/logs.js、src/db.js、src/resources.js
 *   与 Node 内置模块、./fixtures/**，保证同一文件能在拆分前后跑通。
 * - accessFilters / auditFilters 是私有函数，经 listAccessLogs / listAuditLogs
 *   的行集差异与分页元数据间接锁定；SQL 文本不变由字面量多重集比对
 *   （prep/s411-parity.mjs）另行保证。
 * - 所有查询显式传 now: NOW（三个门面签名都接受 now），不 mock timers。
 * - 期望值 test/fixtures/logs-queries-characterization.json 由 base 实现生成
 *   （每个用例一行编码字符串，undefined 用 {"$undef":true} 占位，锁 key 顺序）；
 *   本文件不提供重新生成开关，快照缺失时只把草稿写到系统临时目录并让测试失败。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  NOW,
  availabilityTarget,
  seedAccessLogs,
  seedAuditLogs,
  seedAvailability,
} from './fixtures/logs-queries-characterization.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s411lq-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource } = await import('../src/db.js');
const { normalizeResourceInput } = await import('../src/resources.js');
const {
  flushAccessLogs,
  getResourceAvailability,
  listAccessLogs,
  listAuditLogs,
  recordAccessLog,
  recordAuditLog,
} = await import('../src/logs.js');

const deps = {
  db,
  insertResource,
  normalizeResourceInput,
  recordAccessLog,
  recordAuditLog,
  flushAccessLogs,
};

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'logs-queries-characterization.json',
);
const EXPECTED = fs.existsSync(fixturePath)
  ? JSON.parse(fs.readFileSync(fixturePath, 'utf8'))
  : null;
const DRAFT = {};
const USED = new Set();

test.after(() => {
  if (!EXPECTED) {
    const draft = path.join(os.tmpdir(), 'logs-queries-characterization.draft.json');
    fs.writeFileSync(draft, `${JSON.stringify(DRAFT, null, 2)}\n`);
  }
  try {
    flushAccessLogs();
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function encode(value) {
  return JSON.stringify(value, (_key, item) => (item === undefined ? { $undef: true } : item));
}

function expectSnapshot(id, value) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  const text = encode(value);
  if (!EXPECTED) {
    DRAFT[id] = text;
    return;
  }
  assert.equal(text, EXPECTED[id], `${id} 与 base 快照不一致`);
}

/* ------------------------------------------------------------------ */
/* L1 getResourceAvailability                                          */
/* ------------------------------------------------------------------ */

test('L1 归属优先级、ok/fail 口径、窗口与时区交叉全量快照', () => {
  const seeded = seedAvailability(deps);
  const target = availabilityTarget(seeded);
  const cases = [
    ['l1/24h/0', '24h', 0],
    ['l1/24h/480', '24h', 480],
    ['l1/7d/0', '7d', 0],
    ['l1/7d/480', '7d', 480],
    ['l1/30d/0', '30d', 0],
    ['l1/30d/480', '30d', 480],
  ];
  for (const [id, range, tz] of cases) {
    expectSnapshot(
      id,
      getResourceAvailability({ resource: target, range, now: NOW, tzMinutes: tz }),
    );
  }
});

test('L1 无归属行：不存在的资源得到空桶与 null availability', () => {
  const seeded = seedAvailability(deps);
  assert.equal(seeded.alpha.id, 1);
  expectSnapshot(
    'l1/missing-resource',
    getResourceAvailability({
      resource: { id: 9999, slug: 's411-none', name: '', ai: {} },
      range: '24h',
      now: NOW,
    }),
  );
});

test('L1 非法 range 回落 24h', () => {
  const seeded = seedAvailability(deps);
  const target = availabilityTarget(seeded);
  for (const range of ['1y', '', undefined]) {
    const actual = getResourceAvailability({ resource: target, range, now: NOW });
    assert.equal(encode(actual), EXPECTED['l1/24h/0'], `range=${String(range)}`);
  }
});

/* ------------------------------------------------------------------ */
/* L2 listAccessLogs（accessFilters 经行集差异间接锁定）                */
/* ------------------------------------------------------------------ */

test('L2 参数矩阵全量快照：过滤 / 搜索 / 分页 / 渠道', () => {
  const { beta } = seedAccessLogs(deps);
  const cases = [
    ['l2/default', {}],
    ['l2/kind-tvbox', { kind: 'tvbox' }],
    ['l2/kind-invalid', { kind: 'DROP TABLE' }],
    ['l2/status-error', { status: 'error' }],
    ['l2/status-success', { status: 'success' }],
    ['l2/q-target', { q: '名称命中' }],
    ['l2/q-slug', { q: 's411-slug-hit' }],
    ['l2/q-path', { q: 's411-path-hit' }],
    ['l2/q-variant', { q: 's411-variant-hit' }],
    ['l2/q-detail', { q: 's411-req-abc123' }],
    ['l2/q-escape-percent', { q: '100%' }],
    ['l2/q-escape-underscore', { q: '50_' }],
    ['l2/model', { model: 's411-beta-model' }],
    ['l2/stream-1', { stream: 1 }],
    ['l2/stream-str', { stream: '1' }],
    ['l2/stream-true', { stream: true }],
    ['l2/stream-0', { stream: 0 }],
    ['l2/stream-empty', { stream: '' }],
    ['l2/range-24h', { range: '24h' }],
    ['l2/range-90d', { range: '90d' }],
    ['l2/resource-id', { resourceId: beta.id }],
    ['l2/resource-id-unknown', { resourceId: 9999 }],
    ['l2/resource-slug', { resourceSlug: 's411-gamma' }],
    ['l2/channel-hist', { channel: 's411-历史渠道' }],
    ['l2/channel-none', { channel: '__none__' }],
    ['l2/channel-empty', { channel: '' }],
    ['l2/page-0', { page: 0 }],
    ['l2/page-negative', { page: -3 }],
    ['l2/page-large', { page: 999 }],
    ['l2/page-size-5', { pageSize: 5 }],
    ['l2/page-size-200', { pageSize: 200 }],
    ['l2/page-size-x', { pageSize: 'x' }],
  ];
  for (const [id, params] of cases) {
    expectSnapshot(id, listAccessLogs({ now: NOW, ...params }));
  }
});

test('L2 同 created_at 多行按 id 降序稳定排序', () => {
  seedAccessLogs(deps);
  const page = listAccessLogs({ now: NOW, q: '同刻', pageSize: '5' });
  assert.equal(page.pageSize, 10);
  assert.deepEqual(
    page.items.map((item) => item.targetName),
    ['同刻三', '同刻二', '同刻一'],
  );
});

/* ------------------------------------------------------------------ */
/* L3 listAuditLogs（auditFilters 经行集差异间接锁定）                  */
/* ------------------------------------------------------------------ */

test('L3 参数矩阵全量快照：窗口 / all / 回落 / 搜索 / 分页', () => {
  seedAuditLogs(deps);
  const cases = [
    ['l3/default', {}],
    ['l3/range-7d', { range: '7d' }],
    ['l3/range-90d', { range: '90d' }],
    ['l3/range-all', { range: 'all' }],
    ['l3/range-invalid', { range: 'bogus' }],
    ['l3/q-action', { q: 'create' }],
    ['l3/q-target', { q: '审计资源' }],
    ['l3/q-username', { q: '操作员' }],
    ['l3/q-detail', { q: '审计详情' }],
    ['l3/q-escape-percent', { q: '50%' }],
    ['l3/pagination', { page: 2, pageSize: 2 }],
    ['l3/page-large', { page: 99, pageSize: 3 }],
  ];
  for (const [id, params] of cases) {
    expectSnapshot(id, listAuditLogs({ now: NOW, ...params }));
  }
});

/* ------------------------------------------------------------------ */
/* L4 导出面                                                           */
/* ------------------------------------------------------------------ */

test('L4 logs 导出面', async () => {
  expectSnapshot('l4/export-names', Object.keys(await import('../src/logs.js')).sort());
});

test('快照文件存在，且与本文件用到的用例一一对应', () => {
  assert.ok(EXPECTED, `缺少 ${fixturePath}（草稿已写入系统临时目录）`);
  assert.deepEqual([...USED].sort(), Object.keys(EXPECTED).sort());
});
