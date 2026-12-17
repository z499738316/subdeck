import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { conflict, validationFailed } from '../common/errors.js';
import {
  activeWindowFor,
  scopeLabel,
  windowCoversMonitor,
  windowStatusOf,
} from '../../monitor-services/maintenance.js';
import type { MaintenanceWindow } from './store.js';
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

export interface MaintenanceWindowView {
  id: number;
  title: string;
  scopeType: string;
  scopeMonitorIds: number[];
  scopeGroup: string;
  scopeLabel: string;
  startsAt: string;
  endsAt: string;
  note: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface MaintenanceWindowValue {
  title: string;
  scopeType: string;
  monitorIds: number[];
  group: string;
  startsAtMs: number;
  endsAtMs: number;
  note: string;
}

export interface ValidationIssue {
  message: string;
  path: string;
}

interface ValidationResult {
  value: MaintenanceWindowValue;
  errors: ValidationIssue[];
}

export type WindowValidator = (
  input: unknown,
  context: {
    monitorIds: Set<number>;
    groups: Set<string>;
    nowMs: number;
    partial: boolean;
    allowEmptyMonitors?: boolean;
  },
) => ValidationResult;

export interface MaintenanceWindowInput {
  title?: unknown;
  scopeType?: unknown;
  scopeMonitorIds?: unknown;
  scopeGroup?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  note?: unknown;
}

interface MaintenanceMonitor {
  id: number;
  enabled: unknown;
  group_name: string;
}

interface MaintenanceServiceState {
  db: PlatformDatabase;
  clock: () => unknown;
  validator: WindowValidator;
}

interface MaintenanceServiceDeps {
  db: PlatformDatabase;
  clock?: () => unknown;
  validator: WindowValidator;
}

function nowMsOf(state: MaintenanceServiceState): number {
  return Number(state.clock());
}

// maintenance.js 的 scopeLabel 第二参被 JS 推断为 null|undefined；这里按同一过滤口径
// 预过滤 scopeMonitorIds 后以 null 调用，输出与直接传当前服务集合逐字一致。
function scopeLabelOf(window: MaintenanceWindow, currentMonitorIds: Set<number> | null): string {
  if (!currentMonitorIds) return scopeLabel(window, null);
  const stored = Array.isArray(window.scopeMonitorIds) ? window.scopeMonitorIds : [];
  const filtered = stored.filter((id) => currentMonitorIds.has(Number(id)));
  return scopeLabel({ ...window, scopeMonitorIds: filtered }, null);
}

function requireWindowRow(window: MaintenanceWindow | null): MaintenanceWindow {
  // 写入/回读在同一请求内完成；缺失属数据库异常，与迁移前读空行抛 TypeError 同样不可达。
  if (!window) throw new TypeError('维护窗口写入后回读失败');
  return window;
}

function viewOf(
  window: MaintenanceWindow,
  nowMs: number,
  currentMonitorIds: Set<number> | null = null,
): MaintenanceWindowView {
  const startsAtMs = Date.parse(window.startsAt);
  const endsAtMs = Date.parse(window.endsAt);
  return {
    id: Number(window.id),
    title: window.title,
    scopeType: window.scopeType,
    scopeMonitorIds: window.scopeMonitorIds,
    scopeGroup: window.scopeGroup,
    scopeLabel: scopeLabelOf(window, currentMonitorIds),
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    note: window.note,
    status: windowStatusOf(startsAtMs, endsAtMs, nowMs),
    createdAt: window.createdAt,
    updatedAt: window.updatedAt,
  };
}

function validationError(errors: ValidationIssue[]): HttpError {
  return validationFailed(errors[0].message, errors[0].path, errors[0].message);
}

function scopeContext(state: MaintenanceServiceState): {
  monitorIds: Set<number>;
  groups: Set<string>;
} {
  const ids = listMonitorIds(state.db);
  return { monitorIds: new Set(ids), groups: new Set(listGroups(state.db)) };
}

/** 指定服务范围的窗口按当前成员求交：已删除的监控不计入标签与覆盖。 */
function currentIds(state: MaintenanceServiceState): Set<number> {
  return new Set(listMonitorIds(state.db));
}

function validateInput(
  state: MaintenanceServiceState,
  input: unknown,
  { partial, allowEmptyMonitors = false }: { partial: boolean; allowEmptyMonitors?: boolean },
): ValidationResult {
  const context = scopeContext(state);
  // 编辑时未提交 scopeType 但提交了范围明细时，用既有范围类型校验。
  return state.validator(input, {
    ...context,
    nowMs: nowMsOf(state),
    partial,
    allowEmptyMonitors,
  });
}

function listWindows(state: MaintenanceServiceState) {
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

function createWindow(state: MaintenanceServiceState, input: MaintenanceWindowInput) {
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
  return {
    view: viewOf(requireWindowRow(findWindowRow(state.db, id)), nowMsOf(state), currentIds(state)),
  };
}

function mergedInput(
  current: MaintenanceWindow,
  input: MaintenanceWindowInput,
): MaintenanceWindowInput {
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

function editScopeInput(
  current: MaintenanceWindow,
  input: MaintenanceWindowInput,
  monitorIds: Set<number>,
): { input: MaintenanceWindowInput; allowEmptyMonitors: boolean } {
  const merged = mergedInput(current, input);
  if (merged.scopeType !== 'monitors') return { input: merged, allowEmptyMonitors: false };
  const storedIds = current.scopeType === 'monitors' ? current.scopeMonitorIds.map(Number) : [];
  const deletedStored = new Set(storedIds.filter((id) => !monitorIds.has(id)));
  const hasStoredExisting = storedIds.some((id) => monitorIds.has(id));
  const submitted = input.scopeMonitorIds === undefined ? storedIds : input.scopeMonitorIds;
  if (!Array.isArray(submitted)) return { input: merged, allowEmptyMonitors: false };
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
  return {
    input: { ...merged, scopeMonitorIds: cleaned },
    allowEmptyMonitors,
  };
}

function updateWindowById(
  state: MaintenanceServiceState,
  id: unknown,
  input: MaintenanceWindowInput,
) {
  const current = findWindowRow(state.db, id);
  if (!current) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
  if (
    windowStatusOf(Date.parse(current.startsAt), Date.parse(current.endsAt), nowMsOf(state)) ===
    'ended'
  ) {
    throw conflict('维护窗口已结束，不能编辑');
  }
  const context = scopeContext(state);
  const prepared = editScopeInput(current, input, context.monitorIds);
  const { value, errors } = validateInput(state, prepared.input, {
    partial: false,
    allowEmptyMonitors: prepared.allowEmptyMonitors,
  });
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
  return {
    view: viewOf(requireWindowRow(findWindowRow(state.db, id)), nowMsOf(state), currentIds(state)),
  };
}

function endWindow(state: MaintenanceServiceState, id: unknown, confirmTitle: unknown) {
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
  return { view: viewOf(requireWindowRow(findWindowRow(state.db, id)), nowMs, currentIds(state)) };
}

function removeWindow(state: MaintenanceServiceState, id: unknown, confirmTitle: unknown) {
  const current = findWindowRow(state.db, id);
  if (!current) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
  if (confirmTitle !== current.title) {
    throw validationFailed('标题不一致，未删除维护窗口', 'query.confirmTitle', '标题不一致');
  }
  deleteWindow(state.db, id);
  return current;
}

function activeFor(state: MaintenanceServiceState, monitor: MaintenanceMonitor | null) {
  if (!monitor || !monitor.enabled) return null;
  const nowMs = nowMsOf(state);
  const windows = activeWindowRows(state.db, new Date(nowMs).toISOString());
  return activeWindowFor(monitor, windows, nowMs);
}

/** 供 B6a 调度复用：当前生效窗口（按监控行过滤）。 */
export function monitorInMaintenance(
  db: PlatformDatabase,
  monitor: MaintenanceMonitor | null,
  nowMs: number,
) {
  const windows = activeWindowRows(db, new Date(nowMs).toISOString());
  return activeWindowFor(monitor, windows, nowMs);
}

export { windowCoversMonitor };

export function createMaintenanceServices({
  db,
  clock = Date.now,
  validator,
}: MaintenanceServiceDeps) {
  if (!db) throw new Error('createMaintenanceServices 需要 db');
  const state: MaintenanceServiceState = { db, clock, validator };
  return {
    list: () => listWindows(state),
    create: (input: MaintenanceWindowInput) => createWindow(state, input),
    update: (id: unknown, input: MaintenanceWindowInput) => updateWindowById(state, id, input),
    end: (id: unknown, confirmTitle: unknown) => endWindow(state, id, confirmTitle),
    remove: (id: unknown, confirmTitle: unknown) => removeWindow(state, id, confirmTitle),
    activeFor: (monitor: MaintenanceMonitor | null) => activeFor(state, monitor),
    requireWindow: (id: unknown) => {
      const window = findWindowRow(state.db, id);
      if (!window) throw new HttpError(404, '维护窗口不存在', { code: 'not_found' });
      return window;
    },
  };
}
