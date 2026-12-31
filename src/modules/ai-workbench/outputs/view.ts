/*
 * 产出只读投影（Phase 3 批次 1，端点 19/20）：
 * - 显式字段白名单，契约 additionalProperties:false；
 * - 列表不带正文与配置（不含 definition / delivery / content / 渠道名称）——列表带正文会
 *   使响应体积随行数增长并扩大暴露面；详情带全（含 definition / delivery / 渠道名称 / content）；
 * - 渠道名称服务端派生（与触发器同一清洗：剥控制字符、限长 40、渠道被删显示「编号 N 渠道」）；
 * - 关联事件派生显示（`sourceEventLabel`：未配置为 null；悬空显示「关联事件不存在」；
 *   存在显示「关联事件存在」——不返回事件标题/内容等正文）；
 * - 可读计划说明：报表订阅复用 cron 描述（describeCronSchedule；无法描述时 null），其他类型 null；
 * - 排序：编号倒序；lastGeneratedAt 可空（最近生成时间）；任何响应不回传凭据或渠道地址。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { describeCronSchedule } from '../triggers/cron-describe.js';
import { deliveryChannelNames } from '../triggers/view.js';
import { OUTPUT_NUMERIC_ID_MAX } from './constants.js';
import { getOutputRow, listOutputRows, type OutputRow } from './store.js';

export interface OutputListItemView {
  id: number;
  title: string;
  type: string;
  schedule: string | null;
  enabled: boolean;
  lastGeneratedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** 可读计划说明（报表订阅 = cron 描述；其他类型 null）。 */
  scheduleDescription: string | null;
}

export interface OutputDetailView extends OutputListItemView {
  definition: unknown;
  delivery: unknown;
  /** 投递渠道名称列表（服务端派生封闭字段；渠道被删显示「编号 N 渠道」）。 */
  channelNames: string[];
  /** 最近一次生成物正文（报表全文 / 复盘取证草稿；未生成为 null）。 */
  content: string | null;
  /** 关联状态页事件的派生显示（仅复盘配置了 sourceEventId 时非空；悬空为「关联事件不存在」）。 */
  sourceEventLabel: string | null;
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

function scheduleDescriptionOf(row: OutputRow): string | null {
  if (row.type === 'report' && row.schedule) return describeCronSchedule(row.schedule);
  return null;
}

function listViewOf(row: OutputRow): OutputListItemView {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    schedule: row.schedule,
    enabled: row.enabled === 1,
    lastGeneratedAt: row.last_generated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    scheduleDescription: scheduleDescriptionOf(row),
  };
}

function sourceEventLabelOf(db: PlatformDatabase, row: OutputRow): string | null {
  const definition = parseJsonText(row.definition);
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return null;
  const id = (definition as Record<string, unknown>).sourceEventId;
  // t1：与引擎 / 契约 {id} 同口径（安全整数、≥ 1、≤ 12 位）；越界值按未关联处理。
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > OUTPUT_NUMERIC_ID_MAX) {
    return null;
  }
  const exists = db.prepare('SELECT 1 FROM status_page_events WHERE id = ?').get(id);
  return exists ? '关联事件存在' : '关联事件不存在';
}

function detailViewOf(db: PlatformDatabase, row: OutputRow): OutputDetailView {
  return {
    ...listViewOf(row),
    definition: parseJsonText(row.definition),
    delivery: parseJsonText(row.delivery),
    channelNames: deliveryChannelNames(db, row.delivery),
    content: row.content ?? null,
    sourceEventLabel: sourceEventLabelOf(db, row),
  };
}

/** 产出列表（全部行、编号倒序、不分页）。 */
export function listOutputViews(db: PlatformDatabase): OutputListItemView[] {
  return listOutputRows(db).map(listViewOf);
}

/** 产出详情（不存在返回 undefined → 路由 404）。 */
export function getOutputDetailView(
  db: PlatformDatabase,
  id: number,
): OutputDetailView | undefined {
  const row = getOutputRow(db, id);
  return row ? detailViewOf(db, row) : undefined;
}
