/*
 * 混沌自检共享入口（Phase 4 批 3）：3 个只读工具统一校验 + 执行 + 白名单投影 + 敏感复扫。
 * HTTP 路由与工具分发共用同一函数链（HTTP 响应不比工具结果更宽）。
 * 端口默认工厂由组合根装配；测试可替换（不经请求头 / query / body / 环境变量）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { finishForensicsResult } from './finish.js';
import { validateArgs } from '../tools/validate.js';
import { throwIfAborted } from '../tools/support.js';
import { TOOL_INPUT_SCHEMAS, type ToolName } from '../tools/schemas.js';
import type { ChaosToolName } from './chaos-tool-names.js';
import type { ChaosDrillPorts } from './chaos-types.js';
import { createChaosSubscriptionSandbox } from './chaos-sandbox-subscription.js';
import { createChaosAiSandbox } from './chaos-sandbox-ai.js';
import { createChaosNotificationSandbox } from './chaos-sandbox-notification.js';
import { runSubscriptionDrill } from './chaos-drill-subscription.js';
import { runAiDrill } from './chaos-drill-ai.js';
import { runNotificationDrill } from './chaos-drill-notification.js';

/** 组合根默认端口：全部内置合成沙箱；budgetMs 仅测试进程可覆盖。 */
export function createChaosDrillPorts(): ChaosDrillPorts {
  return {
    budgetMs: null,
    subscriptionSandbox: createChaosSubscriptionSandbox,
    aiSandbox: createChaosAiSandbox,
    notificationSandbox: createChaosNotificationSandbox,
  };
}

export const EMPTY_CHAOS_DRILL_PORTS: ChaosDrillPorts = Object.freeze({
  budgetMs: null,
  subscriptionSandbox: null,
  aiSandbox: null,
  notificationSandbox: null,
});

export async function computeChaosDrillRaw(
  db: PlatformDatabase,
  toolName: ChaosToolName,
  args: Record<string, unknown>,
  now: () => number,
  ports: ChaosDrillPorts | null | undefined = EMPTY_CHAOS_DRILL_PORTS,
  signal: AbortSignal = new AbortController().signal,
): Promise<Record<string, unknown>> {
  throwIfAborted(signal);
  if (toolName === 'drill_subscription_fallback') {
    return runSubscriptionDrill(db, args, now, ports, signal);
  }
  if (toolName === 'drill_ai_failover') {
    return runAiDrill(db, args, now, ports, signal);
  }
  return runNotificationDrill(db, args, now, ports, signal);
}

export async function runChaosDrillRead(
  db: PlatformDatabase,
  toolName: ChaosToolName,
  rawArgs: Record<string, unknown>,
  now: () => number,
  ports: ChaosDrillPorts | null | undefined = EMPTY_CHAOS_DRILL_PORTS,
  signal: AbortSignal = new AbortController().signal,
): Promise<Record<string, unknown>> {
  const args = validateArgs(TOOL_INPUT_SCHEMAS[toolName as ToolName], rawArgs);
  const raw = await computeChaosDrillRaw(db, toolName, args, now, ports, signal);
  return finishForensicsResult(toolName, raw);
}
