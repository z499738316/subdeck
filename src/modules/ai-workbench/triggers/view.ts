/*
 * 触发器只读投影（Phase 2 批次 1，端点 17/18；T7-02）：
 * - 显式字段白名单，契约 additionalProperties:false；任何响应不回传 webhook_token
 *   及其派生值（哈希也不回传，AC-02-4 / T4-01）；
 * - 列表不带正文（prompt_template / filter / delivery / dedupe——取舍 3：列表不分页，
 *   带正文会使响应体积随行数增长并扩大暴露面），详情带全（AC-02-3：详情字段不少于列表）；
 * - last_fired_at 批次 2 起由仲裁真实写入（到点占位）；指定角色按名称回显（空 = 自动；角色被删后为空）；
 * - 排序：编号倒序（listTriggerRows 已按 id DESC）；类型枚举只含本批开放创建的两值。
 */
import { agentNameById } from './store.js';
import { listTriggerRows, getTriggerRow, type TriggerRow } from './store.js';
import { describeCronSchedule } from './cron-describe.js';
import { nextFireTime } from './cron-schedule.js';
import { eventDefOf } from './events.js';
import { digestPeriodOf } from './digest.js';
import { stripControlChars } from '../../../shared/version-redaction.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 触发器类型枚举（数据库 CHECK 只放行本批开放创建的两值）。 */
export const TRIGGER_VIEW_TYPES = ['cron', 'event'] as const;

export interface TriggerListItemView {
  id: number;
  name: string;
  type: string;
  schedule: string | null;
  eventKey: string | null;
  enabled: boolean;
  agentName: string | null;
  lastFiredAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** 可读触发说明（02-ui §16.2-4 服务端派生单一事实来源；缺失 null → 前端回退原式）。 */
  scheduleDescription: string | null;
  /** 下次触发时间点（定时且可解析；总开关关闭时前端不消费该值）。 */
  nextFireAt: number | null;
  /** 值班总结预设键（批次 3；普通触发器 null；前端预设徽标只消费该字段）。 */
  presetKey: string | null;
}

export interface TriggerDetailView extends TriggerListItemView {
  promptTemplate: string;
  filter: unknown;
  delivery: unknown;
  dedupe: unknown;
  /** 投递渠道名称列表（服务端派生封闭字段：只含名称、剥控制、限长；T-F-02(c)）。 */
  channelNames: string[];
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

/** 可读触发说明派生（定时 = cron 描述；事件 = 目录显示名；缺失 null）。 */
function scheduleDescriptionOf(row: TriggerRow): string | null {
  if (row.type === 'cron' && row.schedule) return describeCronSchedule(row.schedule);
  if (row.type === 'event' && row.event_key) return eventDefOf(row.event_key)?.displayName ?? null;
  return null;
}

/** 下次触发时间点（定时类；解析失败 null；校验过闸门的表达式再查库取行也安全）。 */
function nextFireAtOf(row: TriggerRow): number | null {
  if (row.type !== 'cron' || !row.schedule) return null;
  const next = nextFireTime(row.schedule);
  return next ? next.getTime() : null;
}

function listViewOf(db: PlatformDatabase, row: TriggerRow): TriggerListItemView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    schedule: row.schedule,
    eventKey: row.event_key,
    enabled: row.enabled === 1,
    agentName: agentNameById(db, row.agent_id),
    lastFiredAt: row.last_fired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    scheduleDescription: scheduleDescriptionOf(row),
    nextFireAt: nextFireAtOf(row),
    presetKey: digestPeriodOf(row.preset_key),
  };
}

/** 渠道名称服务端派生（单一清洗点：剥控制字符 + 限长 40；渠道被删 → 「编号 N 渠道」）。
 * 触发器与产出共用同一派生（delivery 只存渠道编号，名称由服务端按编号回读）。 */
export function deliveryChannelNames(db: PlatformDatabase, deliveryText: string): string[] {
  let parsed: { channelIds?: unknown };
  try {
    parsed = JSON.parse(deliveryText || '{}') as { channelIds?: unknown };
  } catch {
    return [];
  }
  const ids = Array.isArray(parsed.channelIds)
    ? parsed.channelIds.filter((id): id is number => Number.isInteger(id))
    : [];
  return ids.slice(0, 16).map((id) => {
    const ch = db.prepare('SELECT name FROM notification_channels WHERE id = ?').get(id) as
      { name: unknown } | undefined;
    const name = typeof ch?.name === 'string' ? ch.name : '';
    if (name === '') return `编号 ${id} 渠道`;
    return stripChannelName(name);
  });
}

function channelNamesOf(db: PlatformDatabase, row: TriggerRow): string[] {
  return deliveryChannelNames(db, row.delivery);
}

/** 渠道名清洗（T-F-02(c)：剥控制 + 限长；名称进文本与 title，不进 href/id）。 */
function stripChannelName(name: string): string {
  // m8 终审修复：改用共享 stripControlChars（Cc+Cf 全类别含零宽 / 双向 / 语言标签，
  // 单一不可见字符表）；限长 40 码点不变。
  const stripped = stripControlChars(name);
  return Array.from(stripped).slice(0, 40).join('');
}

function detailViewOf(db: PlatformDatabase, row: TriggerRow): TriggerDetailView {
  return {
    ...listViewOf(db, row),
    promptTemplate: row.prompt_template,
    filter: parseJsonText(row.filter),
    delivery: parseJsonText(row.delivery),
    dedupe: parseJsonText(row.dedupe),
    channelNames: channelNamesOf(db, row),
  };
}

/** 触发器列表（全部行、编号倒序、不分页）。 */
export function listTriggerViews(db: PlatformDatabase): TriggerListItemView[] {
  return listTriggerRows(db).map((row) => listViewOf(db, row));
}

/** 触发器详情（不存在返回 undefined → 路由 404）。 */
export function getTriggerDetailView(
  db: PlatformDatabase,
  id: number,
): TriggerDetailView | undefined {
  const row = getTriggerRow(db, id);
  return row ? detailViewOf(db, row) : undefined;
}
