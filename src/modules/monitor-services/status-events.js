/*
 * 状态页事件纯规则（4.10.0，R-16）。
 *
 * - 四态只向前：investigating → identified → monitoring → resolved；允许跳级；
 * - 同状态可追加说明（说明必填）；resolved 为终态，不可编辑/追加；
 * - 每个事件最多 50 条更新（含创建时的初始说明）；结束事件 = 置 resolved 并记恢复时间；
 * - 公开页只展示进行中事件 + 最近 30 天内已恢复事件（最多 20 条）；更早的事件
 *   管理端保留、公开页不展示。
 */
import { codePointLength, validateScope } from './maintenance.js';

export const STATUS_EVENT_STATUSES = Object.freeze([
  'investigating',
  'identified',
  'monitoring',
  'resolved',
]);
export const STATUS_EVENT_LABELS = Object.freeze({
  investigating: '调查中',
  identified: '已定位',
  monitoring: '监控中',
  resolved: '已恢复',
});
export const STATUS_EVENT_RANK = Object.freeze({
  investigating: 0,
  identified: 1,
  monitoring: 2,
  resolved: 3,
});
export const MAX_EVENT_TITLE_CHARS = 80;
export const MAX_EVENT_NOTE_CHARS = 500;
export const MAX_EVENT_UPDATES = 50;
export const PUBLIC_EVENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const PUBLIC_EVENT_LIMIT = 20;

// eslint-disable-next-line no-control-regex -- 标题拒绝控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function eventStatusLabel(status) {
  return STATUS_EVENT_LABELS[status] || '调查中';
}

export function isEventStatus(value) {
  return STATUS_EVENT_STATUSES.includes(value);
}

export function canTransition(from, to) {
  if (!isEventStatus(from) || !isEventStatus(to)) return false;
  if (from === 'resolved') return false;
  return STATUS_EVENT_RANK[to] >= STATUS_EVENT_RANK[from];
}

/** 校验事件创建/编辑输入；partial=true 用于编辑标题/范围。 */
export function validateEventInput(input = {}, { monitorIds, groups, partial = false } = {}) {
  const errors = [];
  const value = {};
  if (!partial || input.title !== undefined) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) errors.push({ path: 'body.title', message: '标题不能为空' });
    else if (codePointLength(title) > MAX_EVENT_TITLE_CHARS) {
      errors.push({ path: 'body.title', message: `标题最多 ${MAX_EVENT_TITLE_CHARS} 个字符` });
    } else if (CONTROL_CHARS.test(title)) {
      errors.push({ path: 'body.title', message: '标题不能包含控制字符' });
    }
    value.title = title;
  }
  if (!partial || input.scopeType !== undefined) {
    const scope = validateScope(input, { monitorIds, groups });
    errors.push(...scope.errors);
    if (scope.value) Object.assign(value, scope.value);
  }
  if (!partial || input.note !== undefined) {
    const note = typeof input.note === 'string' ? input.note : '';
    if (codePointLength(note) > MAX_EVENT_NOTE_CHARS) {
      errors.push({ path: 'body.note', message: `说明最多 ${MAX_EVENT_NOTE_CHARS} 个字符` });
    }
    value.note = note;
  }
  return { value: errors.length ? {} : value, errors };
}

/** 更新进展：目标状态必须向前或同状态；同状态必须带说明。 */
export function validateProgress(fromStatus, input = {}) {
  const errors = [];
  const target = input.status === undefined ? fromStatus : input.status;
  if (!isEventStatus(target)) {
    return { errors: [{ path: 'body.status', message: '状态不合法' }], status: '', note: '' };
  }
  if (fromStatus === 'resolved') {
    return {
      errors: [{ path: 'body.status', message: '已恢复事件不可再更新' }],
      status: '',
      note: '',
    };
  }
  if (!canTransition(fromStatus, target)) {
    return {
      errors: [{ path: 'body.status', message: '状态只能向前推进' }],
      status: '',
      note: '',
    };
  }
  const note = typeof input.note === 'string' ? input.note : '';
  if (codePointLength(note) > MAX_EVENT_NOTE_CHARS) {
    errors.push({ path: 'body.note', message: `说明最多 ${MAX_EVENT_NOTE_CHARS} 个字符` });
  }
  if (target === fromStatus && !note.trim()) {
    errors.push({ path: 'body.note', message: '仅追加说明时需要填写说明' });
  }
  return { errors, status: target, note };
}

/** 公开事件筛选：进行中全部 + 最近 30 天内已恢复事件（已恢复最多 20 条）。 */
export function selectPublicEvents(events, nowMs) {
  const active = [];
  const resolved = [];
  for (const event of events) {
    if (event.status !== 'resolved') {
      active.push(event);
      continue;
    }
    const resolvedAt = Date.parse(String(event.resolvedAt || ''));
    if (Number.isFinite(resolvedAt) && nowMs - resolvedAt <= PUBLIC_EVENT_WINDOW_MS) {
      resolved.push(event);
    }
  }
  resolved.sort((a, b) => Date.parse(String(b.resolvedAt)) - Date.parse(String(a.resolvedAt)));
  return [...active, ...resolved.slice(0, PUBLIC_EVENT_LIMIT)];
}

/** 公开页事件范围文案：与可见监控求交；全部不匹配时固定「范围不可用」。 */
export function eventScopeLabel(event, visibleRows) {
  if (!event) return '';
  if (event.scopeType === 'all') return '全部服务';
  if (event.scopeType === 'group') {
    const group = String(event.scopeGroup || '');
    const matched = visibleRows.some((row) => String(row.group_name || '') === group);
    return matched ? `分组「${group}」` : '范围不可用';
  }
  const ids = Array.isArray(event.scopeMonitorIds) ? event.scopeMonitorIds.map(Number) : [];
  const matched = visibleRows.filter((row) => ids.includes(Number(row.id)));
  return matched.length ? `${matched.length} 个服务` : '范围不可用';
}
