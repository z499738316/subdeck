/*
 * 维护窗口纯规则（4.10.0，R-15）。
 *
 * - 范围：全部服务 / 指定监控 id / 分组名（按当前成员动态匹配）；
 * - 时间：UTC ISO 存储；开始含、结束不含（start <= now < end）；结束 > 开始、
 *   结束 > 当前、单窗口 ≤30 天；开始允许略早于当前（立刻生效）；
 * - 覆盖取并集：任一窗口覆盖即处于维护；重叠时最后一个结束才解除；
 * - 本模块不读 db、不写日志，验证与判定共用同一实现。
 */

export const MAINTENANCE_SCOPE_TYPES = Object.freeze(['all', 'monitors', 'group']);
export const MAX_WINDOW_DAYS = 30;
export const MAX_WINDOW_TITLE_CHARS = 80;
export const MAX_WINDOW_NOTE_CHARS = 200;
export const MAINTENANCE_WINDOW_LOOKAHEAD_MS = 24 * 60 * 60 * 1000;

// eslint-disable-next-line no-control-regex -- 标题/备注拒绝控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// 只接受带 Z 或显式偏移的 ISO 8601 时间，避免按服务器本地时区解释。
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function codePointLength(value) {
  return [...String(value ?? '')].length;
}

export function parseIsoTime(value) {
  if (typeof value !== 'string' || !ISO_PATTERN.test(value.trim())) return null;
  const time = Date.parse(value.trim());
  return Number.isFinite(time) ? time : null;
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 校验范围；返回 { value, errors }，errors 的 path 以 `body.` 开头。 */
export function validateScope(input, { monitorIds, groups } = {}) {
  const errors = [];
  const scopeType = input.scopeType;
  if (!MAINTENANCE_SCOPE_TYPES.includes(scopeType)) {
    return {
      value: null,
      errors: [{ path: 'body.scopeType', message: '范围只能是全部服务、指定服务或分组' }],
    };
  }
  const value = { scopeType, monitorIds: [], group: '' };
  if (scopeType === 'monitors') {
    const raw = input.scopeMonitorIds;
    if (!Array.isArray(raw) || raw.length === 0) {
      errors.push({ path: 'body.scopeMonitorIds', message: '请选择至少一个服务' });
    } else if (raw.some((item) => !Number.isInteger(item) || item < 1)) {
      errors.push({ path: 'body.scopeMonitorIds', message: '服务 id 不合法' });
    } else {
      const ids = [...new Set(raw.map(Number))];
      if (monitorIds && ids.some((id) => !monitorIds.has(id))) {
        errors.push({ path: 'body.scopeMonitorIds', message: '服务不存在，请重新选择' });
      }
      value.monitorIds = ids;
    }
  }
  if (scopeType === 'group') {
    const group = typeof input.scopeGroup === 'string' ? input.scopeGroup.trim() : '';
    if (!group) errors.push({ path: 'body.scopeGroup', message: '请选择分组' });
    else if (codePointLength(group) > 20) {
      errors.push({ path: 'body.scopeGroup', message: '分组最多 20 个字符' });
    } else if (groups && !groups.has(group)) {
      errors.push({ path: 'body.scopeGroup', message: '分组不存在，请重新选择' });
    }
    value.group = group;
  }
  return { value, errors };
}

function titleError(raw) {
  const title = typeof raw === 'string' ? raw.trim() : '';
  if (!title) return { title, error: '标题不能为空' };
  if (codePointLength(title) > MAX_WINDOW_TITLE_CHARS) {
    return { title, error: `标题最多 ${MAX_WINDOW_TITLE_CHARS} 个字符` };
  }
  if (CONTROL_CHARS.test(title)) return { title, error: '标题不能包含控制字符' };
  return { title, error: '' };
}

function noteError(raw) {
  const note = typeof raw === 'string' ? raw.trim() : '';
  if (codePointLength(note) > MAX_WINDOW_NOTE_CHARS) {
    return { note, error: `备注最多 ${MAX_WINDOW_NOTE_CHARS} 个字符` };
  }
  if (CONTROL_CHARS.test(note)) return { note, error: '备注不能包含控制字符' };
  return { note, error: '' };
}

function timeRangeErrors(startsAtMs, endsAtMs, nowMs) {
  const errors = [];
  if (endsAtMs <= startsAtMs)
    errors.push({ path: 'body.endsAt', message: '结束时间需晚于开始时间' });
  else if (endsAtMs <= nowMs) {
    errors.push({ path: 'body.endsAt', message: '结束时间需晚于当前时间' });
  } else if (endsAtMs - startsAtMs > MAX_WINDOW_DAYS * 86400_000) {
    errors.push({ path: 'body.endsAt', message: '单次维护最长 30 天' });
  }
  return errors;
}

/** 维护窗口输入校验；partial=true 用于编辑（只校验出现的字段）。 */
export function validateWindowInput(
  input = {},
  { nowMs = Date.now(), monitorIds, groups, partial = false } = {},
) {
  const errors = [];
  const value = {};
  if (!partial || input.title !== undefined) {
    const title = titleError(input.title);
    if (title.error) errors.push({ path: 'body.title', message: title.error });
    value.title = title.title;
  }
  if (!partial || input.scopeType !== undefined) {
    const scope = validateScope(input, { monitorIds, groups });
    errors.push(...scope.errors);
    if (scope.value) Object.assign(value, scope.value);
  }
  if (!partial || input.startsAt !== undefined) {
    const startsAt = parseIsoTime(input.startsAt);
    if (startsAt === null) errors.push({ path: 'body.startsAt', message: '开始时间不合法' });
    else value.startsAtMs = startsAt;
  }
  if (!partial || input.endsAt !== undefined) {
    const endsAt = parseIsoTime(input.endsAt);
    if (endsAt === null) errors.push({ path: 'body.endsAt', message: '结束时间不合法' });
    else value.endsAtMs = endsAt;
  }
  if (!partial || input.note !== undefined) {
    const note = noteError(input.note);
    if (note.error) errors.push({ path: 'body.note', message: note.error });
    value.note = note.note;
  }
  if (value.startsAtMs !== undefined && value.endsAtMs !== undefined) {
    errors.push(...timeRangeErrors(value.startsAtMs, value.endsAtMs, nowMs));
  }
  return { value: errors.length ? {} : value, errors };
}

/** 窗口状态：active / upcoming / ended（结束不含）。 */
export function windowStatusOf(startsAtMs, endsAtMs, nowMs) {
  if (nowMs >= endsAtMs) return 'ended';
  if (nowMs >= startsAtMs) return 'active';
  return 'upcoming';
}

/** 窗口是否覆盖监控（全部只覆盖启用监控；分组按当前 group_name 精确匹配）。 */
export function windowCoversMonitor(window, monitor) {
  if (!monitor || !monitor.enabled) return false;
  if (window.scopeType === 'all') return true;
  if (window.scopeType === 'monitors') {
    return (
      Array.isArray(window.scopeMonitorIds) && window.scopeMonitorIds.includes(Number(monitor.id))
    );
  }
  if (window.scopeType === 'group') {
    return String(monitor.group_name || '') === String(window.scopeGroup || '');
  }
  return false;
}

/** 当前生效窗口（起止时间归一为毫秒；窗口数组可为 store 行）。 */
export function activeWindowFor(monitor, windows, nowMs) {
  for (const window of windows) {
    const startsAtMs = Number(
      window.startsAtMs ?? window.starts_at_ms ?? parseIsoTime(window.starts_at),
    );
    const endsAtMs = Number(window.endsAtMs ?? window.ends_at_ms ?? parseIsoTime(window.ends_at));
    if (!Number.isFinite(startsAtMs) || !Number.isFinite(endsAtMs)) continue;
    if (!(startsAtMs <= nowMs && nowMs < endsAtMs)) continue;
    if (windowCoversMonitor(window, monitor)) return window;
  }
  return null;
}

/** 公开页维护窗覆盖集合：返回 monitorId -> window（同一监控只取一个窗口）。 */
export function maintenanceCoverage(rows, windows, nowMs) {
  const coverage = new Map();
  for (const row of rows) {
    const window = activeWindowFor(row, windows, nowMs);
    if (window) coverage.set(Number(row.id), window);
  }
  return coverage;
}

/** 管理端/公开页范围文案；指定服务按当前成员求交，全部删除时标记不可用。 */
export function scopeLabel(window, currentMonitorIds = null) {
  if (!window) return '';
  if (window.scopeType === 'all') return '全部服务';
  if (window.scopeType === 'group') return `分组「${window.scopeGroup}」`;
  const stored = Array.isArray(window.scopeMonitorIds) ? window.scopeMonitorIds.map(Number) : [];
  const ids = currentMonitorIds ? stored.filter((id) => currentMonitorIds.has(Number(id))) : stored;
  return ids.length ? `${ids.length} 个服务` : '指定服务（不可用）';
}
