/*
 * 订阅节点统计存储/历史/序列/失败兜底（4.9.0，S-01～S-12 与 H-12/13/16/18/19）：
 * 临时 DATA_DIR、注入时钟/解析器/调度器；不写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { createNodeStatsService } from '../src/modules/b3b/aggregates/node-stats/service.js';
import { NodeStatsParseError } from '../src/modules/b3b/aggregates/node-stats/parser.js';
import { memberSequence } from '../src/modules/b3b/aggregates/node-stats/sequence.js';
import type { NodeSummary } from '../src/modules/b3b/aggregates/node-stats/summarize.js';

type ServiceOptions = NonNullable<Parameters<typeof createNodeStatsService>[0]>;

type NodeDropConfig = {
  enabled: boolean;
  minCount: number;
  minPercent: number;
  cooldownHours: number;
};

type Aggregate = {
  id: number;
  kind: string;
  hidden: boolean;
  collection: string;
  config: {
    subscriptions: string[];
    nodeDrop: NodeDropConfig;
    [key: string]: unknown;
  };
};

type ServiceContextState = {
  now: number;
  clock: () => number;
  next: { error?: Error; summary?: NodeSummary } | null;
  calls: unknown[];
  enabled: Map<string, boolean>;
  db: Database;
};

type PointView = {
  nodeCount: number;
  statsAt: string;
  memberSequence: string;
  protocolCounts: Record<string, number>;
  regionCounts: Record<string, number>;
  partial: boolean;
};

type ChangeView = {
  kind: string;
  totalDelta: number;
  protocolDelta: Record<string, number>;
  regionDelta: Record<string, number>;
};

type FormatView = {
  format: string;
  latest: PointView | null;
  failure: { category: string } | null;
  change: ChangeView | null;
  dropped: boolean;
  seriesChanged: boolean;
};

type QualityView = { latest: PointView | null; formats?: FormatView[] };

function makeTempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-node-stats-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function summary(
  nodeCount: number,
  {
    protocols = { ss: nodeCount },
    regions = { 香港: nodeCount },
    duplicate = 0,
  }: {
    protocols?: Record<string, number>;
    regions?: Record<string, number>;
    duplicate?: number;
  } = {},
): NodeSummary {
  return {
    nodeCount,
    dedupeCount: nodeCount - duplicate,
    duplicateCount: duplicate,
    protocolCounts: protocols,
    regionCounts: regions,
  };
}

function aggregate(
  id: number,
  {
    subscriptions = ['m1', 'm2'],
    collection = '',
    config = {},
  }: { subscriptions?: string[]; collection?: string; config?: Record<string, unknown> } = {},
): Aggregate {
  return {
    id,
    kind: 'substore',
    hidden: false,
    collection,
    config: {
      subscriptions,
      nodeDrop: { enabled: false, minCount: 5, minPercent: 20, cooldownHours: 6 },
      ...config,
    },
  };
}

function createContext(t: TestContext, options: ServiceOptions = {}) {
  const dir = makeTempDir(t);
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  for (let id = 1; id <= 3; id += 1) {
    db.prepare(
      "INSERT INTO aggregates (id, slug, name, kind, collection, created_at, updated_at) VALUES (?, ?, ?, 'substore', '', datetime('now'), datetime('now'))",
    ).run(id, `nqs-seed-${id}`, `seed ${id}`);
  }
  const state: ServiceContextState = {
    now: Date.parse('2026-12-08T00:00:00.000Z'),
    clock: () => state.now,
    next: null,
    calls: [],
    enabled: new Map(),
    db,
  };
  const enabled = (name: string) => state.enabled.get(name) !== false;
  const service = createNodeStatsService({
    db,
    clock: state.clock,
    isSubscriptionEnabled: enabled,
    dispatch: (payload) => {
      state.calls.push(payload);
      return { matched: 1, queued: 1 };
    },
    parse: async () => {
      const next = state.next;
      if (next?.error) throw next.error;
      assert.ok(next?.summary, '注入摘要缺失');
      return next.summary;
    },
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
    ...options,
  });
  t.after(() => service.dispose());
  return Object.assign(state, { service, dir });
}

async function push(
  ctx: ReturnType<typeof createContext>,
  {
    aggregateValue,
    format = 'mihomo',
    value,
    partial = false,
  }: {
    aggregateValue?: Aggregate;
    format?: string;
    value?: NodeSummary | Error;
    partial?: boolean;
  } = {},
) {
  ctx.next = value instanceof Error ? { error: value } : { summary: value };
  const ok = ctx.service.schedule({
    aggregate: aggregateValue || aggregate(1),
    formatId: format,
    body: 'stub',
    partial,
  });
  await ctx.service.flush();
  return ok;
}

function formatView(
  ctx: ReturnType<typeof createContext>,
  aggregateValue: Aggregate,
  format = 'mihomo',
) {
  const formats = (ctx.service.qualityView(aggregateValue, { detail: true }) as QualityView)
    .formats;
  assert.ok(formats, '缺少格式列表');
  const view = formats.find((item) => item.format === format);
  assert.ok(view, `缺少格式视图 ${format}`);
  return view;
}

// 批次 10j：质量视图的可空字段在使用前显式收窄（缺失即失败，与直接解引用等价）。
function requireLatest(view: { latest: PointView | null }): PointView {
  assert.ok(view.latest, '缺少最新点');
  return view.latest;
}

function requireChange(view: { change: ChangeView | null }): ChangeView {
  assert.ok(view.change, '缺少变化视图');
  return view.change;
}

function requireFailure(view: { failure: { category: string } | null }): { category: string } {
  assert.ok(view.failure, '缺少失败视图');
  return view.failure;
}

function requireFormats(view: QualityView): FormatView[] {
  assert.ok(view.formats, '缺少格式列表');
  return view.formats;
}

// 批次 10j：解析 promise 在回调内装配；未装配即失败（与直接调用 undefined 等价的守卫）。
function requireRelease(
  release: ((value: NodeSummary) => void) | null,
): (value: NodeSummary) => void {
  assert.ok(release, '解析未开始');
  return release;
}

function requireRow(db: Database, sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function countRows(db: Database) {
  return Number(requireRow(db, 'SELECT COUNT(*) AS n FROM subscription_node_stats').n);
}

test('S-01 相同摘要只更新时间，不新增点、不产生变化', async (t) => {
  const ctx = createContext(t);
  const value = summary(8);
  await push(ctx, { value });
  const first = countRows(ctx.db);
  ctx.now += 60_000;
  await push(ctx, { value });
  assert.equal(countRows(ctx.db), first);
  assert.equal(
    requireRow(ctx.db, 'SELECT repeat_count FROM subscription_node_stats').repeat_count,
    1,
  );
  const view = formatView(ctx, aggregate(1));
  assert.equal(requireChange(view).kind, 'same');
  assert.equal(requireLatest(view).statsAt, new Date(ctx.now).toISOString());
});

test('S-02 变化追加并计算总数/协议/地区非零分项差', async (t) => {
  const ctx = createContext(t);
  await push(ctx, { value: summary(8) });
  ctx.now += 1000;
  await push(ctx, {
    value: summary(6, { protocols: { ss: 4, vmess: 2 }, regions: { 香港: 4, 日本: 2 } }),
  });
  ctx.now += 1000;
  await push(ctx, {
    value: summary(9, { protocols: { ss: 5, vmess: 4 }, regions: { 香港: 5, 日本: 4 } }),
  });
  assert.equal(countRows(ctx.db), 3);
  const view = formatView(ctx, aggregate(1));
  assert.equal(requireChange(view).kind, 'changed');
  assert.equal(requireChange(view).totalDelta, 3);
  assert.deepEqual(requireChange(view).protocolDelta, { ss: 1, vmess: 2 });
  assert.deepEqual(requireChange(view).regionDelta, { 香港: 1, 日本: 2 });
  const change = ctx.service.qualityView(aggregate(1), { detail: false }) as QualityView;
  assert.equal(requireLatest(change).nodeCount, 9);
  assert.equal(change.formats, undefined);
});

test('S-03 每聚合×格式最多 30 点，格式/聚合独立', async (t) => {
  const ctx = createContext(t);
  for (let index = 0; index < 31; index += 1) {
    ctx.now += 1000;
    await push(ctx, { value: summary(index + 1) });
  }
  assert.equal(countRows(ctx.db), 30);
  const oldest = requireRow(
    ctx.db,
    'SELECT node_count FROM subscription_node_stats ORDER BY stats_at ASC, id ASC LIMIT 1',
  );
  assert.equal(oldest.node_count, 2);
  await push(ctx, { format: 'singbox', value: summary(5) });
  await push(ctx, { aggregateValue: aggregate(2), value: summary(3) });
  assert.equal(countRows(ctx.db), 32);
  assert.equal(requireLatest(formatView(ctx, aggregate(1), 'singbox')).nodeCount, 5);
  assert.equal(requireLatest(formatView(ctx, aggregate(2))).nodeCount, 3);
});

test('S-04/S-06 成员变化开始新序列，旧点保留且首点不比较/不通知', async (t) => {
  const ctx = createContext(t);
  const value = aggregate(1, {
    config: { nodeDrop: { enabled: true, minCount: 1, minPercent: 1, cooldownHours: 6 } },
  });
  ctx.enabled.set('m2', true);
  await push(ctx, { aggregateValue: value, value: summary(10) });
  ctx.enabled.set('m2', false);
  const viewBefore = formatView(ctx, value);
  assert.equal(viewBefore.seriesChanged, true);
  assert.equal(viewBefore.dropped, false);
  const sequence = memberSequence(value, (name) => ctx.enabled.get(name) !== false);
  assert.notEqual(sequence, requireLatest(viewBefore).memberSequence);
  ctx.now += 1000;
  await push(ctx, { aggregateValue: value, value: summary(3) });
  assert.equal(countRows(ctx.db), 2);
  const view = formatView(ctx, value);
  assert.equal(requireChange(view).kind, 'first');
  assert.equal(view.dropped, false);
  assert.equal(ctx.calls.length, 0);
});

test('S-05 改名/到期/密钥/选项/通知配置不重置序列，成员变化才重置', () => {
  const isEnabled = () => true;
  const base = aggregate(1);
  const sequence = memberSequence(base, isEnabled);
  for (const patch of [
    { name: '改名' },
    { expiresAt: '2030-01-01T00:00:00.000Z' },
    { accessToken: 'sk-new' },
    { options: { mixedPort: 7891 } },
    {
      config: {
        ...base.config,
        nodeDrop: { enabled: true, minCount: 1, minPercent: 1, cooldownHours: 1 },
      },
    },
  ]) {
    assert.equal(memberSequence({ ...base, ...patch }, isEnabled), sequence);
  }
  const added = aggregate(1, { subscriptions: ['m1', 'm2', 'm3'] });
  assert.notEqual(memberSequence(added, isEnabled), sequence);
  const collection = { ...base, collection: 'other' };
  assert.notEqual(memberSequence(collection, isEnabled), sequence);
});

test('S-07b 删除被引用订阅：序列换代、旧统计保留、新序列首点不比较不通知', async (t) => {
  const ctx = createContext(t);
  const value = aggregate(1, {
    config: { nodeDrop: { enabled: true, minCount: 5, minPercent: 20, cooldownHours: 6 } },
  });
  await push(ctx, { aggregateValue: value, value: summary(100) });
  const before = ctx.db
    .prepare('SELECT member_sequence, node_count FROM subscription_node_stats ORDER BY id ASC')
    .all();
  assert.equal(before.length, 1);
  ctx.service.invalidateMembers([value.id]);
  const viewBefore = formatView(ctx, value);
  assert.equal(viewBefore.seriesChanged, true, '删除订阅后旧统计应标记成员已变更');
  assert.equal(requireLatest(viewBefore).nodeCount, 100, '旧统计保留');
  assert.equal(viewBefore.dropped, false);
  assert.equal(ctx.calls.length, 0);
  ctx.now += 1000;
  await push(ctx, { aggregateValue: value, value: summary(40) });
  assert.equal(countRows(ctx.db), 2);
  const view = formatView(ctx, value);
  assert.equal(requireChange(view).kind, 'first', '新序列首点不比较');
  assert.equal(view.seriesChanged, false);
  assert.equal(view.dropped, false);
  assert.equal(ctx.calls.length, 0, '删除前后的内容差异不触发骤降通知');
  const rows = ctx.db
    .prepare('SELECT member_sequence, node_count FROM subscription_node_stats ORDER BY id ASC')
    .all();
  assert.notEqual(rows[0].member_sequence, rows[1].member_sequence);
  assert.equal(rows[0].node_count, 100);
  assert.equal(rows[1].node_count, 40);
});

test('S-07 删除聚合级联删除统计，另一聚合不受影响', async (t) => {
  const ctx = createContext(t);
  await push(ctx, { value: summary(4) });
  await push(ctx, { aggregateValue: aggregate(2), value: summary(6) });
  assert.equal(countRows(ctx.db), 2);
  ctx.db.prepare('DELETE FROM aggregates WHERE id = 1').run();
  assert.equal(countRows(ctx.db), 1);
  assert.equal(requireLatest(formatView(ctx, aggregate(2))).nodeCount, 6);
});

test('S-08 清除内容快照不清统计', async (t) => {
  const ctx = createContext(t);
  await push(ctx, { value: summary(4) });
  ctx.db.prepare('DELETE FROM subscription_content_cache').run();
  assert.equal(countRows(ctx.db), 1);
  assert.equal(requireLatest(formatView(ctx, aggregate(1))).nodeCount, 4);
});

test('S-09 隐藏聚合/其他 kind/不支持格式不统计', async (t) => {
  const ctx = createContext(t);
  assert.equal(
    ctx.service.schedule({
      aggregate: { ...aggregate(1), hidden: true },
      formatId: 'mihomo',
      body: 'x',
    }),
    false,
  );
  assert.equal(
    ctx.service.schedule({
      aggregate: { ...aggregate(1), kind: 'rules' },
      formatId: 'mihomo',
      body: 'x',
    }),
    false,
  );
  assert.equal(
    ctx.service.schedule({ aggregate: aggregate(1), formatId: 'stash', body: 'x' }),
    false,
  );
  await ctx.service.flush();
  assert.equal(countRows(ctx.db), 0);
});

test('S-10 新表列白名单与行值扫描：无节点字段/身份哈希/成员名', async (t) => {
  const ctx = createContext(t);
  await push(ctx, {
    value: summary(2, { protocols: { ss: 2 }, regions: { 香港: 2 }, duplicate: 1 }),
  });
  const columns = ctx.db
    .prepare('PRAGMA table_info(subscription_node_stats)')
    .all()
    .map((row) => row.name);
  assert.deepEqual(columns, [
    'id',
    'aggregate_id',
    'format',
    'member_sequence',
    'stats_at',
    'node_count',
    'dedupe_count',
    'duplicate_count',
    'protocol_counts',
    'region_counts',
    'partial',
    'unchanged',
    'repeat_count',
  ]);
  const stateColumns = ctx.db
    .prepare('PRAGMA table_info(subscription_node_stats_state)')
    .all()
    .map((row) => row.name);
  assert.deepEqual(stateColumns, [
    'aggregate_id',
    'format',
    'last_attempt_at',
    'last_failure',
    'last_notified_at',
    'member_epoch',
  ]);
  const text = JSON.stringify(ctx.db.prepare('SELECT * FROM subscription_node_stats').all());
  for (const sentinel of [
    'nqs-node-uuid',
    'nqs-pass',
    '192.0.2.1',
    '香港 01',
    'm1',
    'm2',
    'server',
    'uuid',
  ]) {
    assert.ok(!text.includes(sentinel), `统计行出现 ${sentinel}`);
  }
});

test('S-11/H-13 写库失败只落 internal_error，下次成功清除', async (t) => {
  let failStatsInsert = true;
  const ctx = createContext(t);
  const proxy = {
    prepare(sql: string) {
      if (failStatsInsert && /INSERT INTO subscription_node_stats\s*\(/.test(sql)) {
        throw new Error('nqs disk failure');
      }
      return ctx.db.prepare(sql);
    },
  };
  const service = createNodeStatsService({
    db: proxy as Database,
    clock: ctx.clock,
    isSubscriptionEnabled: () => true,
    parse: async () => summary(4),
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => service.dispose());
  service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' });
  await service.flush();
  assert.equal(countRows(ctx.db), 0);
  const failure = requireFormats(
    service.qualityView(aggregate(1), { detail: true }) as QualityView,
  )[0].failure;
  assert.ok(failure, '缺少失败视图');
  assert.equal(failure.category, 'internal_error');
  failStatsInsert = false;
  service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' });
  await service.flush();
  assert.equal(countRows(ctx.db), 1);
  assert.equal(
    requireFormats(service.qualityView(aggregate(1), { detail: true }) as QualityView)[0].failure,
    null,
  );
});

test('S-12 百次重复不增长，交替摘要保持在 30 点内', async (t) => {
  const ctx = createContext(t);
  for (let index = 0; index < 100; index += 1) await push(ctx, { value: summary(5) });
  assert.equal(countRows(ctx.db), 1);
  for (let index = 0; index < 100; index += 1) {
    ctx.now += 1000;
    await push(ctx, { value: summary(5 + (index % 2)) });
  }
  assert.ok(countRows(ctx.db) <= 30);
});

test('H-12 解析超时标记 timeout，不写历史点', async (t) => {
  const ctx = createContext(t);
  await push(ctx, { value: new NodeStatsParseError('timeout', 'timeout') });
  const view = formatView(ctx, aggregate(1));
  assert.equal(view.latest, null);
  assert.equal(requireFailure(view).category, 'timeout');
});

test('H-16 同组合 30 秒内最多解析一次，不同格式独立', async (t) => {
  const ctx = createContext(t, { minIntervalMs: 30_000 });
  assert.equal(
    ctx.service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }),
    true,
  );
  await ctx.service.flush();
  assert.equal(
    ctx.service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }),
    false,
  );
  assert.equal(
    ctx.service.schedule({ aggregate: aggregate(1), formatId: 'singbox', body: 'x' }),
    true,
  );
  await ctx.service.flush();
  ctx.now += 30_001;
  assert.equal(
    ctx.service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }),
    true,
  );
  await ctx.service.flush();
});

test('H-16b 限频表超上限按 TTL/淘汰处理，不整体清空绕过 30 秒限频', async (t) => {
  const ctx = createContext(t, { minIntervalMs: 30_000, keyLimit: 3 });
  const pushKey = (id: number, format: string = 'mihomo') =>
    push(ctx, { aggregateValue: aggregate(id), format, value: summary(1) });
  assert.equal(await pushKey(1, 'mihomo'), true);
  assert.equal(await pushKey(1, 'singbox'), true);
  assert.equal(await pushKey(2, 'mihomo'), true);
  assert.equal(await pushKey(2, 'singbox'), true);
  // 第 5 个组合触发淘汰；旧实现会整体 clear() 使第 2 个组合可重解析。
  assert.equal(await pushKey(3, 'mihomo'), true);
  assert.equal(await pushKey(2, 'mihomo'), false, '仍应命中 30 秒限频');
  ctx.now += 30_001;
  assert.equal(await pushKey(2, 'mihomo'), true);
});

test('H-22 任务派生 promise 异常不外泄 unhandledRejection', async (t) => {
  const ctx = createContext(t);
  let calls = 0;
  const service = createNodeStatsService({
    db: ctx.db,
    clock: () => {
      calls += 1;
      if (calls > 1) throw new Error('nqs clock failure');
      return 0;
    },
    isSubscriptionEnabled: () => true,
    parse: async () => summary(4),
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => service.dispose());
  assert.equal(service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }), true);
  await service.flush();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(countRows(ctx.db), 0);
});

test('H-18 解析未完成时调度立即返回，完成后才出现统计', async (t) => {
  const ctx = createContext(t);
  let release: ((value: NodeSummary) => void) | null = null;
  const service = createNodeStatsService({
    db: ctx.db,
    clock: ctx.clock,
    isSubscriptionEnabled: () => true,
    parse: () => new Promise((resolve) => (release = resolve)),
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => service.dispose());
  const started = Date.now();
  assert.equal(service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }), true);
  assert.ok(Date.now() - started < 100);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(countRows(ctx.db), 0);
  requireRelease(release)(summary(7));
  await service.flush();
  assert.equal(countRows(ctx.db), 1);
});

test('H-19 dispose 丢弃未完成统计，不阻塞关闭', async (t) => {
  const ctx = createContext(t);
  let release: ((value: NodeSummary) => void) | null = null;
  const service = createNodeStatsService({
    db: ctx.db,
    clock: ctx.clock,
    isSubscriptionEnabled: () => true,
    parse: () => new Promise((resolve) => (release = resolve)),
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' });
  await new Promise((resolve) => setImmediate(resolve));
  service.dispose();
  requireRelease(release)(summary(9));
  await service.flush();
  assert.equal(countRows(ctx.db), 0);
  assert.equal(service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }), false);
});

test('H-12b 真实解析器超时：clock 越过 deadline 标记 timeout', async (t) => {
  const ctx = createContext(t);
  let ticks = 0;
  const service = createNodeStatsService({
    db: ctx.db,
    clock: () => 1000 + ticks++,
    isSubscriptionEnabled: () => true,
    parseTimeoutMs: -1,
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => service.dispose());
  service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'proxies: []\n' });
  await service.flush();
  const view = requireFormats(
    service.qualityView(aggregate(1), { detail: true }) as QualityView,
  )[0];
  assert.equal(view.latest, null);
  assert.equal(requireFailure(view).category, 'timeout');
});

test('H-14 单飞：同组合解析进行中再次触发直接跳过', async (t) => {
  const ctx = createContext(t);
  let release: ((value: NodeSummary) => void) | null = null;
  let calls = 0;
  const service = createNodeStatsService({
    db: ctx.db,
    clock: ctx.clock,
    isSubscriptionEnabled: () => true,
    parse: () => {
      calls += 1;
      return new Promise((resolve) => (release = resolve));
    },
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => service.dispose());
  assert.equal(service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }), true);
  assert.equal(service.schedule({ aggregate: aggregate(1), formatId: 'mihomo', body: 'x' }), false);
  assert.equal(calls, 1);
  requireRelease(release)(summary(2));
  await service.flush();
  assert.equal(countRows(ctx.db), 1);
});
