import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { conflict, validationFailed } from '../common/errors.js';
import {
  MAX_EVENT_UPDATES,
  eventScopeLabel,
  eventStatusLabel,
  validateEventInput,
  validateProgress,
} from '../../monitor-services/status-events.js';
import type { EventUpdate, StatusEvent } from './store.js';
import { publishTriggerEvent } from '../../ai-workbench/triggers/event-publisher.js';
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

export interface EventInput {
  title?: unknown;
  scopeType?: unknown;
  scopeMonitorIds?: unknown;
  scopeGroup?: unknown;
  note?: unknown;
}

export interface ProgressInput {
  status?: unknown;
  note?: unknown;
}

export interface EventValue {
  title?: string;
  scopeType?: string;
  monitorIds?: number[];
  group?: string;
  note?: string;
}

export interface ValidationIssue {
  message: string;
  path: string;
}

interface EventValidationResult {
  value: EventValue;
  errors: ValidationIssue[];
}

interface EventValueFields {
  title: string;
  scopeType: string;
  monitorIds: number[];
  group: string;
}

// 校验器在无错误时填充全部必填字段；缺失属校验器契约被破坏，与迁移前读空字段同样不可达。
function requireEventValue(value: EventValue): EventValueFields {
  const { title, scopeType, monitorIds, group } = value;
  if (
    title === undefined ||
    scopeType === undefined ||
    monitorIds === undefined ||
    group === undefined
  ) {
    throw new TypeError('事件校验结果缺少必填字段');
  }
  return { title, scopeType, monitorIds, group };
}

function requireEventRow(event: StatusEvent | null): StatusEvent {
  // 写入/回读在同一请求内完成；缺失属数据库异常，与迁移前读空行抛 TypeError 同样不可达。
  if (!event) throw new TypeError('事件写入后回读失败');
  return event;
}

interface ProgressResult {
  status: string;
  note: string;
  errors: ValidationIssue[];
}

interface StatusEventState {
  db: PlatformDatabase;
  clock: () => unknown;
}

interface StatusEventListQuery {
  pageSize: number;
  offset: number;
}

function nowMsOf(state: StatusEventState): number {
  return Number(state.clock());
}

function validationError(errors: ValidationIssue[]): HttpError {
  return validationFailed(errors[0].message, errors[0].path, errors[0].message);
}

function scopeContext(state: StatusEventState): {
  monitorIds: Set<number>;
  groups: Set<string>;
  partial?: boolean;
  allowEmptyMonitors?: boolean;
} {
  const ids = state.db
    .prepare('SELECT id FROM service_monitors')
    .all()
    .map((row) => Number(row.id));
  const groups = (
    state.db
      .prepare("SELECT DISTINCT group_name FROM service_monitors WHERE group_name <> ''")
      .all() as { group_name: string }[]
  ).map((row) => row.group_name);
  return { monitorIds: new Set(ids), groups: new Set(groups) };
}

function visibleMonitorRows(state: StatusEventState) {
  return state.db.prepare('SELECT id, group_name FROM service_monitors').all();
}

function updatesOf(state: StatusEventState, eventId: unknown) {
  return listEventUpdates(state.db, eventId).map((update: EventUpdate) => ({
    status: update.status,
    statusLabel: eventStatusLabel(update.status),
    note: update.note,
    createdAt: update.createdAt,
  }));
}

function viewOf(state: StatusEventState, event: StatusEvent, visibleRows: unknown[] | null = null) {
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
    scopeLabel: eventScopeLabel(event, visibleRows || visibleMonitorRows(state)),
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    resolvedAt: event.resolvedAt,
    updates,
    updateCount: updates.length,
    latestNote: latest ? latest.note : '',
    latestAt: latest ? latest.createdAt : event.updatedAt,
  };
}

function listEvents(state: StatusEventState, { pageSize, offset }: StatusEventListQuery) {
  const rows = listEventRows(state.db);
  const items = rows.slice(offset, offset + pageSize).map((event) => viewOf(state, event));
  return {
    items,
    total: rows.length,
    active: rows.filter((event) => event.status !== 'resolved').length,
    resolved: rows.filter((event) => event.status === 'resolved').length,
  };
}

function createEvent(state: StatusEventState, input: EventInput) {
  const { value, errors }: EventValidationResult = validateEventInput(input, scopeContext(state));
  if (errors.length) throw validationError(errors);
  const fields = requireEventValue(value);
  const nowIso = new Date(nowMsOf(state)).toISOString();
  const id = insertEvent(
    state.db,
    {
      title: fields.title,
      status: 'investigating',
      scopeType: fields.scopeType,
      scopeMonitorIds: fields.monitorIds,
      scopeGroup: fields.group,
      nowIso,
    },
    { note: value.note || '' },
  );
  return { view: viewOf(state, requireEventRow(findEventRow(state.db, id))) };
}

function requireOpenEvent(state: StatusEventState, id: unknown): StatusEvent {
  const event = findEventRow(state.db, id);
  if (!event) throw new HttpError(404, '事件不存在', { code: 'not_found' });
  return event;
}

function editScopeInput(
  current: StatusEvent,
  input: EventInput,
  monitorIds: Set<number>,
): { merged: EventInput; allowEmptyMonitors: boolean } {
  const merged: EventInput = {
    title: input.title === undefined ? current.title : input.title,
    scopeType: input.scopeType === undefined ? current.scopeType : input.scopeType,
    scopeMonitorIds:
      input.scopeMonitorIds === undefined ? current.scopeMonitorIds : input.scopeMonitorIds,
    scopeGroup: input.scopeGroup === undefined ? current.scopeGroup : input.scopeGroup,
  };
  if (merged.scopeType !== 'monitors') return { merged, allowEmptyMonitors: false };
  const storedIds = current.scopeType === 'monitors' ? current.scopeMonitorIds.map(Number) : [];
  const deletedStored = new Set(storedIds.filter((id) => !monitorIds.has(id)));
  const hasStoredExisting = storedIds.some((id) => monitorIds.has(id));
  const submitted = input.scopeMonitorIds === undefined ? storedIds : input.scopeMonitorIds;
  if (!Array.isArray(submitted)) return { merged, allowEmptyMonitors: false };
  const cleaned: unknown[] = [];
  for (const item of submitted) {
    if (Number.isInteger(item) && Number(item) >= 1) {
      const id = Number(item);
      if (monitorIds.has(id)) cleaned.push(id);
      else if (!deletedStored.has(id)) cleaned.push(id);
      continue;
    }
    cleaned.push(item);
  }
  const allowEmptyMonitors =
    current.scopeType === 'monitors' && !hasStoredExisting && cleaned.length === 0;
  return { merged: { ...merged, scopeMonitorIds: cleaned }, allowEmptyMonitors };
}

function updateEvent(state: StatusEventState, id: unknown, input: EventInput) {
  const event = requireOpenEvent(state, id);
  if (event.status === 'resolved') throw conflict('已恢复事件不可编辑');
  const context = scopeContext(state);
  const prepared = editScopeInput(event, input, context.monitorIds);
  const { value, errors }: EventValidationResult = validateEventInput(prepared.merged, {
    ...context,
    allowEmptyMonitors: prepared.allowEmptyMonitors,
  });
  if (errors.length) throw validationError(errors);
  const fields = requireEventValue(value);
  updateEventFields(state.db, id, {
    title: fields.title,
    scope_type: fields.scopeType,
    scope_monitor_ids: JSON.stringify(fields.monitorIds),
    scope_group: fields.group,
    updated_at: new Date(nowMsOf(state)).toISOString(),
  });
  return { view: viewOf(state, requireEventRow(findEventRow(state.db, id))) };
}

function progressEvent(state: StatusEventState, id: unknown, input: ProgressInput) {
  const event = requireOpenEvent(state, id);
  const result: ProgressResult = validateProgress(event.status, input);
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
  if (result.status === 'resolved') {
    publishTriggerEvent({
      eventKey: 'status_event_resolved',
      objectKey: `status-event:${Number(id)}`,
      objectName: String(event.title ?? ''),
      fields: { statusEventId: Number(id) },
    });
  }
  return { view: viewOf(state, requireEventRow(findEventRow(state.db, id))) };
}

function removeEvent(state: StatusEventState, id: unknown, confirmTitle: unknown): StatusEvent {
  const event = requireOpenEvent(state, id);
  if (confirmTitle !== event.title) {
    throw validationFailed('标题不一致，未删除事件', 'query.confirmTitle', '标题不一致');
  }
  deleteEventRow(state.db, id);
  return event;
}

export function createStatusEventServices({
  db,
  clock = Date.now,
}: {
  db: PlatformDatabase;
  clock?: () => unknown;
}) {
  if (!db) throw new Error('createStatusEventServices 需要 db');
  const state: StatusEventState = { db, clock };
  return {
    list: (query: StatusEventListQuery) => listEvents(state, query),
    get: (id: unknown) => ({ view: viewOf(state, requireOpenEvent(state, id)) }),
    create: (input: EventInput) => createEvent(state, input),
    update: (id: unknown, input: EventInput) => updateEvent(state, id, input),
    progress: (id: unknown, input: ProgressInput) => progressEvent(state, id, input),
    remove: (id: unknown, confirmTitle: unknown) => removeEvent(state, id, confirmTitle),
    requireEvent: (id: unknown) => requireOpenEvent(state, id),
  };
}
