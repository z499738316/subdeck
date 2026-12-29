/*
 * 触发器调度任务服务缝（终审返工拆分自 tasks-trigger-scheduler.ts 守 400 行上限）：
 * runner / AI 配置 / 通知三缝供 tasks.ts 生产装配使用；b6a 不解密设置、不触达运行时内部。
 */
// B-3：值班总结专用投递缝的生产装配点——side-effect import 触发 digest-notify 模块
// 加载，其 setDigestDeliverSeam 注入 notify 的预设分流实现（不装配则预设 completed
// 通知 fail-open 到通用「AI 自动值班」路径，R16 四段结构不生效）。
import '../ai-workbench/triggers/digest-notify.js';
import type { TaskContext } from './tasks.js';
import {
  deliverTriggerNotification,
  notifyRecordsInsert,
  type TriggerNotifyInput,
} from '../ai-workbench/triggers/notify.js';

export function triggerRunnerSeam(ctx: TaskContext):
  | ((input: {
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
    }>)
  | undefined {
  const wb = ctx.services?.aiWorkbench;
  if (!wb || typeof wb.runTriggerDiagnostic !== 'function') return undefined;
  return (input) => wb.runTriggerDiagnostic!(input);
}

export function triggerReadAiConfigSeam(
  ctx: TaskContext,
): () => { baseUrl: string; model: string; apiKey: string } {
  const settings = ctx.services?.settingsService as
    { readAiConfig?: () => unknown } | null | undefined;
  return () => {
    try {
      const raw = settings?.readAiConfig?.() as
        { baseUrl?: unknown; model?: unknown; apiKey?: unknown } | undefined;
      return {
        baseUrl: String(raw?.baseUrl ?? ''),
        model: String(raw?.model ?? ''),
        apiKey: String(raw?.apiKey ?? ''),
      };
    } catch {
      return { baseUrl: '', model: '', apiKey: '' };
    }
  };
}

export function triggerNotifySeam(
  ctx: TaskContext,
): ((input: TriggerNotifyInput) => void) | undefined {
  const notifier = ctx.services?.notificationDelivery as
    | {
        deliverTriggerOnce?: (input: {
          channelId: number;
          title: string;
          body: string;
          eventType: string;
          dedupeKey: string;
        }) => Promise<{ ok: boolean; retryable: boolean; errorKind: string }>;
      }
    | null
    | undefined;
  if (!notifier || typeof notifier.deliverTriggerOnce !== 'function') return undefined;
  const notifyDeps = {
    db: ctx.db,
    clock: ctx.clock,
    deliverToChannel: (seam: {
      channelId: number;
      title: string;
      body: string;
      eventType: string;
      dedupeKey: string;
    }) => notifier.deliverTriggerOnce!(seam),
    warn: ctx.log.warn,
    // 批次 3：digest-notify 专用投递复用同一 insertRecord（notify 导出记录写入口）。
    records: {
      insertRecord: (
        db: Parameters<typeof notifyRecordsInsert>[0],
        record: Record<string, unknown>,
      ) => notifyRecordsInsert(db, record),
    },
  };
  return (input: TriggerNotifyInput) => {
    // B-2：异步投递异常必须兜底（void + 无 catch = unhandledRejection 进程退出风险）。
    deliverTriggerNotification(notifyDeps, input).catch((err: unknown) => {
      ctx.log.warn('触发器通知投递链路异常（已隔离）', {
        runId: input.runId,
        name: err instanceof Error ? err.name : 'Error',
      });
    });
  };
}

/** 产出摘要定向投递缝（Phase 3 批 2）：复用既有 deliverTriggerOnce 单次尝试（内部渠道解密）。 */
export function outputDeliverSeam(
  ctx: TaskContext,
):
  | ((input: {
      channelId: number;
      title: string;
      body: string;
      eventType: string;
      dedupeKey: string;
    }) => Promise<{ ok: boolean; retryable: boolean; errorKind: string }>)
  | undefined {
  const notifier = ctx.services?.notificationDelivery as
    | {
        deliverTriggerOnce?: (input: {
          channelId: number;
          title: string;
          body: string;
          eventType: string;
          dedupeKey: string;
        }) => Promise<{ ok: boolean; retryable: boolean; errorKind: string }>;
      }
    | null
    | undefined;
  if (!notifier || typeof notifier.deliverTriggerOnce !== 'function') return undefined;
  return (input) => notifier.deliverTriggerOnce!(input);
}
