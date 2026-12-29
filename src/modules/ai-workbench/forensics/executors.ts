/*
 * 7 个取证 / 诊断工具执行器与共享只读入口（Phase 3 批次 2，R17 / R18 / R20 / AC-09）：
 * - HTTP 路由与工具分发共用同一只读函数 + 同一白名单投影与敏感复扫（HTTP 响应不比工具更宽）；
 * - 入参封闭（对象类型枚举、正整数编号、range 枚举、订阅标识 sub_<40hex>），
 *   不接受任意起止时间戳、查询 / 表达式 / 脚本键；
 * - 纯读本地库、零出站、不写库、不触发巡检 / 测试 / 拉取 / 同步。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { rangeWindowOf, type ReadingsRange } from '../outputs/windows.js';
import { FINISH_FORENSICS } from './finish.js';
import { FORENSICS_TEMPLATES } from './templates.js';
import { runDiagnoseCore } from './diagnose.js';
import { getAccessErrors, getSubscriptionChecks } from './queries-access.js';
import { getAiFailureTimeline, getMcpCheckStatus } from './queries.js';
import { getObjectHistory } from './queries-object.js';
import { getStatusEvent } from './queries-status-event.js';
import { ToolDispatchError } from '../tools/types.js';
import { throwIfAborted } from '../tools/support.js';
import { validateArgs } from '../tools/validate.js';
import { TOOL_INPUT_SCHEMAS, type ToolName } from '../tools/schemas.js';
import { finishForensicsResult } from './finish.js';
import type { ToolExecutor, ExecutorMap } from '../tools/executors-data.js';

import { FORENSICS_TOOL_NAMES, type ForensicsToolName } from './tool-names.js';
export { FORENSICS_TOOL_NAMES };
export type { ForensicsToolName };

const RANGES: readonly string[] = ['1h', '24h', '7d', '30d'];

function rangeOf(value: unknown, fallback: ReadingsRange = '24h'): ReadingsRange {
  return typeof value === 'string' && RANGES.includes(value) ? (value as ReadingsRange) : fallback;
}

function validateObjectArgs(args: Record<string, unknown>, requireObject: boolean): void {
  const objectType = args.objectType;
  const objectId = args.objectId;
  const subscriptionId = args.subscriptionId;
  if (requireObject && typeof objectType !== 'string') {
    throw new ToolDispatchError('invalid_args', '缺少必填参数 objectType');
  }
  if (objectType === undefined) {
    if (objectId !== undefined || subscriptionId !== undefined) {
      throw new ToolDispatchError('invalid_args', '提供编号时须同时提供 objectType');
    }
    return;
  }
  if (objectType === 'subscription') {
    if (typeof subscriptionId !== 'string' || subscriptionId === '') {
      throw new ToolDispatchError('invalid_args', '订阅对象须提供 subscriptionId');
    }
    if (objectId !== undefined) {
      throw new ToolDispatchError('invalid_args', '订阅对象不使用 objectId');
    }
    return;
  }
  if (typeof objectId !== 'number') {
    throw new ToolDispatchError('invalid_args', '该对象类型须提供 objectId');
  }
  if (subscriptionId !== undefined) {
    throw new ToolDispatchError('invalid_args', 'subscriptionId 仅用于订阅对象');
  }
}

/** 只读原始结果（未投影）——HTTP 与工具执行器共用的唯一数据入口。 */
export function computeForensicsRaw(
  db: PlatformDatabase,
  toolName: ForensicsToolName,
  args: Record<string, unknown>,
  now: number,
): unknown {
  if (toolName === 'diagnose_issue') {
    validateObjectArgs(args, false);
    const range = rangeOf(args.range);
    const { fromMs, toMs } = rangeWindowOf(range, now);
    return runDiagnoseCore(db, {
      rangeLabel: range,
      fromMs,
      toMs,
      ...(typeof args.objectType === 'string' ? { objectType: args.objectType } : {}),
      ...(typeof args.objectId === 'number' ? { objectId: args.objectId } : {}),
      ...(typeof args.subscriptionId === 'string' ? { subscriptionId: args.subscriptionId } : {}),
      ...(typeof args.hint === 'string' ? { hint: args.hint } : {}),
    });
  }
  if (toolName === 'get_access_errors') return getAccessErrors(db, args, now);
  if (toolName === 'get_subscription_checks') return getSubscriptionChecks(db, args, now);
  if (toolName === 'get_ai_failure_timeline') return getAiFailureTimeline(db, args, now);
  if (toolName === 'get_mcp_check_status') return getMcpCheckStatus(db, args);
  if (toolName === 'get_object_history') {
    validateObjectArgs(args, true);
    return getObjectHistory(db, args, now);
  }
  if (toolName === 'get_status_event') return getStatusEvent(db, args);
  throw new ToolDispatchError('unknown_tool', '工具未注册');
}

/** 打开 schema 校验 + 白名单投影 + 复扫（HTTP 与直接调用共用；与分发器同口径）。 */
export function runForensicsRead(
  db: PlatformDatabase,
  toolName: ForensicsToolName,
  rawArgs: Record<string, unknown>,
  now = Date.now(),
): Record<string, unknown> {
  const args = validateArgs(TOOL_INPUT_SCHEMAS[toolName as ToolName], rawArgs);
  const raw = computeForensicsRaw(db, toolName, args, now);
  return finishForensicsResult(toolName, raw);
}

/** 仅原始投影（供工具分发器统一 finishToolResult 复用；不重复复扫）。 */
export function createForensicsExecutors(db: PlatformDatabase, clock: () => number): ExecutorMap {
  const wrap =
    (toolName: ForensicsToolName): ToolExecutor =>
    (args, signal) => {
      throwIfAborted(signal);
      return computeForensicsRaw(db, toolName, args, clock());
    };
  const executors: Partial<Record<ToolName, ToolExecutor>> = {};
  for (const toolName of FORENSICS_TOOL_NAMES) executors[toolName as ToolName] = wrap(toolName);
  return executors;
}

export { FORENSICS_TEMPLATES, FINISH_FORENSICS };
