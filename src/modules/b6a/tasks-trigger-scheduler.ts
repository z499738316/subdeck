/*
 * 触发器调度任务（Phase 2 批 2，AC-02 / T-S-03 / R3）：BACKGROUND_TASK_NAMES 第 22 项。
 * - 评估周期 30 秒（01 §5.1 建议值），注入时钟薄层沿用 tasks-support 先例；
 * - 处置（bootstrap）先于调度启动且原子（T-L-01）；总开关默认关（00 裁决）、e2e 经环境变量强制关（T-R-05）——m14 终审勘误；
 * - 既有后台任务清单只增这一项，既有周期 / 顺序 / 停止行为不变（T-R-03）。
 */
import type { PlatformDatabase } from '../../types/db.js';

import { bootstrapLegacyTriggers } from '../ai-workbench/triggers/bootstrap.js';
import { bootstrapLegacyOutputs } from '../ai-workbench/outputs/bootstrap.js';
import {
  evaluateOutputs,
  evaluateOutputsForEvent,
  type OutputEngineDeps,
} from '../ai-workbench/outputs/engine.js';
import { TriggerEventFeed, type TriggerEventItem } from '../ai-workbench/triggers/event-feed.js';
import {
  setTriggerBeatClearer,
  setTriggerEventSink,
} from '../ai-workbench/triggers/event-publisher.js';
import type { TriggerNotifyInput } from '../ai-workbench/triggers/notify.js';
import type { TaskContext } from './tasks.js';
import {
  evaluateEvent,
  evaluateSchedule,
  SCHEDULE_EVAL_INTERVAL_MS,
} from '../ai-workbench/triggers/scheduler.js';
import { hasTriggerSlot, launchTriggerRun } from '../ai-workbench/triggers/launch.js';
import {
  outputDeliverSeam,
  triggerNotifySeam,
  triggerReadAiConfigSeam,
  triggerRunnerSeam,
} from './trigger-scheduler-seams.js';

export interface TriggerSchedulerContext {
  db: PlatformDatabase;
  clock: () => number;
  /** 审计写入器（组合根注入，与工作台同通道）；未注入时 fired 审计跳过并告警。 */
  audit?: { write(entry: Record<string, unknown>): unknown } | undefined;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /**
   * 多轮执行缝（返工四-1）：组合根经服务端口注入 runTriggerRounds——复用会话链
   * 轮次 / 预算 / 收尾实现；b6a 不触达运行时内部（T6-03）。
   */
  workbenchRunner: (input: {
    runId: number;
    agentId: number;
    model: string;
    renderedPrompt: string;
    release: () => void;
  }) => Promise<{
    status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
    summary: string;
    rounds: number;
    toolCalls: number;
  }>;
  /** 全局 AI 配置读取点（闸门 fail-closed；经服务端口缝，b6a 不直接解密设置）。 */
  readAiConfig: () => { baseUrl: string; model: string; apiKey: string };
  /** 服务面（m2：收敛状态经 aiWorkbench.isConvergenceDirty 读；未注入 = 不检查）。 */
  services?: {
    aiWorkbench?: {
      isConvergenceDirty?: () => boolean;
      runTriggerDiagnostic?: (input: never) => unknown;
    };
  } | null;
  agentIdFor?: (triggerAgentId: number | null, triggerType: string) => number | null;
  /** 运行终态通知缝（AC-10）；未注入 = 不投递（如实登记）。 */
  notify?: (input: TriggerNotifyInput) => void;
  /** 环境变量强制关（T-R-05：SUB_DECK_TRIGGER_SCHEDULER=0 → e2e / 夹具实例不自动外呼）。 */
  enabledByEnv?: boolean;
  /** 产出摘要投递缝（组合根注入 deliverTriggerOnce；未注入则渠道记失败）。 */
  deliverOutputToChannel?: OutputEngineDeps['deliverToChannel'];
  timer: (name: string, ms: number, run: () => void) => unknown;
}

export interface TriggerSchedulerHandle {
  stop(): void;
  feed: TriggerEventFeed;
}

/** 触发器并发读数直连 launch.ts 名额池（单一事实来源，任务层不重复计数）。 */
export function hasTriggerRunSlot(): boolean {
  return hasTriggerSlot();
}

/** 启动：处置 → 事件馈线 → 周期评估（unref 定时器）。 */
export function startTriggerScheduler(ctx: TriggerSchedulerContext): TriggerSchedulerHandle {
  // T-L-01：处置先于调度与事件监听，标记与 UPDATE 同一事务，只执行一次。
  const disposal = bootstrapLegacyTriggers(ctx.db, ctx.clock, ctx.audit, ctx.warn);
  if (disposal.executed) {
    ctx.warn('触发器存量处置完成（全部停用待逐个启用）', { disabled: disposal.disabled });
  }
  // Phase 3 批 2（R2）：产出存量启用一次性处置（先于引擎评估与事件入口；环境变量关闭时仍执行）。
  const outputDisposal = bootstrapLegacyOutputs(ctx.db, ctx.clock, ctx.audit, ctx.warn);
  if (outputDisposal.executed) {
    ctx.warn('产出存量处置完成（全部停用待逐个启用）', { disabled: outputDisposal.disabled });
  }
  // T-R-05：环境变量显式关闭时（e2e / 夹具实例）不注册定时器、不接事件馈线。
  if (ctx.enabledByEnv === false) {
    return {
      stop: (): void => undefined,
      feed: new TriggerEventFeed({ clock: ctx.clock, warn: ctx.warn, onEvent: () => undefined }),
    };
  }
  const lastGlobalFire: { at: number } = { at: 0 };
  const feed = new TriggerEventFeed({
    clock: ctx.clock,
    warn: ctx.warn,
    onEvent: (item: TriggerEventItem) => feedOnEvent(ctx, item, lastGlobalFire),
  });
  const timer = ctx.timer('ai-trigger-scheduler', SCHEDULE_EVAL_INTERVAL_MS, () =>
    tickSchedule(ctx, lastGlobalFire),
  );
  setTriggerEventSink((item) => feed.publish(item));
  // AC-09-1（批次 3）：翻转型事件的恢复路径经 clearTriggerBeat 清窗口节拍。
  setTriggerBeatClearer((eventKey, objectKey) => feed.clearBeat(eventKey, objectKey));
  return {
    stop: (): void => {
      setTriggerEventSink(null);
      setTriggerBeatClearer(null);
      feed.clearAll();
      void timer;
    },
    feed,
  };
}

/** C2：全局最近触发共享对象——cron 与 event 两分支同一实例，跨评估周期持久。 */
function sharedDepsOf(
  ctx: TriggerSchedulerContext,
  lastGlobalFire: { at: number },
): Pick<
  Parameters<typeof evaluateEvent>[0],
  'db' | 'clock' | 'warn' | 'audit' | 'launch' | 'lastGlobalFire'
> {
  return {
    db: ctx.db,
    clock: ctx.clock,
    warn: ctx.warn,
    audit: ctx.audit,
    launch: launchOf(ctx),
    lastGlobalFire,
  };
}

/** 产出引擎依赖（独立预算与名额；不占触发器运行名额与全局最小间隔）。 */
function outputDepsOf(ctx: TriggerSchedulerContext, focusEventId?: number): OutputEngineDeps {
  return {
    db: ctx.db,
    clock: ctx.clock,
    warn: ctx.warn,
    audit: ctx.audit,
    deliverToChannel: ctx.deliverOutputToChannel,
    enabledByEnv: ctx.enabledByEnv !== false,
    convergenceDirty: () => Boolean(ctx.services?.aiWorkbench?.isConvergenceDirty?.()),
    ...(focusEventId === undefined ? {} : { focusEventId }),
  };
}

function statusEventIdOf(item: TriggerEventItem): number | null {
  const raw = item.fields?.statusEventId;
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : null;
}

/** 馈线回调：产出事件驱动（独立于触发器名额）→ 触发器名额闸门 → evaluateEvent。 */
function feedOnEvent(
  ctx: TriggerSchedulerContext,
  item: TriggerEventItem,
  lastGlobalFire: { at: number },
): void {
  if (item.eventKey === 'status_event_resolved') {
    const eventId = statusEventIdOf(item);
    if (eventId !== null) {
      queueMicrotask(() => {
        void evaluateOutputsForEvent(outputDepsOf(ctx, eventId), eventId).catch((err: unknown) => {
          ctx.warn('产出事件驱动评估异常（已隔离）', {
            eventId,
            errorName: err instanceof Error ? err.name : 'Error',
          });
        });
      });
    }
  }
  if (!hasTriggerRunSlot()) return;
  const result = evaluateEvent(sharedDepsOf(ctx, lastGlobalFire), item);
  if (!result.fired && result.reason) {
    ctx.warn('触发器事件未触发', { eventKey: item.eventKey, reason: result.reason });
  }
}

/** cron 分支评估节拍：触发器评估保持同步段；产出评估排入微任务、不在触发器同步段内执行。 */
function tickSchedule(ctx: TriggerSchedulerContext, lastGlobalFire: { at: number }): void {
  const result = evaluateSchedule(
    sharedDepsOf(ctx, lastGlobalFire) as Parameters<typeof evaluateSchedule>[0],
  );
  void result;
  queueMicrotask(() => {
    void evaluateOutputs(outputDepsOf(ctx)).catch((err: unknown) => {
      ctx.warn('产出调度评估异常（已隔离）', {
        errorName: err instanceof Error ? err.name : 'Error',
      });
    });
  });
}

function agentIdOf(ctx: TriggerSchedulerContext) {
  return (triggerAgentId: number | null, triggerType: string): number | null => {
    if (triggerAgentId !== null) return triggerAgentId;
    // cron 与 event 统一回落（返工四-1）：触发器来源运行必须有执行角色，
    // 否则 runner 侧 getAgent 缺行 → 运行必然 failed；事件类优先值班诊断员，cron 直接通用助手。
    if (triggerType === 'event') {
      const preferred = ctx.db
        .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
        .get('值班诊断员') as { id: number } | undefined;
      if (preferred) return Number(preferred.id);
    }
    const fallback = ctx.db
      .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
      .get('通用助手') as { id: number } | undefined;
    return fallback ? Number(fallback.id) : null;
  };
}

function launchOf(ctx: TriggerSchedulerContext) {
  return (input: {
    triggerId: number;
    triggerName: string;
    triggerType: string;
    prompt: string;
    /** B-2：预设聚合数据块（非预设为空串），透传给发起层独立信封渲染。 */
    dataBlock?: string;
    agentId: number | null;
    deliveryText: string;
    eventKey: string | null;
    eventObjectId: number | null;
    eventObjectTypeName: string;
    /** 缺-B 修复：事件白名单字段透传（launch 渲染占位符替换的输入源）。 */
    eventFields?: Record<string, unknown>;
  }): void => {
    launchTriggerRun(
      {
        db: ctx.db,
        clock: ctx.clock,
        audit: ctx.audit,
        warn: ctx.warn,
        readAiConfig: ctx.readAiConfig,
        runner: ctx.workbenchRunner,
        // 缺-C 修复：终态通知缝必须转发（此前漏传导致触发器链投递完全断路）。
        notify: ctx.notify,
        // m2：启动收敛未完成不发起（与会话链同一失败关闭语义）。
        convergenceDirty: () => Boolean(ctx.services?.aiWorkbench?.isConvergenceDirty?.()),
        agentIdFor: agentIdOf(ctx),
      },
      {
        triggerId: input.triggerId,
        triggerName: input.triggerName,
        triggerType: input.triggerType,
        promptTemplate: input.prompt,
        dataBlock: input.dataBlock,
        agentId: input.agentId,
        deliveryText: input.deliveryText,
        eventKey: input.eventKey,
        eventObjectId: input.eventObjectId,
        eventObjectTypeName: input.eventObjectTypeName,
        eventFields: input.eventFields,
      },
    )
      .then((run) => (run === undefined ? null : run))
      .catch((err: unknown) => {
        ctx.warn('触发器发起链路异常（已隔离）', {
          triggerId: input.triggerId,
          name: err instanceof Error ? err.name : 'Error',
        });
        return null;
      });
  };
}

/** b6a tasks.ts 的最小依赖缝（tasks 展开注入，避免 tasks.ts 直接构造对象字面量）。 */
export interface TriggerSchedulerTaskDeps {
  db: PlatformDatabase;
  clock: () => number;
  warn: (message: string, fields?: Record<string, unknown>) => void;
  /**
   * 审计写入器（B-1 终审返工：生产装配必须注入 ctx.services.auditWriter；
   * 未注入时告警降级为不写——fired / 存量处置汇总审计在真实装配下必须落库）。
   */
  audit?: { write(entry: Record<string, unknown>): unknown } | undefined;
  /** 服务面（m2：收敛状态读取；未注入 = 不检查）。 */
  services?: {
    aiWorkbench?: {
      isConvergenceDirty?: () => boolean;
    };
  } | null;
  /** 多轮执行缝（返工四-1）：服务端口 runTriggerDiagnostic（AI 配置在闸门 fail-closed）。 */
  workbenchRunner?: (input: {
    runId: number;
    agentId: number;
    model: string;
    renderedPrompt: string;
    release: () => void;
  }) => Promise<{
    status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
    summary: string;
    rounds: number;
    toolCalls: number;
  }>;
  /** 全局 AI 配置读取点（闸门用；服务端口缝）。 */
  readAiConfig?: () => { baseUrl: string; model: string; apiKey: string };
  trackTimer: (name: string, timer: NodeJS.Timeout) => unknown;
  /** 运行终态通知缝（AC-10，组合根注入 deliverTriggerNotification）；未注入 = 不投递。 */
  notify?: (input: TriggerNotifyInput) => void;
  /** 产出摘要投递缝（组合根注入 deliverTriggerOnce）；未注入 = 渠道记失败。 */
  deliverOutputToChannel?: OutputEngineDeps['deliverToChannel'];
  /** 环境变量强制关（T-R-05）：任务层由 ctx.env 派生传入（本模块不直接读环境变量）。 */
  enabledByEnv?: boolean;
}

/** tasks.ts 注册块：start/stop 一对入口（展开进 tasks 返回对象）。 */
export function triggerSchedulerTasks(deps: TriggerSchedulerTaskDeps): {
  startAiTriggerScheduler: () => TriggerSchedulerHandle;
  stopAiTriggerScheduler: () => void;
} {
  return {
    startAiTriggerScheduler: () => startAiTriggerSchedulerTask(deps),
    stopAiTriggerScheduler: () => stopAiTriggerSchedulerTask(),
  };
}

let taskHandle: TriggerSchedulerHandle | null = null;

/** BACKGROUND_TASK_NAMES「startAiTriggerScheduler」的注册实现。 */
export function startAiTriggerSchedulerTask(
  deps: TriggerSchedulerTaskDeps,
): TriggerSchedulerHandle {
  const timer = (name: string, ms: number, run: () => void): NodeJS.Timeout => {
    const t = setInterval(run, ms);
    t.unref?.();
    deps.trackTimer(name, t);
    return t;
  };
  if (!deps.audit) {
    deps.warn('触发器审计写入器未装配（fired / 处置汇总审计将不落库）', {
      task: 'ai-trigger-scheduler',
    });
  }
  taskHandle = startTriggerScheduler({
    db: deps.db,
    clock: deps.clock,
    warn: deps.warn,
    audit: deps.audit,
    // 组合根装配缺省 fail-closed：缝缺失时 launch 以 failed 收尾（不静默按成功处理）。
    workbenchRunner:
      deps.workbenchRunner ??
      (async () => ({ status: 'failed' as const, summary: '', rounds: 0, toolCalls: 0 })),
    readAiConfig: deps.readAiConfig ?? (() => ({ baseUrl: '', model: '', apiKey: '' })),
    notify: deps.notify,
    deliverOutputToChannel: deps.deliverOutputToChannel,
    services: deps.services,
    enabledByEnv: deps.enabledByEnv,
    timer,
  });
  return taskHandle;
}

/** BACKGROUND_TASK_NAMES「stopAiTriggerScheduler」的停止实现。 */
export function stopAiTriggerSchedulerTask(): void {
  taskHandle?.stop();
  taskHandle = null;
}

/**
 * 生产装配工厂（B-1 终审返工：审计写入器必须注入——fired / 存量处置汇总审计落库；
 * 装在本文件避免 tasks.ts 导入环，ctx 只用结构子集）。tasks.ts 端口一行调用。
 */
export function triggerSchedulerTasksOf(
  ctx: Pick<TaskContext, 'db' | 'clock' | 'log' | 'env'> & {
    services?: {
      auditWriter?: { write?: (entry: Record<string, unknown>) => unknown };
      aiWorkbench?: { isConvergenceDirty?: () => boolean };
    } | null;
    trackTimer?: (name: string, timer: NodeJS.Timeout) => void;
  },
): ReturnType<typeof triggerSchedulerTasks> {
  return triggerSchedulerTasks({
    db: ctx.db,
    clock: ctx.clock,
    warn: ctx.log.warn,
    // B-1：auditWriter.write 可选 → 规范化为必填形状；未装配时任务启动告警（deps 层）。
    audit: ctx.services?.auditWriter?.write
      ? { write: (entry: Record<string, unknown>) => ctx.services?.auditWriter?.write?.(entry) }
      : undefined,
    // m2：收敛状态经服务端口读取（aiWorkbench.isConvergenceDirty）。
    services: ctx.services,
    // 定时器登记缝（终审返工五修复：空实现会让调度器 interval 不受 stopAll 清理）。
    trackTimer: ctx.trackTimer ?? (() => undefined),
    workbenchRunner: triggerRunnerSeam(ctx as TaskContext),
    readAiConfig: triggerReadAiConfigSeam(ctx as TaskContext),
    notify: triggerNotifySeam(ctx as TaskContext),
    deliverOutputToChannel: outputDeliverSeam(ctx as TaskContext),
    enabledByEnv: String(ctx.env.SUB_DECK_TRIGGER_SCHEDULER ?? '') !== '0',
  });
}
