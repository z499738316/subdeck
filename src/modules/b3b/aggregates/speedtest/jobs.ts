/*
 * 订阅节点测速：在途作业状态（进程内 Map，security-threats T7）。
 * 检查与置位在同一同步段完成（无 await 间隙）；作业带唯一 id，结束时只清自己的记录；
 * 每轮测速有递增序号，「最近一次」按序号排序。服务重启自然丢弃。
 */
import { moduleLogger } from '../../../../infra/logger.js';

export interface SpeedtestJobState {
  /** 唯一作业 id；结束时只清除自己（T7-2）。 */
  jobId: string;
  /** 本轮递增序号（跨作业递增，写入结果时携带）。 */
  runSeq: number;
  total: number;
  done: number;
  startedAt: number;
}

export interface RunningJob extends SpeedtestJobState {
  /** 中止信号：触发后探测层销毁在途 socket 并记 aborted（T7-5、T7-6）。 */
  controller: AbortController;
}

function newJob(jobCounter: number, runCounter: number, total: number): RunningJob {
  return {
    jobId: `st-${Date.now().toString(36)}-${jobCounter}`,
    runSeq: runCounter,
    total: Math.max(0, Math.trunc(total)),
    done: 0,
    startedAt: Date.now(),
    controller: new AbortController(),
  };
}

function abortOne(running: Map<number, RunningJob>, aggregateId: number): void {
  const job = running.get(Number(aggregateId));
  if (!job) return;
  try {
    job.controller.abort();
  } catch {
    /* 已中止 */
  }
}

function buildRegistry(
  running: Map<number, RunningJob>,
  nextJob: (total: number) => RunningJob,
  log: { info(message: string, meta?: Record<string, unknown>): void },
) {
  return {
    /** 原子尝试占用：键不存在时立即置位并返回新作业；已存在返回 null。检查与置位无 await（T7-1）。 */
    tryBegin(aggregateId: number, total: number): RunningJob | null {
      if (running.has(Number(aggregateId))) return null;
      const job = nextJob(total);
      running.set(Number(aggregateId), job);
      return job;
    },
    /** 作业结束：只清除自己的记录（T7-2）。 */
    finish(aggregateId: number, jobId: string): void {
      const job = running.get(Number(aggregateId));
      if (job && job.jobId === jobId) running.delete(Number(aggregateId));
      log.info('测速作业结束', { aggregateId, jobId });
    },
    /** 进度 +1（同步）。 */
    advance(job: SpeedtestJobState): void {
      job.done = Math.min(job.total, job.done + 1);
    },
    /** 查询在途状态（供进度接口）；无在途返回 null。 */
    get(aggregateId: number): SpeedtestJobState | null {
      const job = running.get(Number(aggregateId));
      return job ? { ...job } : null;
    },
    /** 当前全局在途作业数（T4 全局限额由服务层在此之上实现）。 */
    countRunning(): number {
      return running.size;
    },
    /** 中止某聚合在途作业（聚合删除/关闭时）。 */
    abort(aggregateId: number): void {
      abortOne(running, aggregateId);
    },
    /** 中止全部在途作业（服务关闭，T7-6）。 */
    abortAll(): void {
      for (const id of [...running.keys()]) abortOne(running, id);
    },
    /** 当前在途的聚合 id 快照（供关停/删除路径核对）。 */
    runningIds(): number[] {
      return [...running.keys()];
    },
  };
}

/**
 * 轮次起点：结果表中已有的最大 run_seq（同步读库；SQLite 驱动为同步调用，不破坏 tryBegin 的同步段）。
 * 服务重启后进程内计数归零，若不以库中最大值起步，新结果的 run_seq 会小于旧记录，
 * 按 run_seq 排序时排在旧结果之后（N2）。进程内计数只作兜底。
 */
export type ReadMaxRunSeq = () => number;

export function createSpeedtestJobRegistry(
  options: { logger?: unknown; readMaxRunSeq?: ReadMaxRunSeq } = {},
) {
  const log = moduleLogger('speedtest', options.logger);
  const running = new Map<number, RunningJob>();
  let jobCounter = 0;
  let runCounter = 0;
  return buildRegistry(
    running,
    (total) => {
      jobCounter += 1;
      // 取「库中最大值」与「进程内计数」的较大者再 +1：跨重启单调递增。
      const stored = typeof options.readMaxRunSeq === 'function' ? options.readMaxRunSeq() : 0;
      runCounter = Math.max(runCounter, Number(stored) || 0) + 1;
      return newJob(jobCounter, runCounter, total);
    },
    log,
  );
}

export type SpeedtestJobRegistry = ReturnType<typeof createSpeedtestJobRegistry>;
