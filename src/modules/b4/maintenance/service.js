import { HttpError } from '../../../infra/errors.js';
import { conflict, validationFailed } from '../common/errors.js';
import {
  activeWindowFor,
  scopeLabel,
  windowCoversMonitor,
  windowStatusOf,
} from '../../monitor-services/maintenance.js';
import {
  activeWindowRows,
  deleteWindow,
  findWindowRow,
  insertWindow,
  listGroups,
  listMonitorIds,
  listWindowRows,
  updateWindow,
} from './store.js';

/*
 * 3.0-B4 维护窗口服务（注入 db/clock）。
 *
 * - 范围校验：全部/指定监控 id/分组名；指定服务必须存在且非空，分组必须存在；
 * - 时间：结束 > 开始、结束 > 当前、≤30 天；开始可略早（立刻生效）；
 * - 提前结束 = 把结束时间置为当前（未开始窗口拒绝，请删除）；
 * - 删除需 confirmTitle 完全匹配（服务端二次确认）。
 * - 通知抑制/补发由 B6a 维护调度按同一份窗口数据执行，本服务只负责管理面。
 */

function nowMsOf(state) {
  return Number(state.clock());
}

function viewOf(window, nowMs, currentMonitorIds = null) {
  const startsAtMs = Date.parse(window.startsAt);
  const endsAtMs = Date.parse(window.endsAt);
  return {
    id: Number(window.id),
    title: window.title,
    scopeType: window.scopeType,
    scopeMonitorIds: window.scopeMonitorIds,
    scopeGroup: window.scopeGroup,
    scopeLabel: scopeLabel(window, currentMonitorIds),
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    note: window.note,
    status: windowStatusOf(startsAtMs, endsAtMs, nowMs),
    createdAt: window.createdAt,
    updatedAt: window.updatedAt,
  };
}

function validationError(errors) {
  return validationFailed(errors[0].message, errors[0].path, errors[0].message);
}

function scopeContext(state) {
  const ids = listMonitorIds(state.db);
  return { monitorIds: new Set(ids), groups: new Set(listGroups(state.db)) };
}

/** 指定服务范围的窗口按当前成员求交：已删除的监控不计入标签与覆盖。 */
function currentIds(state) {
  return new Set(listMonitorIds(state.db));
}

function validateInput(state, input, { partial }) {
  const context = scopeContext(state);
  // 编辑时未提交 scopeType 但提交了范围明细时，用既有范围类型校验。
  return state.validator(input, {
    ...context,
    nowMs: nowMsOf(state),
    partial,
  });
}

function listWindows(state) {
  const nowMs = nowMsOf(state);
  const ids = currentIds(state);
  const items = listWindowRows(state.db).map((window) => viewOf(window, nowMs, ids));
  return {
    items,
    active: items.filter((item) => item.status === 'active').length,
    upcoming: items.filter((item) => item.status === 'upcoming').length,
    ended: items.filter((item) => item.status === 'ended').length,
  };
}

function createWindow(state, input) {
  const { value, errors } = validateInput(state, input, { partial: false });
  if (errors.length) throw validationError(errors);
  const nowIso = new Date(nowMsOf(state)).toISOString();
  const id = insertWindow(state.db, {
    title: value.title,
    scopeType: value.scopeType,
    scopeMonitorIds: value.monitorIds,
    scopeGroup: value.group,
    startsAt: new Date(value.startsAtMs).toISOString(),
    endsAt: new Date(value.endsAtMs).toISOString(),
    note: value.note,
    nowIso,
  });
  return { view: viewOf(findWindowRow(state.db, id), nowMsOf(state), currentIds(state)) };
}

function mergedInput(current, input) {
  return {
    title: input.title === undefined ? current.title : input.title,
    scopeType: input.scopeType === undefined ? current.scopeType : input.scopeType,
    scopeMonitorIds:
      input.scopeMonitorIds === undefined ? current.scopeMonitorIds : input.scopeMonitorIds,
    scopeGroup: input.scopeGroup === undefined ? current.scopeGroup : input.scopeGroup,
    startsAt: input.startsAt === undefined ? current.startsAt : input.startsAt,
    endsAt: input.endsAt === undefined ? current.endsAt : input.endsAt,
    note: input.note === undefined ? current.note : input.note,
  };
}

function updateWindowById(state, id, input) {
  const current = findWindowRow(state.db, id);
  if (!current) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
  if (
    windowStatusOf(Date.parse(current.startsAt), Date.parse(current.endsAt), nowMsOf(state)) ===
    'ended'
  ) {
    throw conflict('维护窗口已结束，不能编辑');
  }
  const merged = mergedInput(current, input);
  const { value, errors } = validateInput(state, merged, { partial: false });
  if (errors.length) throw validationError(errors);
  updateWindow(state.db, id, {
    title: value.title,
    scope_type: value.scopeType,
    scope_monitor_ids: JSON.stringify(value.monitorIds),
    scope_group: value.group,
    starts_at: new Date(value.startsAtMs).toISOString(),
    ends_at: new Date(value.endsAtMs).toISOString(),
    note: value.note,
    updated_at: new Date(nowMsOf(state)).toISOString(),
  });
  return { view: viewOf(findWindowRow(state.db, id), nowMsOf(state), currentIds(state)) };
}

function endWindow(state, id, confirmTitle) {
  const current = findWindowRow(state.db, id);
  if (!current) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
  // 提前结束会立即解除抑制并触发补发判定，需与服务端确认标题一致（SEC-17）。
  if (confirmTitle !== current.title) {
    throw validationFailed('标题不一致，未结束维护窗口', 'body.confirmTitle', '标题不一致');
  }
  const nowMs = nowMsOf(state);
  const startsAtMs = Date.parse(current.startsAt);
  const endsAtMs = Date.parse(current.endsAt);
  if (nowMs >= endsAtMs) throw conflict('维护窗口已结束');
  if (nowMs < startsAtMs) {
    throw validationFailed('维护窗口尚未开始，请删除而不是提前结束', 'body.startsAt', '未开始');
  }
  updateWindow(state.db, id, {
    ends_at: new Date(nowMs).toISOString(),
    updated_at: new Date(nowMs).toISOString(),
  });
  return { view: viewOf(findWindowRow(state.db, id), nowMs, currentIds(state)) };
}

function removeWindow(state, id, confirmTitle) {
  const current = findWindowRow(state.db, id);
  if (!current) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
  if (confirmTitle !== current.title) {
    throw validationFailed('标题不一致，未删除维护窗口', 'query.confirmTitle', '标题不一致');
  }
  deleteWindow(state.db, id);
  return current;
}

function activeFor(state, monitor) {
  if (!monitor || !monitor.enabled) return null;
  const nowMs = nowMsOf(state);
  const windows = activeWindowRows(state.db, new Date(nowMs).toISOString());
  return activeWindowFor(monitor, windows, nowMs);
}

/** 供 B6a 调度复用：当前生效窗口（按监控行过滤）。 */
export function monitorInMaintenance(db, monitor, nowMs) {
  const windows = activeWindowRows(db, new Date(nowMs).toISOString());
  return activeWindowFor(monitor, windows, nowMs);
}

export { windowCoversMonitor };

export function createMaintenanceServices({ db, clock = Date.now, validator }) {
  if (!db) throw new Error('createMaintenanceServices 需要 db');
  const state = { db, clock, validator };
  return {
    list: () => listWindows(state),
    create: (input) => createWindow(state, input),
    update: (id, input) => updateWindowById(state, id, input),
    end: (id, confirmTitle) => endWindow(state, id, confirmTitle),
    remove: (id, confirmTitle) => removeWindow(state, id, confirmTitle),
    activeFor: (monitor) => activeFor(state, monitor),
    requireWindow: (id) => {
      const window = findWindowRow(state.db, id);
      if (!window) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
      return window;
    },
  };
}
