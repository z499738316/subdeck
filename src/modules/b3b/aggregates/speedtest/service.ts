/*
 * 订阅节点测速：探测服务（00 §2；AC-01～AC-03、AC-06、AC-08）。
 *
 * 取值裁决（security-threats §3，03 定值）：
 * - 聚合并发上限 4；全局在途探测上限 16（跨聚合与单节点重测共享，DNS 解析在名额内）。
 * - 单次节点数上限 1000，超出拒绝触发。
 * - 同聚合触发冷却 15 秒（在途拒绝之外的补充）。
 * - DNS 解析受探测层总超时约束（TCP 5s / 隧道 10s），挂起时按 timeout 收敛。
 * - 探测目标只允许 https（T2 裁决），默认 https://www.gstatic.com/generate_204。
 * - 节点认证信息不发送（T9 裁决）：带认证的代理隧道层会失败并记「需要认证」。
 * - 旧节点名记录不清理（T8 可选项不做，结果有界 20 条/节点）。
 * - 超时：TCP 5 秒（握手即断）、隧道 10 秒（含代理握手 + TLS + 响应头）。
 */
import { readSetting } from '../../settings.js';
import type { PlatformDatabase } from '../../../../types/db.js';
import {
  SPEEDTEST_DEFAULT_TARGET,
  SPEEDTEST_GLOBAL_CONCURRENCY,
  SPEEDTEST_TARGET_SETTING_KEY,
  SPEEDTEST_TCP_TIMEOUT_MS,
  SPEEDTEST_TUNNEL_TIMEOUT_MS,
  resolveProbeTarget,
  type SpeedtestContentSource,
} from './config.js';
import { buildSpeedtestView } from './view.js';
import { createGlobalLimiter, retestOne, triggerAggregate, type ProbeCtx } from './runner.js';
import {
  createSpeedtestJobRegistry,
  type SpeedtestJobRegistry,
  type SpeedtestJobState,
} from './jobs.js';
import { createSpeedtestRepository, type SpeedtestRepository } from './repository.js';
import { resolveSafeTarget, type ResolveSafeHostOptions } from '../../../../infra/outbound-http.js';
import { type SpeedtestNode } from './nodes.js';
import type { TcpProbeDeps } from './probe-tcp.js';

export function readProbeTarget(db: PlatformDatabase): string {
  const stored = readSetting(db, SPEEDTEST_TARGET_SETTING_KEY, '');
  return stored || SPEEDTEST_DEFAULT_TARGET;
}

export interface SpeedtestServiceOptions {
  db: PlatformDatabase;
  clock?: () => number;
  /** 探测目标覆盖（测试注入本地假服务）；缺省读 settings。 */
  targetOverride?: string | null;
  /** DNS/网络 seam（测试注入）。 */
  probeDeps?: TcpProbeDeps;
  /** 解析目标 seam（测试注入 https 假目标）。 */
  lookup?: ResolveSafeHostOptions['lookup'];
  /** 超时覆盖（测试缩短）。 */
  tcpTimeoutMs?: number;
  tunnelTimeoutMs?: number;
  logger?: unknown;
}

/** 从聚合内容投影节点（复用内容质量解析的 YAML/singbox 投影，仅读四字段）。 */
/** API 面（从工厂拆出，check:size）：触发/重测/视图/中止。 */
function buildApi(deps: {
  ctx: ProbeCtx;
  limiter: { acquire(): Promise<void>; release(): void };
  jobs: SpeedtestJobRegistry;
  lastTriggerAt: Map<number, number>;
  clock: () => number;
  resolveTarget: () => Promise<URL>;
}) {
  const { ctx, limiter, jobs, lastTriggerAt, clock, resolveTarget } = deps;
  return {
    /** 触发聚合级测速：同聚合在途/冷却内拒绝（T7/T4）；节点数超上限拒绝（T4）。 */
    trigger: (aggregateId: number, source: SpeedtestContentSource) =>
      triggerAggregate(
        { ctx, limiter, jobs, lastTriggerAt, clock, resolveTarget },
        aggregateId,
        source,
      ),
    retestNode: (
      aggregateId: number,
      nodeName: string,
      node: { protocol: string; server: string; port: number },
    ) => retestOne(ctx, limiter, jobs, resolveTarget, aggregateId, nodeName, node),
    /** 查询结果视图（AC-04）：最近一次 + 每节点历史 ≤20；进行中返回状态。 */
    view: (aggregateId: number, currentNodes: SpeedtestNode[] | null) =>
      buildSpeedtestView(ctx.repo, jobs, aggregateId, currentNodes),
    /** 在途作业注册表（只读查询供测试与进度接口；不暴露 abort）。 */
    jobs: { get: (id: number): SpeedtestJobState | null => jobs.get(id) },
    /** 聚合删除时中止其在途作业（T7-5）。 */
    abortAggregate(aggregateId: number) {
      jobs.abort(Number(aggregateId));
    },
    dispose() {
      jobs.abortAll();
    },
  };
}

export function createSpeedtestService({
  db,
  clock = Date.now,
  targetOverride = null,
  probeDeps,
  lookup,
  tcpTimeoutMs = SPEEDTEST_TCP_TIMEOUT_MS,
  tunnelTimeoutMs = SPEEDTEST_TUNNEL_TIMEOUT_MS,
  logger,
}: SpeedtestServiceOptions) {
  const repo: SpeedtestRepository = createSpeedtestRepository(db);
  const jobs: SpeedtestJobRegistry = createSpeedtestJobRegistry({
    logger,
    // 轮次起点取库中最大值：重启后新结果不会排在旧结果之后（N2）。
    readMaxRunSeq: () => repo.maxRunSeq(),
  });
  // 解析 seam 统一：顶层 lookup 与 probeDeps.lookup 取其一（测试只需传任意一处）。
  const effectiveLookup = lookup ?? probeDeps?.lookup;
  const ctx: ProbeCtx = {
    repo,
    jobs,
    clock,
    lookup: effectiveLookup,
    netConnect: probeDeps?.netConnect,
    tcpTimeoutMs,
    tunnelTimeoutMs,
  };
  const limiter = createGlobalLimiter(SPEEDTEST_GLOBAL_CONCURRENCY);
  /** 同聚合上次触发时间（冷却，T4）。 */
  const lastTriggerAt = new Map<number, number>();
  /** 探测目标：override 优先，否则 settings（每次使用重新校验，T2-1）。 */
  const resolveTarget = (): Promise<URL> =>
    targetOverride
      ? resolveSafeTarget(targetOverride, { lookup: effectiveLookup })
      : resolveProbeTarget(readProbeTarget(db), effectiveLookup);

  return buildApi({ ctx, limiter, jobs, lastTriggerAt, clock, resolveTarget });
}

export type SpeedtestService = ReturnType<typeof createSpeedtestService>;
export {
  SPEEDTEST_AGGREGATE_CONCURRENCY,
  SPEEDTEST_COOLDOWN_MS,
  SPEEDTEST_GLOBAL_CONCURRENCY,
  SpeedtestTargetError,
  resolveProbeTarget,
  type SpeedtestContentSource,
} from './config.js';
export { SPEEDTEST_DEFAULT_TARGET } from './config.js';
export type {
  SpeedtestAvailability,
  SpeedtestNodeView,
  SpeedtestRecordView,
  SpeedtestStatusView,
  SpeedtestView,
} from './types.js';
export { TCP_ONLY_PROTOCOLS } from './types.js';
