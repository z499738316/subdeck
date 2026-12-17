import type { B4MaintenanceWindowView, B4StatusEventView } from '@/lib/contracts/generated';
import type { StatusChipTone } from '@/components/common/status-chip';
import type { MonitorItem } from '../monitor-types';

/** 事件与维护窗口的展示/校验模型（02-ui §2.4）。 */

export type EventStatus = B4StatusEventView['status'];
export type MaintenanceScope = B4MaintenanceWindowView['scopeType'];

export const EVENT_STATUSES: readonly EventStatus[] = [
  'investigating',
  'identified',
  'monitoring',
  'resolved',
];

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  investigating: '调查中',
  identified: '已定位',
  monitoring: '监控中',
  resolved: '已恢复',
};

const EVENT_STATUS_TONE: Record<EventStatus, StatusChipTone> = {
  investigating: 'danger',
  identified: 'info',
  monitoring: 'warn',
  resolved: 'success',
};

export function eventStatusLabel(status: EventStatus): string {
  return EVENT_STATUS_LABELS[status] || '调查中';
}

export function eventStatusTone(status: EventStatus): StatusChipTone {
  return EVENT_STATUS_TONE[status] || 'neutral';
}

const EVENT_RANK: Record<EventStatus, number> = {
  investigating: 0,
  identified: 1,
  monitoring: 2,
  resolved: 3,
};

export function eventNextOptions(current: EventStatus): EventStatus[] {
  if (current === 'resolved') return [];
  const rank = EVENT_RANK[current];
  return EVENT_STATUSES.filter((status) => EVENT_RANK[status] >= rank);
}

export function maintenanceStatusLabel(status: B4MaintenanceWindowView['status']): string {
  if (status === 'active') return '进行中';
  if (status === 'upcoming') return '即将开始';
  return '已结束';
}

export function maintenanceStatusTone(status: B4MaintenanceWindowView['status']): StatusChipTone {
  if (status === 'active') return 'info';
  if (status === 'upcoming') return 'warn';
  return 'neutral';
}

export function scopeText(
  scopeType: MaintenanceScope,
  monitorIds: number[],
  group: string,
): string {
  if (scopeType === 'all') return '全部服务';
  if (scopeType === 'group') return `分组「${group}」`;
  return `${monitorIds.length} 个服务`;
}

export function groupEvents(events: B4StatusEventView[]): {
  active: B4StatusEventView[];
  resolved: B4StatusEventView[];
} {
  return {
    active: events.filter((event) => event.status !== 'resolved'),
    resolved: events.filter((event) => event.status === 'resolved'),
  };
}

export function groupWindows(windows: B4MaintenanceWindowView[]): {
  active: B4MaintenanceWindowView[];
  upcoming: B4MaintenanceWindowView[];
  ended: B4MaintenanceWindowView[];
} {
  return {
    active: windows.filter((item) => item.status === 'active'),
    upcoming: windows.filter((item) => item.status === 'upcoming'),
    ended: windows.filter((item) => item.status === 'ended'),
  };
}

// eslint-disable-next-line no-control-regex -- 标题拒绝控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS.test(value);
}

export function validateEventTitle(title: string): string | null {
  const value = title.trim();
  if (!value) return '标题不能为空';
  if ([...value].length > 80) return '标题最多 80 个字符';
  if (hasControlChars(value)) return '标题不能包含控制字符';
  return null;
}

export function validateEventNote(note: string): string | null {
  return [...note].length > 500 ? '说明最多 500 个字符' : null;
}

export function validateMaintenanceTitle(title: string): string | null {
  const value = title.trim();
  if (!value) return '标题不能为空';
  if ([...value].length > 80) return '标题最多 80 个字符';
  if (hasControlChars(value)) return '标题不能包含控制字符';
  return null;
}

export interface ScopeDraft {
  scopeType: MaintenanceScope;
  scopeMonitorIds: number[];
  scopeGroup: string;
}

export interface ScopePreparation {
  scope: ScopeDraft;
  missingCount: number;
  retainedCount: number;
  /** 编辑态原保存即为已不可用的空 monitors 范围（全部关联监控删除后已保存）。 */
  persistedUnavailable: boolean;
}

/**
 * 编辑态范围准备（02-ui §2.5）：以当前监控列表为准剔除已删除监控 ID，
 * 并统计原关联中的缺失数量；非指定服务范围不涉及缺失统计。
 */
export function prepareScope(
  original: ScopeDraft,
  monitors: readonly Pick<MonitorItem, 'id'>[],
): ScopePreparation {
  if (original.scopeType !== 'monitors') {
    return {
      scope: { ...original, scopeMonitorIds: [...original.scopeMonitorIds] },
      missingCount: 0,
      retainedCount: 0,
      persistedUnavailable: false,
    };
  }
  const existing = new Set(monitors.map((monitor) => monitor.id));
  const originalIds = [...new Set(original.scopeMonitorIds)];
  if (originalIds.length === 0) {
    return {
      scope: { ...original, scopeMonitorIds: [] },
      missingCount: 0,
      retainedCount: 0,
      persistedUnavailable: true,
    };
  }
  const retained = originalIds.filter((id) => existing.has(id));
  return {
    scope: { ...original, scopeMonitorIds: retained },
    missingCount: originalIds.filter((id) => !existing.has(id)).length,
    retainedCount: retained.length,
    persistedUnavailable: false,
  };
}

/** 提交范围只保留当前仍存在的监控 ID。 */
export function existingMonitorIds(
  ids: readonly number[],
  monitors: readonly Pick<MonitorItem, 'id'>[],
): number[] {
  const existing = new Set(monitors.map((monitor) => monitor.id));
  return [...new Set(ids)].filter((id) => existing.has(id));
}

export interface ScopeValidationOptions {
  /** 编辑态原关联监控全部缺失且用户未改范围时，允许空范围提交其他字段。 */
  allowEmptyDeleted?: boolean;
  /** 当前分组列表；提供时校验分组仍存在。 */
  groups?: readonly string[];
}

export function scopeError(scope: ScopeDraft, options: ScopeValidationOptions = {}): string | null {
  if (scope.scopeType === 'monitors') {
    if (scope.scopeMonitorIds.length === 0 && !options.allowEmptyDeleted) {
      return '请选择至少一个服务';
    }
    return null;
  }
  if (scope.scopeType === 'group') {
    if (!scope.scopeGroup) return '请选择分组';
    if (options.groups && !options.groups.includes(scope.scopeGroup)) {
      return '分组不存在，请重新选择';
    }
  }
  return null;
}

export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** datetime-local 本地时间 → 带显式偏移的 ISO（服务端只接受带 Z/偏移）。 */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export function validateWindowDraft(
  draft: { title: string; startsAt: string; endsAt: string; note: string },
  nowMs = Date.now(),
): { title?: string; startsAt?: string; endsAt?: string; note?: string } {
  const errors: { title?: string; startsAt?: string; endsAt?: string; note?: string } = {};
  const title = validateMaintenanceTitle(draft.title);
  if (title) errors.title = title;
  const starts = fromLocalInput(draft.startsAt);
  const ends = fromLocalInput(draft.endsAt);
  if (!starts) errors.startsAt = '开始时间不合法';
  if (!ends) errors.endsAt = '结束时间不合法';
  if (starts && ends) {
    const startMs = Date.parse(starts);
    const endMs = Date.parse(ends);
    if (endMs <= startMs) errors.endsAt = '结束时间需晚于开始时间';
    else if (endMs <= nowMs) errors.endsAt = '结束时间需晚于当前时间';
    else if (endMs - startMs > 30 * 86_400_000) errors.endsAt = '单次维护最长 30 天';
  }
  if ([...draft.note].length > 200) errors.note = '备注最多 200 个字符';
  return errors;
}

export function eventScopeFor(event: B4StatusEventView): ScopeDraft {
  return {
    scopeType: event.scopeType,
    scopeMonitorIds: event.scopeMonitorIds,
    scopeGroup: event.scopeGroup,
  };
}

export function windowScopeFor(window: B4MaintenanceWindowView): ScopeDraft {
  return {
    scopeType: window.scopeType,
    scopeMonitorIds: window.scopeMonitorIds,
    scopeGroup: window.scopeGroup,
  };
}

export function monitorOptionLabel(monitor: MonitorItem): string {
  return monitor.group ? `${monitor.name} · ${monitor.group}` : monitor.name;
}
