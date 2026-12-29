/*
 * 产出启用闸门与引用存在性（Phase 3 批次 2，R14 / AC-02）：
 * - 创建 / 修改 / 启用三路径共用同一 `validateOutputBody` + 保真断言；
 * - 引用存在性：delivery.channelIds 每项须在 notification_channels 存在且启用（文案与触发器
 *   同句「投递渠道不存在或已停用（编号：N）」）；postmortem.sourceEventId 须在
 *   status_page_events 存在（「关联事件不存在（编号：N）」）；
 * - 启用闸门对库内整行重跑完整校验（标题 / 定义形状 / 时间表达式 / 投递与事件引用 / 保真）；
 *   停用路径不经过本函数。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { stableStringify } from '../proposals/audit.js';
import type { OutputRow } from './store.js';
import { outputTitleTaken } from './store.js';
import {
  assertOutputFidelity,
  outputDisplayName,
  validateOutputBody,
  type OutputValidationDeps,
} from './validate.js';
import type { OutputType } from './constants.js';

export interface DeliveryIds {
  channelIds: number[];
  deepLink?: boolean;
}

export function parseDeliveryIds(deliveryText: string | null | undefined): DeliveryIds {
  let parsed: unknown;
  try {
    parsed = JSON.parse(deliveryText || '{}');
  } catch {
    return { channelIds: [] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { channelIds: [] };
  const obj = parsed as { channelIds?: unknown; deepLink?: unknown };
  const channelIds = Array.isArray(obj.channelIds)
    ? obj.channelIds.filter((id): id is number => Number.isInteger(id) && Number(id) >= 1)
    : [];
  return { channelIds, ...(obj.deepLink === true ? { deepLink: true } : {}) };
}

export function outputChannelEnabled(db: PlatformDatabase, id: number): boolean {
  const row = db.prepare('SELECT enabled FROM notification_channels WHERE id = ?').get(id) as
    { enabled: unknown } | undefined;
  return Boolean(row) && Number(row?.enabled) === 1;
}

export function outputChannelExists(db: PlatformDatabase, id: number): boolean {
  const row = db.prepare('SELECT id FROM notification_channels WHERE id = ?').get(id) as
    { id: unknown } | undefined;
  return Boolean(row);
}

export function outputEventExists(db: PlatformDatabase, id: number): boolean {
  const row = db.prepare('SELECT id FROM status_page_events WHERE id = ?').get(id) as
    { id: unknown } | undefined;
  return Boolean(row);
}

/** 渠道存在性错误文案（与触发器 T-L-02 同句；存在但停用也命中）。 */
export function missingChannelIds(db: PlatformDatabase, channelIds: readonly number[]): number[] {
  return channelIds.filter((id) => !outputChannelEnabled(db, id));
}

export function channelMissingMessage(ids: readonly number[]): string {
  return `投递渠道不存在或已停用（编号：${ids.join('、')}）`;
}

export function outputValidationDepsOf(db: PlatformDatabase): OutputValidationDeps {
  return {
    titleTaken: (title: string, excludeId?: number) => outputTitleTaken(db, title, excludeId),
    channelEnabled: (id: number) => outputChannelEnabled(db, id),
    eventExists: (id: number) => outputEventExists(db, id),
  };
}

/** 库内整行 → 业务视图（与 domain-shared.rowToBusiness 同形，避免循环依赖）。 */
export function outputBusinessOfRow(row: OutputRow): Record<string, unknown> {
  const parse = (text: string): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return {};
    }
  };
  const value: Record<string, unknown> = {
    title: row.title,
    type: row.type,
    definition: parse(row.definition),
    delivery: parse(row.delivery),
  };
  if (row.schedule !== null) value.schedule = row.schedule;
  return value;
}

/**
 * 启用闸门（T-L-02 同款）：对库内整行重跑完整校验（标题 / 类型 / 定义形状 / 时间表达式 /
 * 投递与事件引用存在性 / 形状与长度）；任一不过返回错误清单并拒绝启用。
 */
export function outputGateErrors(db: PlatformDatabase, row: OutputRow): string[] {
  const business = outputBusinessOfRow(row);
  const rawBody = { ...business };
  delete rawBody.type;
  const result = validateOutputBody(business, outputValidationDepsOf(db), {
    mode: 'update',
    existingType: row.type as OutputType,
    existingId: row.id,
    rawBody,
  });
  if (!result.ok) return result.errors ?? ['校验未通过'];
  return assertOutputFidelity(business);
}

/** 启用后效果简述（dryRun 摘要与描述共用；不含批次语境；含渠道数）。 */
export function outputEffectText(
  type: string,
  delivery: unknown,
  channelNames?: readonly string[],
): string {
  if (type === 'report') {
    const parsed = (delivery ?? {}) as { channelIds?: unknown };
    const ids = Array.isArray(parsed.channelIds) ? parsed.channelIds : [];
    if (ids.length === 0) return '按时间表达式生成报表并保存（未配置投递渠道，不推送）';
    const names = channelNames && channelNames.length > 0 ? `（${channelNames.join('、')}）` : '';
    return `按时间表达式生成报表并投递到 ${ids.length} 个渠道${names}`;
  }
  if (type === 'postmortem') return '关联状态页事件恢复时生成取证草稿（不覆盖复盘正文）';
  return '提供受控指标键的只读读数（看板展示用）';
}

export { outputDisplayName };
export { stableStringify };
