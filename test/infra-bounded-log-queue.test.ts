/*
 * 有界日志队列单测（体检 A3-① / W1-2 AC-01）：
 * 入队不写库；满 batchSize 下一个事件循环轮次批量写；不足时 intervalMs 定时写；
 * flush 可重复且空队列零 SQL；满 capacity 丢新到并节流告警；dispose 后直写。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createBoundedLogQueue } from '../src/infra/bounded-log-queue.js';
import type { BoundedLogQueueOptions } from '../src/infra/bounded-log-queue.js';

type Row = { id: number };
type Writer = { batches: Row[][] };

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tickImmediate() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 收集 writeBatch 调用的记录器。 */
function recorder(): Writer & { writeBatch(rows: Row[]): void } {
  const batches: Row[][] = [];
  return {
    batches,
    writeBatch(rows: Row[]) {
      batches.push(rows);
    },
  };
}

type QueueHarness = {
  writer: Writer & { writeBatch(rows: Row[]): void };
  queue: ReturnType<typeof createBoundedLogQueue<Row>>;
};

function harness(overrides: Partial<BoundedLogQueueOptions<Row>> = {}): QueueHarness {
  const writer = recorder();
  const queue = createBoundedLogQueue<Row>({ writeBatch: writer.writeBatch, ...overrides });
  return { writer, queue };
}

function row(id: number): Row {
  return { id };
}

function ids(batches: Row[][]): number[] {
  return batches.flat().map((item) => item.id);
}

test('入队不写库：writeBatch 在入队阶段零调用', (t: TestContext) => {
  const { writer, queue } = harness({ intervalMs: 60_000 });
  t.after(() => queue.dispose());
  for (let index = 0; index < 10; index += 1) queue.enqueue(row(index));
  assert.equal(queue.size(), 10);
  assert.equal(writer.batches.length, 0, '入队只进内存队列，不触发 SQL');
});

test('满 batchSize：setImmediate 轮次内整批写一次', async () => {
  const { writer, queue } = harness({ batchSize: 200, intervalMs: 60_000 });
  for (let index = 0; index < 200; index += 1) queue.enqueue(row(index));
  assert.equal(writer.batches.length, 0, '调度先于写入');
  await tickImmediate();
  assert.equal(writer.batches.length, 1);
  assert.equal(writer.batches[0].length, 200);
  assert.deepEqual(
    ids(writer.batches),
    Array.from({ length: 200 }, (_, index) => index),
  );
  assert.equal(queue.size(), 0);
});

test('不足 batchSize：自首条起 intervalMs 定时 flush', async () => {
  const { writer, queue } = harness({ batchSize: 200, intervalMs: 10 });
  queue.enqueue(row(1));
  assert.equal(writer.batches.length, 0, '定时窗口内不写');
  await sleep(50);
  assert.equal(writer.batches.length, 1);
  assert.deepEqual(ids(writer.batches), [1]);
});

test('flush 可重复调用：空队列零 writeBatch，flush 后队列清空', () => {
  const { writer, queue } = harness({ batchSize: 200, intervalMs: 60_000 });
  queue.flush();
  queue.flush();
  assert.equal(writer.batches.length, 0, '空队列 flush 不触发 SQL');
  queue.enqueue(row(1));
  queue.flush();
  queue.flush();
  assert.equal(writer.batches.length, 1, '第二次 flush 无新增批次');
  assert.equal(queue.size(), 0);
});

test('flush 按 batchSize 切批：多批依次写出', () => {
  const { writer, queue } = harness({ batchSize: 3, intervalMs: 60_000 });
  for (let index = 0; index < 5; index += 1) queue.enqueue(row(index));
  queue.flush();
  assert.equal(writer.batches.length, 2);
  assert.deepEqual(
    writer.batches.map((batch) => batch.length),
    [3, 2],
  );
  assert.deepEqual(ids(writer.batches), [0, 1, 2, 3, 4]);
});

test('满 capacity：丢新到记录、已入队行 flush 后按序全落库', () => {
  const { writer, queue } = harness({ capacity: 2, batchSize: 10, intervalMs: 60_000 });
  queue.enqueue(row(1));
  queue.enqueue(row(2));
  queue.enqueue(row(3));
  queue.enqueue(row(4));
  assert.equal(queue.size(), 2, '满后新到记录不入队');
  queue.flush();
  assert.deepEqual(ids(writer.batches), [1, 2], '已入队行顺序与内容不变');
});

test('onDrop 节流：60s 窗口内多次丢弃只回调一次，参数为累计数', () => {
  let clock = 1_000;
  const drops: number[] = [];
  const queue = createBoundedLogQueue<Row>({
    writeBatch: () => {},
    onDrop: (dropped) => drops.push(dropped),
    capacity: 2,
    batchSize: 10,
    intervalMs: 60_000,
    warnIntervalMs: 60_000,
    now: () => clock,
  });
  queue.enqueue(row(1));
  queue.enqueue(row(2));
  queue.enqueue(row(3));
  assert.deepEqual(drops, [1], '窗口外首条丢弃立即告警');
  queue.enqueue(row(4));
  clock += 30_000;
  queue.enqueue(row(5));
  assert.deepEqual(drops, [1], '窗口内丢弃只累计、不告警');
  clock += 61_000;
  queue.enqueue(row(6));
  assert.deepEqual(drops, [1, 3], '窗口过后告警携带累计丢弃数');
  assert.equal(queue.size(), 2);
});

test('dispose：flush 后进入直写，之后 enqueue 单行单事务、重复 dispose 不报错', () => {
  const { writer, queue } = harness({ batchSize: 200, intervalMs: 60_000 });
  queue.enqueue(row(1));
  queue.enqueue(row(2));
  queue.dispose();
  assert.deepEqual(ids(writer.batches), [1, 2], 'dispose 先 flush 存量');
  queue.enqueue(row(3));
  queue.enqueue(row(4));
  assert.deepEqual(ids(writer.batches), [1, 2, 3, 4], '终态直写每行一批');
  assert.doesNotThrow(() => queue.dispose());
  assert.doesNotThrow(() => queue.flush());
  assert.equal(writer.batches.length, 3, 'dispose flush 1 批 + 直写 2 批，重复 dispose 不再加批');
  assert.equal(queue.size(), 0);
});

/* ───── 安全终审返工：N2（写失败后剩余批次合并告警）与 Q3③（writeBatch 抛错不崩） ───── */

/** 首批返回 false（或抛错）一次、之后正常写入的记录器。 */
function failFirstWriter(throwInstead: boolean) {
  const batches: Row[][] = [];
  let failNext = true;
  return {
    batches,
    writeBatch(rows: Row[]): boolean | void {
      batches.push(rows);
      if (!failNext) return;
      failNext = false;
      if (throwInstead) throw new Error('database is closed');
      return false;
    },
  };
}

test('N2 writeBatch 返回 false：只写一批，剩余批次丢弃并合并告警一次', () => {
  const writer = failFirstWriter(false);
  const discards: number[] = [];
  const queue = createBoundedLogQueue<Row>({
    writeBatch: writer.writeBatch,
    onDiscard: (dropped) => discards.push(dropped),
    batchSize: 200,
    intervalMs: 60_000,
  });
  for (let index = 0; index < 450; index += 1) queue.enqueue(row(index));
  queue.flush();
  assert.equal(writer.batches.length, 1, '首批失败后不再逐批等待锁');
  assert.deepEqual(
    ids(writer.batches),
    Array.from({ length: 200 }, (_, index) => index),
  );
  assert.deepEqual(discards, [250], '被连带丢弃的剩余行合并为一条告警，只含条数');
  assert.equal(queue.size(), 0);
  for (let index = 0; index < 3; index += 1) queue.enqueue(row(1000 + index));
  queue.flush();
  assert.deepEqual(ids(writer.batches).slice(200), [1000, 1001, 1002], '之后新入队的行正常写出');
  assert.deepEqual(discards, [250], '恢复写入不再告警');
});

test('N2 单批失败无剩余行：不发合并告警（失败批只由 writeBatch 自行告警）', () => {
  const discards: number[] = [];
  const queue = createBoundedLogQueue<Row>({
    writeBatch: () => false,
    onDiscard: (dropped) => discards.push(dropped),
    batchSize: 200,
    intervalMs: 60_000,
  });
  queue.enqueue(row(1));
  queue.enqueue(row(2));
  queue.flush();
  assert.deepEqual(discards, []);
});

test('N2 onDiscard 节流：60s 窗口内多次写失败只回调一次，窗口过后带回累计数', () => {
  let clock = 1_000;
  const discards: number[] = [];
  const queue = createBoundedLogQueue<Row>({
    writeBatch: () => false,
    onDiscard: (dropped) => discards.push(dropped),
    batchSize: 1,
    intervalMs: 60_000,
    warnIntervalMs: 60_000,
    now: () => clock,
  });
  for (let index = 0; index < 3; index += 1) queue.enqueue(row(index));
  queue.flush();
  assert.deepEqual(discards, [2], '窗口外首次失败立即告警，条数为剩余行数');
  clock += 30_000;
  for (let index = 3; index < 5; index += 1) queue.enqueue(row(index));
  queue.flush();
  assert.deepEqual(discards, [2], '窗口内只累计、不告警');
  clock += 61_000;
  for (let index = 5; index < 8; index += 1) queue.enqueue(row(index));
  queue.flush();
  assert.deepEqual(discards, [2, 3], '窗口过后告警携带累计丢弃数 1 + 2');
});

test('Q3③ writeBatch 抛错：定时器路径不崩，剩余批次丢弃并合并告警，之后恢复写入', async () => {
  const writer = failFirstWriter(true);
  const discards: number[] = [];
  const queue = createBoundedLogQueue<Row>({
    writeBatch: writer.writeBatch,
    onDiscard: (dropped) => discards.push(dropped),
    batchSize: 2,
    intervalMs: 10,
  });
  queue.enqueue(row(0));
  queue.enqueue(row(1));
  queue.enqueue(row(2));
  // 定时器回调里的异常由 drain 兜底；测试进程未因未捕获异常退出即为证明。
  await sleep(50);
  assert.equal(writer.batches.length, 1, '抛错的那一批之后不再写');
  assert.deepEqual(discards, [1]);
  queue.enqueue(row(3));
  await sleep(50);
  assert.deepEqual(ids(writer.batches), [0, 1, 3], '后续定时 flush 恢复正常写入');
  assert.deepEqual(discards, [1]);
  queue.dispose();
});
