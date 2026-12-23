/*
 * 有界日志队列（体检 A3-①）：入队/批量落库/关停 flush 的单一实现。
 * 供 b6a 通用访问日志 sink 与 b5a AI 网关 writer 各持一个实例；不依赖 modules。
 * 参数是代码常量（默认：上界 2000 行、满 200 行或最早入队起 1000ms 触发、
 * 每 60 秒至多 1 条丢弃告警）。writeBatch 必须在内部消化写失败（不抛错）；
 * 两处 writer 共用本文件的 createTransactionBatchWriter 作为「每批一次事务」的单一实现。
 */
import type { PlatformDatabase, SqlValue } from '../types/db.js';

interface QueueConfig<T> {
  /**
   * 同步批量写：每次调用一次事务，内部消化失败并告警，不得抛错；
   * 返回 false 表示本批写失败（如遇锁/连接关闭），flush 将丢弃本次剩余批次。
   */
  writeBatch(rows: T[]): boolean | void;
  /** 队列满丢弃的节流告警回调；参数为自上次回调以来的累计丢弃条数。 */
  onDrop(dropped: number): void;
  /** 写失败后被连带丢弃的剩余批次合并告警；参数为自上次回调以来的累计条数。 */
  onDiscard(dropped: number): void;
  /** 队列上界（行）。 */
  capacity: number;
  /** 批量大小：达到即调度下一个事件循环轮次 flush。 */
  batchSize: number;
  /** 定时触发：自队列由空变非空起 intervalMs 内 flush。 */
  intervalMs: number;
  /** 丢弃告警节流窗口。 */
  warnIntervalMs: number;
  /** 时钟 seam（测试推进告警窗口）。 */
  now(): number;
}

interface QueueState<T> {
  rows: T[];
  disposed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  scheduled: ReturnType<typeof setImmediate> | null;
}

/** 丢弃告警的两个节流通道：队列满（逐条丢弃）与写失败后的剩余批次（整段丢弃）。 */
interface QueueWarns {
  drop(count: number): void;
  discard(count: number): void;
}

export interface BoundedLogQueueOptions<T> {
  /** 返回 false 表示本批写失败，本次 flush 的剩余批次将被丢弃（见 QueueConfig.writeBatch）。 */
  writeBatch(rows: T[]): boolean | void;
  onDrop?(dropped: number): void;
  onDiscard?(dropped: number): void;
  capacity?: number;
  batchSize?: number;
  intervalMs?: number;
  warnIntervalMs?: number;
  now?: () => number;
}

export interface BoundedLogQueue<T> {
  enqueue(row: T): void;
  /** 同步写完队列；可重复调用，队列空时不触发 SQL。 */
  flush(): void;
  /** flush、清定时器并进入直写状态：之后到达的记录立即单行落库。 */
  dispose(): void;
  size(): number;
}

/** 批写失败告警字段（R7 白名单）：只含 name/code/dropped，不含错误文本或记录内容。 */
export type BatchFailureFields = {
  name: unknown;
  code?: unknown;
  dropped: number;
};

export interface TransactionBatchWriterOptions<T> {
  db: PlatformDatabase;
  /** 常量 SQL 文本（值全部由参数绑定）。 */
  sql: string;
  /** 每行的最终绑定参数；入队前已完成清洗与截断。 */
  paramsOf(row: T): SqlValue[];
  /** 写失败告警，固定文案由调用方提供；事务被他人占用时 name 为 'TransactionActive'。 */
  onFailure(fields: BatchFailureFields): void;
}

const DEFAULT_CAPACITY = 2000;
const DEFAULT_BATCH_SIZE = 200;
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_WARN_INTERVAL_MS = 60_000;

function clearTimer(state: QueueState<unknown>): void {
  if (!state.timer) return;
  clearTimeout(state.timer);
  state.timer = null;
}

function clearScheduled(state: QueueState<unknown>): void {
  if (!state.scheduled) return;
  clearImmediate(state.scheduled);
  state.scheduled = null;
}

/** 节流告警通道：窗口内累计条数，每 warnIntervalMs 至多回调 1 次并带回累计值。 */
function createThrottledWarn(
  windowMs: number,
  now: () => number,
  emit: (dropped: number) => void,
): (count: number) => void {
  let warned = false;
  let lastWarnAt = 0;
  let pending = 0;
  return (count: number) => {
    pending += count;
    const at = now();
    if (warned && at - lastWarnAt < windowMs) return;
    warned = true;
    lastWarnAt = at;
    const dropped = pending;
    pending = 0;
    emit(dropped);
  };
}

function drain<T>(state: QueueState<T>, config: QueueConfig<T>, warnDiscard: (n: number) => void) {
  clearTimer(state);
  clearScheduled(state);
  if (!state.rows.length) return;
  while (state.rows.length) {
    const batch = state.rows.splice(0, config.batchSize);
    // writeBatch 契约不抛错；此处兜底吃掉异常，保证定时器路径不产生未捕获异常。
    let ok: boolean | void;
    try {
      ok = config.writeBatch(batch);
    } catch {
      ok = false;
    }
    // 写失败（遇锁/连接关闭等）：本次 flush 的剩余批次直接丢弃，避免逐批等待锁超时。
    // 失败的那一批已由 writeBatch 自行告警；被连带丢弃的剩余行在此合并为一条节流告警，
    // 只含条数、不含记录内容。
    if (ok === false) {
      const remaining = state.rows.length;
      state.rows.length = 0;
      if (remaining > 0) warnDiscard(remaining);
      return;
    }
  }
}

/** 队列达到批量上限：调度一次 flush，在下一个事件循环轮次执行（unref）。 */
function scheduleFlush<T>(state: QueueState<T>, config: QueueConfig<T>, warns: QueueWarns): void {
  if (state.scheduled || state.disposed) return;
  state.scheduled = setImmediate(() => {
    state.scheduled = null;
    drain(state, config, warns.discard);
  });
  state.scheduled.unref?.();
}

/** 定时器不阻止进程退出（unref），flush 后清除。 */
function armTimer<T>(state: QueueState<T>, config: QueueConfig<T>, warns: QueueWarns): void {
  if (state.timer) return;
  state.timer = setTimeout(() => {
    state.timer = null;
    drain(state, config, warns.discard);
  }, config.intervalMs);
  state.timer.unref?.();
}

function enqueueRow<T>(
  state: QueueState<T>,
  config: QueueConfig<T>,
  warns: QueueWarns,
  row: T,
): void {
  // 终态 flush 之后到达的记录直写（单行单事务，失败按写失败口径丢弃）。
  if (state.disposed) {
    config.writeBatch([row]);
    return;
  }
  // 队列满：丢弃新到记录，不入队、不抛错；已入队行顺序与内容不变。
  if (state.rows.length >= config.capacity) {
    warns.drop(1);
    return;
  }
  if (!state.rows.length) armTimer(state, config, warns);
  state.rows.push(row);
  if (state.rows.length >= config.batchSize) scheduleFlush(state, config, warns);
}

function disposeQueue<T>(
  state: QueueState<T>,
  config: QueueConfig<T>,
  warnDiscard: (n: number) => void,
): void {
  if (state.disposed) {
    // 重复 dispose：队列已空（或上一轮已写完），不重复写、不报错。
    drain(state, config, warnDiscard);
    return;
  }
  state.disposed = true;
  drain(state, config, warnDiscard);
  clearTimer(state);
  clearScheduled(state);
}

export function createBoundedLogQueue<T>(options: BoundedLogQueueOptions<T>): BoundedLogQueue<T> {
  const config: QueueConfig<T> = {
    capacity: options.capacity ?? DEFAULT_CAPACITY,
    batchSize: options.batchSize ?? DEFAULT_BATCH_SIZE,
    intervalMs: options.intervalMs ?? DEFAULT_INTERVAL_MS,
    warnIntervalMs: options.warnIntervalMs ?? DEFAULT_WARN_INTERVAL_MS,
    now: options.now ?? Date.now,
    writeBatch: options.writeBatch,
    onDrop: options.onDrop ?? (() => {}),
    onDiscard: options.onDiscard ?? (() => {}),
  };
  const state: QueueState<T> = { rows: [], disposed: false, timer: null, scheduled: null };
  const warns: QueueWarns = {
    drop: createThrottledWarn(config.warnIntervalMs, config.now, config.onDrop),
    discard: createThrottledWarn(config.warnIntervalMs, config.now, config.onDiscard),
  };
  return {
    enqueue: (row) => enqueueRow(state, config, warns, row),
    flush: () => drain(state, config, warns.discard),
    dispose: () => disposeQueue(state, config, warns.discard),
    size: () => state.rows.length,
  };
}

/**
 * 每批一次事务的批量写（安全审查 R2，两处访问日志 writer 共用的单一实现）：
 * 开事务前若连接已处于他人事务，则不开事务、不写入、丢弃本批，绝不 ROLLBACK 他人事务；
 * 否则 BEGIN IMMEDIATE → run×N → COMMIT，任一步失败都 ROLLBACK（ROLLBACK 自身失败吞掉）、
 * 丢弃缓存的 statement 供下一批重新 prepare。永不抛错；返回 false 表示本批已丢弃。
 */
export function createTransactionBatchWriter<T>(
  options: TransactionBatchWriterOptions<T>,
): (rows: T[]) => boolean {
  const { db, sql, paramsOf, onFailure } = options;
  let insert: ReturnType<PlatformDatabase['prepare']> | null = null;
  const statement = () => {
    if (!insert) insert = db.prepare(sql);
    return insert;
  };
  return (rows: T[]) => {
    try {
      if (db.isTransaction) {
        onFailure({ name: 'TransactionActive', dropped: rows.length });
        return false;
      }
      db.exec('BEGIN IMMEDIATE');
      const stmt = statement();
      for (const row of rows) stmt.run(...paramsOf(row));
      db.exec('COMMIT');
      return true;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* 已回滚或事务未开启 */
      }
      insert = null;
      // catch 变量（unknown）的异常对象边界视图：只读取既有 name/code。
      const error = err as { name?: unknown; code?: unknown } | null | undefined;
      onFailure({ name: error?.name, code: error?.code, dropped: rows.length });
      return false;
    }
  };
}
