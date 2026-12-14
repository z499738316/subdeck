/*
 * B6a 资源内容变更摘要通知（4.10.0，R-17）。
 *
 * 只在自动同步成功、内容变化、且此前已有成功同步基线时发送一次摘要；
 * 首次同步/内容相同/手动同步/失败/停用/合并/关闭自动更新都不发送。
 * 摘要只含：净化后的资源名、类型中文名、行/条目计数、时间；不含正文、URL、host、
 * 路径、query、token、slug、条目名、字段名/字段值（prep SEC-18）。
 * 冷却为全局设置 1–168 小时、默认 6 小时，按资源稳定键 resource:<id>；
 * 冷却按“尝试”计（投递失败不每 tick 重试）。
 */
import type { PlatformDatabase } from '../../types/db.js';
import type { DispatchFn } from './host-alert-dispatch.js';

export const RESOURCE_CHANGE_COOLDOWN_DEFAULT = 6;
export const RESOURCE_CHANGE_COOLDOWN_MIN = 1;
export const RESOURCE_CHANGE_COOLDOWN_MAX = 168;
export const RESOURCE_CHANGE_EVENT = 'resource_changed';
const NAME_MAX = 60;
// eslint-disable-next-line no-control-regex -- 通知展示剥离 C0 控制字符与 DEL
const CONTROL_PATTERN = /[\u0000-\u001f\u007f]/g;

const KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  rules: '规则',
  tvbox_json: 'TVBox 源',
  legado_book_source: '书源合集',
  opml: 'OPML',
  raw: '通用文件',
  ai_model: 'AI 模型',
});

export interface ChangeSummary {
  truncated?: unknown;
  addedLines?: unknown;
  removedLines?: unknown;
  added?: unknown;
  removed?: unknown;
  modified?: unknown;
}

interface ResourceRow {
  id?: unknown;
  name?: unknown;
  kind?: string;
  rule_type?: string;
}

export function resourceKindLabel(kind: string, ruleType?: string): string {
  if (kind === 'rules') {
    if (ruleType === 'replace') return '书源净化规则';
    if (ruleType === 'toc') return '书源目录规则';
    return '规则';
  }
  return KIND_LABELS[kind] || '资源';
}

export function sanitizeResourceName(value: unknown): string {
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || '未命名资源').slice(0, NAME_MAX);
}

/** 版本摘要 → 变化规模文案；只输出计数，不输出字段名/条目名。 */
export function formatChangeScale(summary: ChangeSummary | null | undefined, kind: string): string {
  if (kind === 'ai_model') return '配置已更新';
  if (!summary || typeof summary !== 'object') return '配置已更新';
  if (summary.truncated) return '内容大量变化';
  const parts = [];
  const added = Number(summary.addedLines);
  const removed = Number(summary.removedLines);
  if (Number.isFinite(added) || Number.isFinite(removed)) {
    parts.push(`+${Number(added) || 0} 行 / −${Number(removed) || 0} 行`);
  }
  const itemAdded = Number(summary.added);
  const itemRemoved = Number(summary.removed);
  const itemModified = Number(summary.modified);
  if (Number.isFinite(itemAdded) || Number.isFinite(itemRemoved) || Number.isFinite(itemModified)) {
    parts.push(
      `新增 ${Number(itemAdded) || 0} / 删除 ${Number(itemRemoved) || 0} / 修改 ${Number(itemModified) || 0}`,
    );
  }
  return parts.length ? parts.join('；') : '配置已更新';
}

export function formatLocalTime(ms: number): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

/** 构建摘要 payload；显式白名单字段，不传 row/summary 对象。 */
export function buildResourceChangedPayload({
  row,
  summary,
  nowMs,
}: {
  row: ResourceRow;
  summary?: ChangeSummary | null;
  nowMs: number;
}) {
  const name = sanitizeResourceName(row?.name);
  const kind = typeof row?.kind === 'string' ? row.kind : '';
  const kindLabel = resourceKindLabel(kind, row?.rule_type);
  return {
    eventType: RESOURCE_CHANGE_EVENT,
    eventKey: `resource-${Number(row?.id) || 0}`,
    objectName: name,
    title: `资源内容变更：${name}`,
    message: [
      `资源：${name}`,
      `类型：${kindLabel}`,
      `变化：${formatChangeScale(summary, kind)}`,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

export function readCooldownHours(db: PlatformDatabase): number {
  try {
    const row = db
      .prepare("SELECT value FROM settings WHERE key = 'resource_change_cooldown_hours'")
      .get();
    const value = Number.parseInt(String(row?.value ?? ''), 10);
    if (
      Number.isInteger(value) &&
      value >= RESOURCE_CHANGE_COOLDOWN_MIN &&
      value <= RESOURCE_CHANGE_COOLDOWN_MAX
    ) {
      return value;
    }
  } catch {
    /* 读取失败按默认冷却 */
  }
  return RESOURCE_CHANGE_COOLDOWN_DEFAULT;
}

export function withinCooldown(
  db: PlatformDatabase,
  resourceId: unknown,
  nowMs: number,
  cooldownHours: number,
): boolean {
  try {
    const row = db
      .prepare('SELECT last_notified_at FROM resource_change_notify_state WHERE resource_id = ?')
      .get(Number(resourceId));
    const last = Date.parse(String(row?.last_notified_at || ''));
    if (!Number.isFinite(last)) return false;
    return nowMs - last < cooldownHours * 3_600_000;
  } catch {
    return false;
  }
}

export function markChangeAttempt(db: PlatformDatabase, resourceId: unknown, nowMs: number): void {
  try {
    db.prepare(
      `INSERT INTO resource_change_notify_state (resource_id, last_notified_at)
       VALUES (?, ?)
       ON CONFLICT(resource_id) DO UPDATE SET last_notified_at = excluded.last_notified_at`,
    ).run(Number(resourceId), new Date(nowMs).toISOString());
  } catch {
    /* 冷却状态写入失败只影响去重精度 */
  }
}

interface SyncResultLike {
  changed?: unknown;
  version?: { summary?: ChangeSummary | null } | null;
}

/**
 * 自动同步成功后的通知判定；返回是否真的尝试派发（有订阅渠道）。
 * 只在调用方确认“自动路径 + 已有基线 + changed + 应用成功”后调用。
 */
export function maybeNotifyResourceChanged({
  db,
  dispatch,
  row,
  result,
  nowMs,
}: {
  db: PlatformDatabase;
  dispatch: DispatchFn | null | undefined;
  row: ResourceRow;
  result?: SyncResultLike | null;
  nowMs: number;
}): boolean {
  if (!dispatch || !result?.changed || !result?.version?.summary) return false;
  const cooldownHours = readCooldownHours(db);
  if (withinCooldown(db, row.id, nowMs, cooldownHours)) return false;
  const payload = buildResourceChangedPayload({
    row,
    summary: result.version.summary,
    nowMs,
  });
  const outcome = dispatch(payload);
  if (Number(outcome?.queued) > 0) {
    markChangeAttempt(db, row.id, nowMs);
    return true;
  }
  return false;
}
