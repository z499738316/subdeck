/*
 * 订阅节点测速：作业编排（探测、并发名额、触发/重测、轮次）。
 * 从 service.ts 拆出（文件行数约束）；定值与解析来自上游 config.ts。
 */
import type { ResolveSafeHostOptions } from '../../../../infra/outbound-http.js';
import { classifyFailure } from './failures.js';
import type { RunningJob, SpeedtestJobRegistry } from './jobs.js';
import { normalizeNodeName } from './normalize.js';
import { mergeByName, SPEEDTEST_NODE_LIMIT, supportsTunnel, type SpeedtestNode } from './nodes.js';
import { probeTcp, type TcpProbeDeps } from './probe-tcp.js';
import { probeTunnel } from './probe-tunnel.js';
import type { SpeedtestLayer, SpeedtestRepository } from './repository.js';
import {
  SPEEDTEST_AGGREGATE_CONCURRENCY,
  SPEEDTEST_COOLDOWN_MS,
  nodesFromContent,
  type SpeedtestContentSource,
} from './config.js';

export interface ProbeCtx {
  repo: SpeedtestRepository;
  jobs: SpeedtestJobRegistry;
  clock: () => number;
  lookup?: ResolveSafeHostOptions['lookup'];
  netConnect?: TcpProbeDeps['netConnect'];
  tcpTimeoutMs: number;
  tunnelTimeoutMs: number;
}

/** 全局在途名额：满则排队；名额在 DNS 解析前获取（T4-4）。 */
export function createGlobalLimiter(limit: number) {
  let slots = 0;
  const waiters: Array<() => void> = [];
  return {
    async acquire(): Promise<void> {
      if (slots < limit) {
        slots += 1;
        return;
      }
      await new Promise<void>((resolve) => waiters.push(resolve));
      slots += 1;
    },
    release(): void {
      slots = Math.max(0, slots - 1);
      waiters.shift()?.();
    },
  };
}

/** 插入一条结果（measuredAt 由时钟生成）。 */
function recordResult(
  ctx: ProbeCtx,
  aggregateId: number,
  runSeq: number,
  nodeName: string,
  protocol: string,
  layer: SpeedtestLayer,
  latencyMs: number | null,
  ok: boolean,
  failure: string,
): void {
  ctx.repo.insertWithRetention({
    aggregateId,
    nodeName,
    protocol,
    layer,
    latencyMs,
    ok,
    failure,
    runSeq,
    measuredAt: new Date(ctx.clock()).toISOString(),
  });
}

/** TCP 层：全协议；结果落库。 */
async function probeTcpLayer(
  ctx: ProbeCtx,
  aggregateId: number,
  job: RunningJob,
  node: SpeedtestNode,
  deps: TcpProbeDeps,
  nodeName: string,
): Promise<void> {
  const tcp = await probeTcp(node.server, node.port, ctx.tcpTimeoutMs, deps);
  recordResult(
    ctx,
    aggregateId,
    job.runSeq,
    nodeName,
    node.protocol,
    'tcp',
    tcp.latencyMs,
    tcp.ok,
    tcp.failure,
  );
}

/** 隧道层：仅 HTTP/HTTPS/SOCKS5；结果落库。 */
async function probeTunnelLayer(
  ctx: ProbeCtx,
  aggregateId: number,
  job: RunningJob,
  node: SpeedtestNode,
  deps: TcpProbeDeps,
  nodeName: string,
  target: URL,
): Promise<void> {
  if (!supportsTunnel(node.protocol)) return;
  const tunnel = await probeTunnel(
    node.server,
    node.port,
    node.protocol as 'http' | 'https' | 'socks5',
    target.href,
    { timeoutMs: ctx.tunnelTimeoutMs, deps },
  );
  recordResult(
    ctx,
    aggregateId,
    job.runSeq,
    nodeName,
    node.protocol,
    'tunnel',
    tunnel.latencyMs,
    tunnel.ok,
    tunnel.failure,
  );
}

/** 单节点探测：TCP 全协议；HTTP/SOCKS5 追加隧道层；进度 +1；中止/异常记 aborted/other 并收尾（T7-4）。 */
async function probeOne(
  ctx: ProbeCtx,
  limiter: { acquire(): Promise<void>; release(): void },
  aggregateId: number,
  job: RunningJob,
  node: SpeedtestNode,
  target: URL,
): Promise<void> {
  await limiter.acquire();
  try {
    const nodeName = normalizeNodeName(node.name);
    const deps: TcpProbeDeps = {
      lookup: ctx.lookup,
      netConnect: ctx.netConnect,
      now: ctx.clock,
      signal: job.controller.signal,
    };
    await probeTcpLayer(ctx, aggregateId, job, node, deps, nodeName);
    await probeTunnelLayer(ctx, aggregateId, job, node, deps, nodeName, target);
    ctx.jobs.advance(job);
  } catch (error) {
    // 作业级异常（含聚合被删除的外键错误）：节点记固定类别，作业正常收尾（T7-4）。
    // 外键失败时再写也会失败：忽略写入错误，仍推进进度。
    const failure = job.controller.signal.aborted ? 'aborted' : classifyFailure(error);
    try {
      recordResult(
        ctx,
        aggregateId,
        job.runSeq,
        normalizeNodeName(node.name),
        node.protocol,
        'tcp',
        null,
        false,
        failure,
      );
    } catch {
      /* 聚合已删除：结果无处可写 */
    }
    ctx.jobs.advance(job);
  } finally {
    limiter.release();
  }
}

/** 单节点重测：聚合作业进行中拒绝（T7-4）；只写该节点结果。 */
export async function retestOne(
  ctx: ProbeCtx,
  limiter: { acquire(): Promise<void>; release(): void },
  jobs: SpeedtestJobRegistry,
  resolveTarget: () => Promise<URL>,
  aggregateId: number,
  nodeName: string,
  node: { protocol: string; server: string; port: number },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const id = Number(aggregateId);
  if (jobs.get(id)) return { ok: false, reason: 'running' };
  const target = await resolveTarget();
  const merged = mergeByName([
    { name: nodeName, protocol: node.protocol, server: node.server, port: node.port },
  ]);
  const job = jobs.tryBegin(id, merged.length);
  if (!job) return { ok: false, reason: 'running' };
  await probeOne(ctx, limiter, id, job, merged[0].node, target).catch(() => undefined);
  jobs.finish(id, job.jobId);
  return { ok: true };
}

interface TriggerDeps {
  ctx: ProbeCtx;
  limiter: { acquire(): Promise<void>; release(): void };
  jobs: SpeedtestJobRegistry;
  lastTriggerAt: Map<number, number>;
  clock: () => number;
  resolveTarget: () => Promise<URL>;
}

export type TriggerOutcome =
  { ok: true; jobId: string; total: number } | { ok: false; reason: string };

/** 冷却 + 节点数 guard（T4）；解析在占用前完成。 */
export async function prepareNodes(
  source: SpeedtestContentSource,
): Promise<{ nodes?: SpeedtestNode[]; reason?: string }> {
  let nodes: SpeedtestNode[];
  try {
    nodes = await nodesFromContent(source);
  } catch {
    return { reason: 'unparsable' };
  }
  if (!nodes.length) return { reason: 'empty' };
  if (nodes.length > SPEEDTEST_NODE_LIMIT) return { reason: 'too_many_nodes' };
  return { nodes };
}

/** 后台执行一轮测速（不阻塞响应）；结束只清自己的作业（T7-2）。 */
function runJob(
  ctx: ProbeCtx,
  limiter: { acquire(): Promise<void>; release(): void },
  aggregateId: number,
  job: RunningJob,
  merged: Array<{ node: SpeedtestNode; duplicates: number }>,
  target: URL,
  concurrency: number,
): void {
  void (async () => {
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, merged.length) }, async () => {
      while (index < merged.length && !job.controller.signal.aborted) {
        const current = merged[index];
        index += 1;
        await probeOne(ctx, limiter, aggregateId, job, current.node, target);
      }
    });
    await Promise.allSettled(workers);
    ctx.jobs.finish(aggregateId, job.jobId);
  })().catch(() => ctx.jobs.finish(aggregateId, job.jobId));
}

/**
 * 触发聚合级测速：同聚合在途/冷却内拒绝（T7/T4）；节点数超上限拒绝（T4）。
 * 检查与置位在同一同步段（T7-1）：所有 await 在占用之前完成。
 */
export async function triggerAggregate(
  deps: TriggerDeps,
  aggregateId: number,
  source: SpeedtestContentSource,
): Promise<TriggerOutcome> {
  const { ctx, limiter, jobs, lastTriggerAt, clock, resolveTarget } = deps;
  const id = Number(aggregateId);
  const now = clock();
  const last = lastTriggerAt.get(id);
  if (last !== undefined && now - last < SPEEDTEST_COOLDOWN_MS) {
    return { ok: false, reason: 'cooldown' };
  }
  const prepared = await prepareNodes(source);
  if (prepared.reason) return { ok: false, reason: prepared.reason };
  const nodes = prepared.nodes ?? [];
  let target: URL;
  try {
    target = await resolveTarget();
  } catch {
    // 库内值不可信：每次使用前重新校验，被拒按 target_invalid 收敛（T2-1）。
    return { ok: false, reason: 'target_invalid' };
  }
  if (target.protocol !== 'https:') return { ok: false, reason: 'target_invalid' };
  const merged = mergeByName(nodes);
  const job = jobs.tryBegin(id, merged.length);
  if (!job) return { ok: false, reason: 'running' };
  lastTriggerAt.set(id, now);
  runJob(ctx, limiter, id, job, merged, target, SPEEDTEST_AGGREGATE_CONCURRENCY);
  return { ok: true, jobId: job.jobId, total: merged.length };
}
