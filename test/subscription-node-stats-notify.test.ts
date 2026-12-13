/*
 * 节点骤降通知（4.9.0，N-01～N-16）：事件枚举、阈值 AND、冷却、抑制与脱敏。
 * 只使用记录型 dispatcher，不真实外发；临时 DATA_DIR。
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
import type { NodeSummary } from '../src/modules/b3b/aggregates/node-stats/summarize.js';
import { normalizeNodeDropConfig, DEFAULT_NODE_DROP } from '../src/shared/aggregate-node-drop.js';

type DispatchPayload = { eventType: string; eventKey: string; title: string; message: string };
type NodeDropConfig = {
  enabled: boolean;
  minCount: number;
  minPercent: number;
  cooldownHours: number;
};
type AggregateValue = {
  id: number;
  kind: string;
  hidden: boolean;
  collection: string;
  config: { subscriptions: string[]; nodeDrop: NodeDropConfig };
  name?: string;
  slug?: string;
};
type ContextState = {
  now: number;
  next: { error?: Error; summary?: NodeSummary } | null;
  calls: DispatchPayload[];
};
type PushOptions = { format?: string; aggregateValue?: AggregateValue; partial?: boolean };
type CreateContextOptions = { queued?: number; throwOnDispatch?: boolean };
type Context = ReturnType<typeof createContext>;

const ENABLED = {
  enabled: true,
  minCount: 5,
  minPercent: 20,
  cooldownHours: 6,
};

function summary(nodeCount: number): NodeSummary {
  return {
    nodeCount,
    dedupeCount: nodeCount,
    duplicateCount: 0,
    protocolCounts: nodeCount ? { ss: nodeCount } : {},
    regionCounts: nodeCount ? { 香港: nodeCount } : {},
  };
}

function aggregate(
  id = 1,
  config: NodeDropConfig = ENABLED,
  extra: Record<string, unknown> = {},
): AggregateValue {
  return {
    id,
    kind: 'substore',
    hidden: false,
    collection: '',
    config: { subscriptions: ['m1'], nodeDrop: config, ...extra },
  };
}

function createContext(
  t: TestContext,
  { queued = 1, throwOnDispatch = false }: CreateContextOptions = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-node-drop-'));
  const { db } = initDb({ dataDir: dir });
  const state: ContextState = {
    now: Date.parse('2026-12-08T00:00:00.000Z'),
    next: null,
    calls: [],
  };
  db.prepare(
    "INSERT INTO aggregates (id, slug, name, kind, collection, created_at, updated_at) VALUES (1, 'nqs-1', '节点聚合', 'substore', '', datetime('now'), datetime('now'))",
  ).run();
  const service = createNodeStatsService({
    db,
    clock: () => state.now,
    isSubscriptionEnabled: () => true,
    dispatch: (payload) => {
      // 批次 10j：服务端 dispatch 声明为 Record<string, unknown>；按通知载荷契约收窄。
      if (
        typeof payload.eventType !== 'string' ||
        typeof payload.eventKey !== 'string' ||
        typeof payload.title !== 'string' ||
        typeof payload.message !== 'string'
      ) {
        throw new Error('通知载荷字段缺失');
      }
      state.calls.push({
        eventType: payload.eventType,
        eventKey: payload.eventKey,
        title: payload.title,
        message: payload.message,
      });
      if (throwOnDispatch) throw new Error('nqs channel down');
      return { matched: queued, queued };
    },
    parse: async () => {
      const next = state.next;
      assert.ok(next, '缺少注入摘要');
      if (next.error) throw next.error;
      assert.ok(next.summary, '缺少注入摘要');
      return next.summary;
    },
    minIntervalMs: 0,
    schedule: (start) => start(),
    logger: { warn() {}, info() {} },
  });
  t.after(() => {
    service.dispose();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, service, state };
}

async function push(
  ctx: Context,
  value: NodeSummary | Error,
  { format = 'mihomo', aggregateValue = aggregate(), partial = false }: PushOptions = {},
) {
  ctx.state.next = value instanceof Error ? { error: value } : { summary: value };
  ctx.service.schedule({ aggregate: aggregateValue, formatId: format, body: 'x', partial });
  await ctx.service.flush();
}

function rows(db: Database) {
  return db
    .prepare('SELECT node_count, stats_at FROM subscription_node_stats ORDER BY id ASC')
    .all();
}

// 批次 10j：单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Database, sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

for (const [previous, current, expected, label] of [
  [100, 96, 0, '-4/4%'],
  [100, 95, 0, '-5/5%'],
  [100, 79, 1, '-21/21%'],
  [100, 80, 1, '-20/20%'],
  [6, 1, 1, '-5/83%'],
  [7, 3, 0, '-4/57%'],
  [1000, 801, 0, '19.9%'],
  [1000, 800, 1, '20%'],
] as Array<[number, number, number, string]>) {
  test(`N-04 阈值矩阵：${label} ${expected ? '通知' : '不通知'}`, async (t) => {
    const ctx = createContext(t);
    await push(ctx, summary(previous));
    await push(ctx, summary(current));
    assert.equal(ctx.state.calls.length, expected);
  });
}

test('N-01 事件枚举 20 项、新事件在末尾、默认 10 项不变', async () => {
  const { NOTIFICATION_EVENTS, DEFAULT_CHANNEL_EVENTS, EVENT_LABELS } =
    await import('../src/modules/b3b/notifications/channels.js');
  assert.equal(NOTIFICATION_EVENTS.length, 20);
  assert.equal(NOTIFICATION_EVENTS[18], 'subscription_nodes_dropped');
  assert.equal(EVENT_LABELS.subscription_nodes_dropped, '订阅节点骤降');
  assert.deepEqual([...DEFAULT_CHANNEL_EVENTS], NOTIFICATION_EVENTS.slice(0, 10));
  assert.ok(!DEFAULT_CHANNEL_EVENTS.includes('subscription_nodes_dropped'));
});

test('N-02 默认关闭：构造骤降只记录、不外发', async (t) => {
  const ctx = createContext(t);
  const disabled = aggregate(1, { ...DEFAULT_NODE_DROP });
  await push(ctx, summary(100), { aggregateValue: disabled });
  await push(ctx, summary(40), { aggregateValue: disabled });
  assert.equal(ctx.state.calls.length, 0);
  assert.equal(rows(ctx.db).length, 2);
});

test('N-03 开启但无渠道订阅：queued=0 不外发、不占冷却', async (t) => {
  const ctx = createContext(t, { queued: 0 });
  await push(ctx, summary(100));
  await push(ctx, summary(40));
  assert.equal(ctx.state.calls.length, 1);
  await push(ctx, summary(10));
  assert.equal(ctx.state.calls.length, 2);
  const notified = requireRow(
    ctx.db,
    'SELECT last_notified_at FROM subscription_node_stats_state WHERE aggregate_id = 1',
  );
  assert.equal(notified.last_notified_at, null);
});

test('N-05 上一点为 0 或 0→5 不按比例触发', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(0));
  await push(ctx, summary(5));
  assert.equal(ctx.state.calls.length, 0);
});

test('N-06 冷却 6 小时同聚合最多一条，跨格式共享，跨聚合独立', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  await push(ctx, summary(50));
  assert.equal(ctx.state.calls.length, 1);
  ctx.state.now += 10 * 60 * 1000;
  await push(ctx, summary(10));
  assert.equal(ctx.state.calls.length, 1);
  await push(ctx, summary(1), { format: 'singbox' });
  await push(ctx, summary(0), { format: 'singbox' });
  assert.equal(ctx.state.calls.length, 1);
  ctx.state.now += 6 * 60 * 60 * 1000 + 1;
  await push(ctx, summary(0));
  assert.equal(ctx.state.calls.length, 2);
});

test('N-07 两次统计间隔超过 30 天视为新基线，不通知', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  ctx.state.now += 31 * 24 * 60 * 60 * 1000;
  await push(ctx, summary(40));
  assert.equal(ctx.state.calls.length, 0);
  ctx.state.now += 60 * 60 * 1000;
  await push(ctx, summary(10));
  assert.equal(ctx.state.calls.length, 1);
});

test('N-08 首次统计与成员变更后新序列首点不通知', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  assert.equal(ctx.state.calls.length, 0);
  const changed = aggregate(1, ENABLED, {});
  changed.config.subscriptions = ['m1', 'm2'];
  await ctx.service.flush();
  await push(ctx, summary(5), { aggregateValue: changed });
  assert.equal(ctx.state.calls.length, 0);
  assert.equal(rows(ctx.db).length, 2);
});

test('N-09 部分结果不触发骤降，仍记录点', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  await push(ctx, summary(20), { partial: true });
  assert.equal(ctx.state.calls.length, 0);
  const row = requireRow(
    ctx.db,
    'SELECT partial FROM subscription_node_stats ORDER BY id DESC LIMIT 1',
  );
  assert.equal(row.partial, 1);
});

test('N-11 解析失败/超大/超时不通知，保留上次统计', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  for (const error of [
    new NodeStatsParseError('bad', 'parse_failed'),
    new NodeStatsParseError('big', 'too_large'),
    new NodeStatsParseError('slow', 'timeout'),
  ]) {
    await push(ctx, error);
  }
  assert.equal(ctx.state.calls.length, 0);
  assert.equal(rows(ctx.db).length, 1);
});

test('N-12 上一点 100 → 当前 0 触发一次，正文 100→0/−100%', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  await push(ctx, summary(0));
  assert.equal(ctx.state.calls.length, 1);
  const payload = ctx.state.calls[0];
  assert.ok(payload.message.includes('100 → 0'));
  assert.ok(payload.message.includes('100 个（100%）'));
});

test('N-13 正文脱敏：只含聚合名/格式/计数/比例/时间', async (t) => {
  const ctx = createContext(t);
  const value = aggregate(1, ENABLED, {});
  value.name = 'NQS 聚合';
  value.slug = 'nqs-secret-slug';
  await push(ctx, summary(100), { aggregateValue: value });
  await push(ctx, summary(79), { aggregateValue: value });
  const payload = ctx.state.calls[0];
  assert.equal(payload.eventType, 'subscription_nodes_dropped');
  assert.equal(payload.eventKey, '1');
  assert.ok(payload.title.includes('NQS 聚合'));
  assert.ok(payload.message.includes('mihomo'));
  assert.ok(payload.message.includes('100 → 79'));
  assert.ok(payload.message.includes('21 个（21%）'));
  const text = JSON.stringify(payload);
  for (const sentinel of [
    '192.0.2.1',
    'nqs-node-uuid',
    'nqs-pass',
    '/nqs-path',
    'nqs-secret-slug',
    'token',
    'https://',
    '香港 01',
  ]) {
    assert.ok(!text.includes(sentinel), `通知出现 ${sentinel}`);
  }
});

test('N-14 dispatcher 抛错不影响统计，仍写统计点', async (t) => {
  const ctx = createContext(t, { throwOnDispatch: true });
  await push(ctx, summary(100));
  await push(ctx, summary(20));
  assert.equal(ctx.state.calls.length, 1);
  assert.equal(rows(ctx.db).length, 2);
  const notified = requireRow(
    ctx.db,
    'SELECT last_notified_at FROM subscription_node_stats_state WHERE aggregate_id = 1',
  );
  assert.equal(notified.last_notified_at, null);
});

test('N-15 恢复/增加不发恢复通知；冷却后可再次告警', async (t) => {
  const ctx = createContext(t);
  await push(ctx, summary(100));
  await push(ctx, summary(50));
  await push(ctx, summary(120));
  assert.equal(ctx.state.calls.length, 1);
  ctx.state.now += 6 * 60 * 60 * 1000 + 1;
  await push(ctx, summary(60));
  assert.equal(ctx.state.calls.length, 2);
  assert.ok(ctx.state.calls.every((payload) => payload.eventType === 'subscription_nodes_dropped'));
});

test('N-16 配置归一：默认 5/20/6、开启校验、关闭非法值回落', () => {
  assert.deepEqual(DEFAULT_NODE_DROP, {
    enabled: false,
    minCount: 5,
    minPercent: 20,
    cooldownHours: 6,
  });
  const disabled = normalizeNodeDropConfig(
    { enabled: false, minCount: 0, minPercent: 101, cooldownHours: 1.5 },
    { strict: false },
  );
  assert.deepEqual(disabled.value, {
    enabled: false,
    minCount: 5,
    minPercent: 20,
    cooldownHours: 6,
  });
  assert.equal(disabled.errors.length, 0);
  const valid = normalizeNodeDropConfig(
    { enabled: true, minCount: 10000, minPercent: 100, cooldownHours: 168 },
    {},
  );
  assert.equal(valid.errors.length, 0);
  assert.deepEqual(valid.value, {
    enabled: true,
    minCount: 10000,
    minPercent: 100,
    cooldownHours: 168,
  });
  for (const [raw, field] of [
    [{ enabled: true, minCount: 0 }, 'config.nodeDrop.minCount'],
    [{ enabled: true, minCount: 10001 }, 'config.nodeDrop.minCount'],
    [{ enabled: true, minCount: 1.5 }, 'config.nodeDrop.minCount'],
    [{ enabled: true, minPercent: 101 }, 'config.nodeDrop.minPercent'],
    [{ enabled: true, cooldownHours: 0 }, 'config.nodeDrop.cooldownHours'],
    [{ enabled: true, cooldownHours: 169 }, 'config.nodeDrop.cooldownHours'],
  ]) {
    const result = normalizeNodeDropConfig(raw, { strict: true });
    assert.ok(
      result.errors.some((error) => error.field === field),
      JSON.stringify(raw),
    );
  }
});
