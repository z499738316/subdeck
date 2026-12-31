/*
 * 运行中状态（内存）与事件发射（Phase 1 批次 2）：
 * - 计数只存内存（LiveRun），终态落 budget_usage；不读模型输出 / 工具结果里的任何「预算」字段（T5-01-5）；
 * - emit 是事件落库 + 实时推送的唯一路径：序号运行内从 1 起连续，写入即脱敏，
 *   推送的帧与回放的帧由同一 payload 格式化（T6-06）。
 */
import type { BudgetSnapshot, EventType } from './constants.js';
import type { RuntimeContext } from './types.js';
import { appendRunEvent, type RunEventRow } from './store.js';
import { formatEventFrame } from './event-bus.js';
import { safeShapeKey } from '../../../shared/external-mcp/text.js';

export interface LiveRun {
  runId: number;
  conversationId: number;
  agentId: number;
  model: string;
  startedBy: string;
  controller: AbortController;
  release: () => void;
  seq: number;
  /** 截至当前时刻的助手叙述文本（部分结果）。 */
  partial: string;
  rounds: number;
  toolCalls: number;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  usageEstimated: boolean;
  budget: BudgetSnapshot;
  startedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  finished: boolean;
  /** 同工具连续失败计数（成功即清零）。 */
  failures: Map<string, number>;
  relatedObjects: Set<string>;
  checksOk: number;
  /**
   * 角色来源（批次 3，澄清记录 c）：事件与审计如实写入——会话链恒 specified；
   * 触发器链按是否配置固定角色（launch 解析）传入。
   */
  agentReason: 'specified' | 'auto';
}

/** 事件发射单点：序号 +1 → 脱敏落库（失败抛错 = 复扫失败关闭）→ 实时推送。 */
export function emit(
  ctx: RuntimeContext,
  live: LiveRun,
  type: EventType,
  payload: unknown,
): { seq: number; row: RunEventRow } {
  live.seq += 1;
  const now = ctx.now();
  const { payload: serialized } = appendRunEvent(ctx.db, live.runId, live.seq, type, payload, now);
  const row: RunEventRow = { seq: live.seq, type, payload: serialized, createdAt: now };
  ctx.bus.publish(live.runId, formatEventFrame(row));
  return { seq: live.seq, row };
}

/** 工具参数摘要：只回显短标量（字母数字等安全字符），其余以「[已隐藏]」占位（不回显原文）。 */
export function summarizeArgs(args: unknown): Record<string, unknown> | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>).slice(0, 12)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{0,64}$/.test(value)) out[key] = value;
    else out[key] = '[已隐藏]';
  }
  return out;
}

/** 结果形状摘要（一行）：只记键名与条数，不记值；外部路径键名清洗/限长/跳不安全键（Q-08）。 */
export function summarizeShape(
  value: unknown,
  options: { external?: boolean } = {},
): Record<string, unknown> {
  if (Array.isArray(value)) return { shape: 'array', items: value.length };
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    let fields: string[];
    if (options.external === true) {
      fields = [];
      for (const key of keys) {
        const safe = safeShapeKey(key);
        if (safe === null) continue;
        fields.push(safe);
        if (fields.length >= 12) break;
      }
    } else {
      fields = keys.slice(0, 12);
    }
    const items = (value as Record<string, unknown>).data;
    return {
      shape: 'object',
      fields,
      ...(Array.isArray(items) ? { items: items.length } : {}),
    };
  }
  return { shape: typeof value };
}
