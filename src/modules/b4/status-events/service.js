import { HttpError } from '../../../infra/errors.js';
import { conflict, validationFailed } from '../common/errors.js';
import {
  MAX_EVENT_UPDATES,
  eventScopeLabel,
  eventStatusLabel,
  validateEventInput,
  validateProgress,
} from '../../monitor-services/status-events.js';
import {
  deleteEventRow,
  findEventRow,
  insertEvent,
  insertEventUpdate,
  listEventRows,
  listEventUpdates,
  updateEventFields,
} from './store.js';

/*
 * 3.0-B4 状态页事件服务（注入 db/clock）。
 *
 * - 事件全部公开；范围与维护窗口同语义（全部/指定服务/分组）；
 * - 状态只向前、允许跳级、同状态只能追加说明；resolved 终态不可编辑/追加；
 * - 每个事件最多 50 条更新（含初始说明）；结束事件不被上限阻断；
 * - 删除需 confirmTitle 完全匹配；事件不发通知、不进入 MCP/公开聚合。
 */

function nowMsOf(state) {
  return Number(state.clock());
}

function validationError(errors) {
  return validationFailed(errors[0].message, errors[0].path, errors[0].message);
}

function scopeContext(state) {
  const ids = state.db
    .prepare('SELECT id FROM service_monitors')
    .all()
    .map((row) => Number(row.id));
  const groups = state.db
    .prepare("SELECT DISTINCT group_name FROM service_monitors WHERE group_name <> ''")
    .all()
    .map((row) => row.group_name);
  return { monitorIds: new Set(ids), groups: new Set(groups) };
}

function updatesOf(state, eventId) {
  return listEventUpdates(state.db, eventId).map((update) => ({
    status: update.status,
    statusLabel: eventStatusLabel(update.status),
    note: update.note,
    createdAt: update.createdAt,
  }));
}

function viewOf(state, event, visibleRows = null) {
  const updates = updatesOf(state, event.id);
  const latest = updates[updates.length - 1] || null;
  return {
    id: event.id,
    title: event.title,
    status: event.status,
    statusLabel: eventStatusLabel(event.status),
    scopeType: event.scopeType,
    scopeMonitorIds: event.scopeMonitorIds,
    scopeGroup: event.scopeGroup,
    scopeLabel: visibleRows
      ? eventScopeLabel(event, visibleRows)
      : event.scopeType === 'all'
        ? '全部服务'
        : event.scopeType === 'group'
          ? `分组「${event.scopeGroup}」`
          : `${event.scopeMonitorIds.length} 个服务`,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    resolvedAt: event.resolvedAt,
    updates,
    updateCount: updates.length,
    latestNote: latest ? latest.note : '',
    latestAt: latest ? latest.createdAt : event.updatedAt,
  };
}

function listEvents(state, { pageSize, offset }) {
  const rows = listEventRows(state.db);
  const items = rows.slice(offset, offset + pageSize).map((event) => viewOf(state, event));
  return {
    items,
    total: rows.length,
    active: rows.filter((event) => event.status !== 'resolved').length,
    resolved: rows.filter((event) => event.status === 'resolved').length,
  };
}

function createEvent(state, input) {
  const { value, errors } = validateEventInput(input, scopeContext(state));
  if (errors.length) throw validationError(errors);
  const nowIso = new Date(nowMsOf(state)).toISOString();
  const id = insertEvent(
    state.db,
    {
      title: value.title,
      status: 'investigating',
      scopeType: value.scopeType,
      scopeMonitorIds: value.monitorIds,
      scopeGroup: value.group,
      nowIso,
    },
    { note: value.note || '' },
  );
  return { view: viewOf(state, findEventRow(state.db, id)) };
}

function requireOpenEvent(state, id) {
  const event = findEventRow(state.db, id);
  if (!event) throw new HttpError(404, '事件不存在', { code: 'not_found' });
  return event;
}

function updateEvent(state, id, input) {
  const event = requireOpenEvent(state, id);
  if (event.status === 'resolved') throw conflict('已恢复事件不可编辑');
  const merged = {
    title: input.title === undefined ? event.title : input.title,
    scopeType: input.scopeType === undefined ? event.scopeType : input.scopeType,
    scopeMonitorIds:
      input.scopeMonitorIds === undefined ? event.scopeMonitorIds : input.scopeMonitorIds,
    scopeGroup: input.scopeGroup === undefined ? event.scopeGroup : input.scopeGroup,
  };
  const { value, errors } = validateEventInput(merged, scopeContext(state));
  if (errors.length) throw validationError(errors);
  updateEventFields(state.db, id, {
    title: value.title,
    scope_type: value.scopeType,
    scope_monitor_ids: JSON.stringify(value.monitorIds),
    scope_group: value.group,
    updated_at: new Date(nowMsOf(state)).toISOString(),
  });
  return { view: viewOf(state, findEventRow(state.db, id)) };
}

function progressEvent(state, id, input) {
  const event = requireOpenEvent(state, id);
  const result = validateProgress(event.status, input);
  if (result.errors.length) throw validationError(result.errors);
  const nowIso = new Date(nowMsOf(state)).toISOString();
  // 计数与插入在同一事务内完成；resolved 不被 50 条上限阻断（06-02）。
  const inserted = insertEventUpdate(
    state.db,
    id,
    { status: result.status, note: result.note, nowIso },
    result.status === 'resolved' ? nowIso : null,
    { maxUpdates: MAX_EVENT_UPDATES },
  );
  if (!inserted.ok) {
    throw validationFailed('事件更新已达 50 条上限', 'body.status', '更新已达上限');
  }
  return { view: viewOf(state, findEventRow(state.db, id)) };
}

function removeEvent(state, id, confirmTitle) {
  const event = requireOpenEvent(state, id);
  if (confirmTitle !== event.title) {
    throw validationFailed('标题不一致，未删除事件', 'query.confirmTitle', '标题不一致');
  }
  deleteEventRow(state.db, id);
  return event;
}

export function createStatusEventServices({ db, clock = Date.now }) {
  if (!db) throw new Error('createStatusEventServices 需要 db');
  const state = { db, clock };
  return {
    list: (query) => listEvents(state, query),
    get: (id) => ({ view: viewOf(state, requireOpenEvent(state, id)) }),
    create: (input) => createEvent(state, input),
    update: (id, input) => updateEvent(state, id, input),
    progress: (id, input) => progressEvent(state, id, input),
    remove: (id, confirmTitle) => removeEvent(state, id, confirmTitle),
    requireEvent: (id) => requireOpenEvent(state, id),
  };
}
