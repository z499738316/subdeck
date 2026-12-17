/*
 * 订阅节点统计有界队列（R26）：并发 2 + FIFO 容量 16、同键去重、30 秒限频、
 * queue_full 结构化 warn、flush 等待、dispose 丢弃与任务拒绝不卡队列。
 * 临时 DATA_DIR、受控解析 promise、注入时钟与日志捕获；不写仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database, SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import {
  createNodeStatsService,
  NODE_STATS_MAX_CONCURRENCY,
  NODE_STATS_QUEUE_LIMIT,
} from '../src/modules/b3b/aggregates/node-stats/service.js';
import type { NodeSummary } from '../src/modules/b3b/aggregates/node-stats/summarize.js';

type ServiceOptions = NonNullable<Parameters<typeof createNodeStatsService>[0]>;

type Aggregate = {
  id: number;
  kind: string;
  hidden: boolean;
  collection: string;
  name: string;
  slug: string;
  config: {
    subscriptions: string[];
    nodeDrop: { enabled: boolean; minCount: number; minPercent: number; cooldownHours: number };
  };
};

type WarnEntry = { message: string; meta?: Record<string, unknown> };
type PendingParse = { resolve: (value: NodeSummary) => void; reject: (error: Error) => void };

type HarnessState = {
  now: number;
  warns: WarnEntry[];
  started: string[];
  pending: Map<string, PendingParse>;
  active: number;
  maxActive: number;
  throwOnClock: boolean;
  db: Database;
};

type Harness = {
  state: HarnessState;
  service: ReturnType<typeof createNodeStatsService>;
  db: Database;
  resolve(body: string, value?: NodeSummary): void;
  reject(body: string, error: Error): void;
  armClockThrow(): void;
};

type HarnessOptions = {
  minIntervalMs?: number;
  queueLimit?: number;
  maxConcurrency?: number;
};

function summary(nodeCount = 1): NodeSummary {
  return {
    nodeCount,
    dedupeCount: nodeCount,
    duplicateCount: 0,
    protocolCounts: { ss: nodeCount },
    regionCounts: { 香港: nodeCount },
  };
}

function aggregate(id: number, extra: Partial<Aggregate> = {}): Aggregate {
  return {
    id,
    kind: 'substore',
    hidden: false,
    collection: '',
    name: `r26-聚合-${id}`,
    slug: `r26-agg-${id}`,
    config: {
      subscriptions: ['m1'],
      nodeDrop: { enabled: false, minCount: 5, minPercent: 20, cooldownHours: 6 },
    },
    ...extra,
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function requireRow(db: Database, sql: string, params: SQLInputValue[] = []) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row as { n?: unknown };
}

function statsRows(db: Database, aggregateId?: number): number {
  if (aggregateId === undefined) {
    return Number(requireRow(db, 'SELECT COUNT(*) AS n FROM subscription_node_stats').n);
  }
  return Number(
    requireRow(db, 'SELECT COUNT(*) AS n FROM subscription_node_stats WHERE aggregate_id = ?', [
      aggregateId,
    ]).n,
  );
}

function stateRows(db: Database): number {
  return Number(requireRow(db, 'SELECT COUNT(*) AS n FROM subscription_node_stats_state').n);
}

function seedAggregates(db: Database): void {
  for (let id = 1; id <= 20; id += 1) {
    db.prepare(
      "INSERT INTO aggregates (id, slug, name, kind, collection, created_at, updated_at) VALUES (?, ?, ?, 'substore', '', datetime('now'), datetime('now'))",
    ).run(id, `r26-agg-${id}`, `r26 ${id}`);
  }
}

function createState(db: Database): HarnessState {
  return {
    now: Date.parse('2026-12-16T00:00:00.000Z'),
    warns: [],
    started: [],
    pending: new Map(),
    active: 0,
    maxActive: 0,
    throwOnClock: false,
    db,
  };
}

function createServiceOptions(
  db: Database,
  state: HarnessState,
  options: HarnessOptions,
): ServiceOptions {
  const clock = () => {
    if (state.throwOnClock) {
      state.throwOnClock = false;
      throw new Error('r26 clock failure');
    }
    return state.now;
  };
  const serviceOptions: ServiceOptions = {
    db,
    clock,
    isSubscriptionEnabled: () => true,
    parse: (text) => {
      const body = String(text ?? '');
      state.started.push(body);
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      return new Promise<NodeSummary>((resolve, reject) => {
        state.pending.set(body, { resolve, reject });
      }).finally(() => {
        state.active -= 1;
      });
    },
    schedule: (start) => start(),
    logger: {
      warn: (message, meta) => state.warns.push({ message, meta }),
      info() {},
    },
  };
  if (options.minIntervalMs !== undefined) serviceOptions.minIntervalMs = options.minIntervalMs;
  if (options.queueLimit !== undefined) serviceOptions.queueLimit = options.queueLimit;
  if (options.maxConcurrency !== undefined) serviceOptions.maxConcurrency = options.maxConcurrency;
  return serviceOptions;
}

function createHarness(t: TestContext, options: HarnessOptions = {}): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-node-stats-queue-'));
  const { db } = initDb({ dataDir: dir });
  seedAggregates(db);
  const state = createState(db);
  const service = createNodeStatsService(createServiceOptions(db, state, options));
  t.after(() => {
    service.dispose();
    try {
      db.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    state,
    service,
    db,
    resolve(body, value = summary()) {
      const entry = state.pending.get(body);
      assert.ok(entry, `解析未开始：${body}`);
      state.pending.delete(body);
      entry.resolve(value);
    },
    reject(body, error) {
      const entry = state.pending.get(body);
      assert.ok(entry, `解析未开始：${body}`);
      state.pending.delete(body);
      entry.reject(error);
    },
    armClockThrow() {
      state.throwOnClock = true;
    },
  };
}

function scheduleTask(h: Harness, id: number, body: string, formatId = 'mihomo'): boolean {
  return h.service.schedule({ aggregate: aggregate(id), formatId, body });
}

async function releaseInOrder(h: Harness, total: number) {
  for (let index = 0; index < total; index += 1) {
    h.resolve(h.state.started[index]);
    await tick();
  }
}

test('R26-01 默认并发 2 + 有界 FIFO 队列 16：第 19 个跳过并记结构化 warn', async (t) => {
  const h = createHarness(t);
  assert.equal(NODE_STATS_MAX_CONCURRENCY, 2);
  assert.equal(NODE_STATS_QUEUE_LIMIT, 16);
  const bodies: string[] = [];
  for (let id = 1; id <= 19; id += 1) {
    const body = `r26-task-${id}`;
    bodies.push(body);
    const aggregateValue = aggregate(id, { name: 'R26-敏感名称-TOKEN-URL' });
    const ok = h.service.schedule({ aggregate: aggregateValue, formatId: 'mihomo', body });
    assert.equal(ok, id <= 18, body);
  }
  assert.deepEqual(h.state.started, ['r26-task-1', 'r26-task-2']);
  assert.equal(h.state.maxActive, 2);
  assert.equal(h.state.warns.length, 1);
  const warn = h.state.warns[0];
  assert.equal(warn.message, '节点统计队列已满，跳过本次统计');
  assert.deepEqual(warn.meta, {
    aggregateId: 19,
    formatId: 'mihomo',
    reason: 'queue_full',
    queueLimit: 16,
    limit: 16,
  });
  assert.ok(!JSON.stringify(warn).includes('敏感名称'));
  let flushed = false;
  const flushDone = h.service.flush().then(() => {
    flushed = true;
  });
  await tick();
  assert.equal(flushed, false, 'flush 必须等待排队任务');
  await releaseInOrder(h, 18);
  await flushDone;
  assert.equal(flushed, true);
  assert.deepEqual(h.state.started, bodies.slice(0, 18));
  assert.equal(h.state.maxActive, 2);
  assert.equal(statsRows(h.db), 18);
  assert.equal(statsRows(h.db, 19), 0);
  assert.ok(!h.state.started.includes('r26-task-19'));
  assert.equal(scheduleTask(h, 20, 'r26-task-20'), true, '队列空出后可再接受');
  h.resolve('r26-task-20');
  await h.service.flush();
  assert.equal(statsRows(h.db), 19);
  assert.equal(h.state.warns.length, 1);
});

test('R26-02 运行中/排队中同键去重返回 false，不占队列也不记 queue_full', async (t) => {
  const h = createHarness(t, { queueLimit: 1, minIntervalMs: 0 });
  assert.equal(scheduleTask(h, 1, 'r26-a'), true);
  assert.equal(scheduleTask(h, 2, 'r26-b'), true);
  assert.equal(scheduleTask(h, 3, 'r26-c'), true);
  assert.equal(scheduleTask(h, 1, 'r26-a-dup'), false, '运行中同键');
  assert.equal(scheduleTask(h, 3, 'r26-c-dup'), false, '排队中同键');
  assert.equal(h.state.warns.length, 0, '去重不记 queue_full');
  assert.equal(scheduleTask(h, 4, 'r26-d'), false, '队列已满');
  assert.equal(h.state.warns.length, 1);
  assert.equal(h.state.warns[0].meta?.aggregateId, 4);
  assert.equal(h.state.warns[0].meta?.reason, 'queue_full');
  assert.equal(h.state.warns[0].meta?.queueLimit, 1);
  assert.deepEqual(h.state.started, ['r26-a', 'r26-b']);
  h.resolve('r26-a');
  await tick();
  assert.deepEqual(h.state.started, ['r26-a', 'r26-b', 'r26-c']);
  h.resolve('r26-b');
  h.resolve('r26-c');
  await h.service.flush();
  assert.equal(h.state.started.length, 3);
  assert.equal(statsRows(h.db), 3);
  assert.equal(statsRows(h.db, 4), 0);
});

test('R26-03 30 秒限频保持：排队任务按入队时间计，执行更晚不延后限频', async (t) => {
  const h = createHarness(t, { minIntervalMs: 30_000 });
  const base = h.state.now;
  assert.equal(scheduleTask(h, 1, 'r26-r1'), true);
  assert.equal(scheduleTask(h, 2, 'r26-r2'), true);
  assert.equal(scheduleTask(h, 3, 'r26-r3'), true);
  h.state.now = base + 10_000;
  h.resolve('r26-r1');
  await tick();
  assert.deepEqual(h.state.started, ['r26-r1', 'r26-r2', 'r26-r3']);
  h.resolve('r26-r2');
  h.resolve('r26-r3');
  await h.service.flush();
  h.state.now = base + 30_000;
  assert.equal(scheduleTask(h, 3, 'r26-r3-again'), true, '距入队 30 秒即可再次接受');
  h.resolve('r26-r3-again');
  await h.service.flush();
  assert.equal(scheduleTask(h, 3, 'r26-r3-dup'), false, '接受后 30 秒限频生效');
  assert.equal(statsRows(h.db), 3);
});

test('R26-04 队列满拒绝不写限频表：队列空出后同键可立即接受', async (t) => {
  const h = createHarness(t, { minIntervalMs: 30_000, queueLimit: 1 });
  assert.equal(scheduleTask(h, 1, 'r26-f1'), true);
  assert.equal(scheduleTask(h, 2, 'r26-f2'), true);
  assert.equal(scheduleTask(h, 3, 'r26-f3'), true);
  assert.equal(scheduleTask(h, 4, 'r26-f4'), false);
  assert.equal(h.state.warns.length, 1);
  assert.equal(h.state.warns[0].meta?.aggregateId, 4);
  h.resolve('r26-f1');
  await tick();
  h.resolve('r26-f2');
  h.resolve('r26-f3');
  await h.service.flush();
  assert.equal(h.state.started.includes('r26-f4'), false);
  assert.equal(scheduleTask(h, 4, 'r26-f4'), true, '满队列拒绝未写入限频表');
  assert.equal(h.state.started.includes('r26-f4'), true);
  h.resolve('r26-f4');
  await h.service.flush();
  assert.equal(statsRows(h.db, 4), 1);
  assert.equal(scheduleTask(h, 4, 'r26-f4-again'), false, '接受后 30 秒限频生效');
  h.state.now += 30_000;
  assert.equal(scheduleTask(h, 4, 'r26-f4-again'), true);
  h.resolve('r26-f4-again');
  await h.service.flush();
});

test('R26-05 dispose 清空排队任务，在途成功/失败均不落库且关闭后拒绝调度', async (t) => {
  const h = createHarness(t, { minIntervalMs: 0 });
  assert.equal(scheduleTask(h, 1, 'r26-d1'), true);
  assert.equal(scheduleTask(h, 2, 'r26-d2'), true);
  assert.equal(scheduleTask(h, 3, 'r26-d3'), true);
  assert.equal(scheduleTask(h, 4, 'r26-d4'), true);
  assert.deepEqual(h.state.started, ['r26-d1', 'r26-d2']);
  h.service.dispose();
  assert.equal(scheduleTask(h, 5, 'r26-d5'), false, '关闭后拒绝调度');
  h.resolve('r26-d1');
  h.reject('r26-d2', new Error('r26 parse failed'));
  await tick();
  await tick();
  await h.service.flush();
  assert.deepEqual(h.state.started, ['r26-d1', 'r26-d2']);
  assert.equal(statsRows(h.db), 0);
  assert.equal(stateRows(h.db), 0);
  assert.equal(h.state.warns.length, 0);
});

test('R26-06 任务 Promise 拒绝释放槽位并继续队列，不产生未处理拒绝', async (t) => {
  const h = createHarness(t, { minIntervalMs: 0 });
  assert.equal(scheduleTask(h, 1, 'r26-j1'), true);
  assert.equal(scheduleTask(h, 2, 'r26-j2'), true);
  assert.equal(scheduleTask(h, 3, 'r26-j3'), true);
  assert.equal(scheduleTask(h, 4, 'r26-j4'), true);
  h.armClockThrow();
  h.resolve('r26-j1');
  await tick();
  await tick();
  assert.deepEqual(h.state.started, ['r26-j1', 'r26-j2', 'r26-j4']);
  assert.equal(statsRows(h.db, 3), 0);
  h.resolve('r26-j2');
  h.resolve('r26-j4');
  await h.service.flush();
  assert.equal(statsRows(h.db), 3);
  assert.equal(scheduleTask(h, 3, 'r26-j3-retry'), true, '拒绝任务已释放键与槽位');
  h.resolve('r26-j3-retry');
  await h.service.flush();
  assert.equal(statsRows(h.db, 3), 1);
  assert.equal(statsRows(h.db), 4);
});
