import type { PlatformDatabase, SqlValue } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import type { B4Crypto } from '../common/crypto.js';
import { conflict, validationFailed } from '../common/errors.js';
import {
  assertionCountOf,
  hasBodyAssertions,
  parseAssertionsJson,
  validateAssertions,
} from '../../monitor-services/assertions.js';
import {
  formatTargetSummary,
  validateGroup,
  validateMonitorOptions,
  validateName,
  validateTargetForSave,
  validateType,
} from '../../monitor-services/validation.js';
import type { MaintenanceWindow } from '../maintenance/store.js';
import type { StatusPageSettings } from '../status-page/store.js';
import type { MonitorRow, MonitorStore } from './store.js';
import { createMonitorStore } from './store.js';

/*
 * 3.0-B4 服务监控管理服务（注入 db/crypto/clock/能力探测）。
 *
 * - 目标与摘要加密保存；视图只给 targetSummary，完整目标仅 reveal 返回；
 * - 保存/编辑复用旧纯校验器（target-guard 分类、参数白名单），不 import 旧
 *   store/handlers/notifications/scheduler；
 * - 目标/类型变更清空心跳并 target_version+1；enabled 只走专用端点；
 * - notifyMissing 只读 3.0 notification_channels。
 */

export const MAX_MONITORS = 50;
const LAST_NOTIFICATION_RESULTS = new Set(['success', 'failed', 'skipped', 'none']);

export interface MonitorInput {
  name?: unknown;
  group?: unknown;
  type?: unknown;
  target?: unknown;
  method?: string;
  expectedStatus?: unknown;
  intervalSeconds?: unknown;
  timeoutSeconds?: unknown;
  retries?: unknown;
  notifyEnabled?: unknown;
  enabled?: unknown;
  assertions?: unknown;
  confirmTargetChange?: unknown;
}

interface MaintenanceAccess {
  activeFor(monitor: MonitorRow): MaintenanceWindow | null;
}

interface PingCapability {
  supported: unknown;
}

interface StatusPageStoreAccess {
  readStatusPageSettings(): StatusPageSettings;
}

interface MonitorServiceState {
  db: PlatformDatabase;
  crypto: B4Crypto;
  clock: () => unknown;
  statusPageStore: StatusPageStoreAccess;
  maintenance: MaintenanceAccess | null;
  pingCapability: PingCapability | null;
  dnsLookup: unknown;
  store: MonitorStore;
}

interface MonitorServiceDeps {
  db: PlatformDatabase;
  crypto: B4Crypto;
  clock?: () => unknown;
  statusPageStore: StatusPageStoreAccess;
  maintenance?: MaintenanceAccess | null;
  pingCapability?: PingCapability | null;
  dnsLookup?: unknown;
}

interface TargetSaveResult {
  ok: boolean;
  canonical?: string;
  message?: string;
}

interface TargetChange {
  type: string;
  targetCipher: string;
  targetSummaryCipher: string;
  clearAssertions: boolean;
}

interface MonitorListQuery {
  pageSize: number;
  offset: number;
}

interface MonitorOptionsValue {
  intervalSeconds?: number;
  timeoutSeconds?: number;
  retries?: number;
  method?: string;
  expectedStatus?: number;
  [key: string]: SqlValue | undefined;
}

interface MonitorOptionsResult {
  value: MonitorOptionsValue;
  errors: string[];
}

function nameKeyOf(name: unknown): string {
  return String(name).toLowerCase();
}

function requiredValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new TypeError(`${label}校验结果缺少必填值`);
  return value;
}
function requireMonitorRow(row: MonitorRow | null): MonitorRow {
  if (!row) throw new TypeError('监控项写入后回读失败');
  return row;
}
function effectiveStatus(row: MonitorRow): string {
  if (!row.enabled || row.status === 'paused') return 'paused';
  return row.status;
}

export function buildMonitorsSummary(rows: MonitorRow[]) {
  const summary: Record<string, number> = {
    total: rows.length,
    up: 0,
    down: 0,
    paused: 0,
    unsupported: 0,
    pending: 0,
  };
  for (const row of rows) summary[effectiveStatus(row)] += 1;
  let overall = 'normal';
  if (summary.down > 0) overall = 'abnormal';
  else if (summary.pending > 0) overall = 'checking';
  else if (summary.up === 0) overall = 'none';
  return { ...summary, overall };
}

function targetValidation(error: string): HttpError {
  return validationFailed(error, 'body.target', error);
}

function targetField(result: TargetSaveResult, key: 'canonical' | 'message'): string {
  const value = result[key];
  if (value === undefined) throw new TypeError(`目标校验结果缺少 ${key}`);
  return value;
}
function nowMs(state: MonitorServiceState): number {
  return Number(state.clock());
}

function nowIso(state: MonitorServiceState): string {
  return new Date(nowMs(state)).toISOString();
}

function assertCanEncrypt(state: MonitorServiceState): void {
  const sample =
    (
      state.db
        .prepare("SELECT target_cipher FROM service_monitors WHERE target_cipher <> '' LIMIT 1")
        .get() as { target_cipher: string } | undefined
    )?.target_cipher || state.statusPageStore.readStatusPageSettings().tokenCipher;
  if (!state.crypto.keyPresent) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  if (sample && state.crypto.decrypt(sample) === null) {
    throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  }
}

function decryptExistingTarget(state: MonitorServiceState, row: MonitorRow): string {
  const target = state.store.decryptMonitorTarget(row);
  if (target === null) throw new HttpError(503, '服务不可用', { code: 'unavailable' });
  return target;
}

function ensurePingSupported(state: MonitorServiceState): boolean {
  return Boolean(state.pingCapability?.supported);
}

async function resolveNewTarget(
  state: MonitorServiceState,
  type: string,
  rawTarget: unknown,
): Promise<{ canonical: string; summary: string }> {
  const result: TargetSaveResult = await validateTargetForSave(type, String(rawTarget ?? ''), {
    resolver: state.dnsLookup,
  });
  if (!result.ok) throw targetValidation(targetField(result, 'message'));
  if (type === 'ping' && !(await ensurePingSupported(state))) {
    throw validationFailed('当前环境不支持 Ping，可使用 HTTP/TCP 监控', 'body.type', 'Ping 不支持');
  }
  assertCanEncrypt(state);
  const canonical = targetField(result, 'canonical');
  return { canonical, summary: formatTargetSummary(type, canonical) };
}

function encryptFields(
  state: MonitorServiceState,
  canonical: string,
  summary: string,
): { targetCipher: string; targetSummaryCipher: string } {
  assertCanEncrypt(state);
  return {
    targetCipher: state.crypto.encrypt(String(canonical)),
    targetSummaryCipher: state.crypto.encrypt(String(summary)),
  };
}

function buildMonitorItem(
  state: MonitorServiceState,
  row: MonitorRow,
  { detail = false }: { detail?: boolean } = {},
) {
  const now = nowMs(state);
  const day = new Date(now - 86400_000).toISOString();
  const month = new Date(now - 30 * 86400_000).toISOString();
  const assertions = parseAssertionsJson(row.assertions_json);
  const window = state.maintenance?.activeFor?.(row) || null;
  return {
    id: Number(row.id),
    name: row.name,
    group: row.group_name || '',
    type: row.type,
    status: effectiveStatus(row),
    targetSummary: state.store.targetSummaryOf(row),
    method: row.method || '',
    expectedStatus: Number(row.expected_status) || 0,
    intervalSeconds: Number(row.interval_seconds),
    timeoutSeconds: Number(row.timeout_seconds),
    retries: Number(row.retries),
    notifyEnabled: Boolean(row.notify_enabled),
    enabled: Boolean(row.enabled),
    lastCheckedAt: row.last_checked_at || null,
    lastResponseMs:
      row.last_response_ms === null || row.last_response_ms === undefined
        ? null
        : Number(row.last_response_ms),
    lastErrorType: row.last_error_type || '',
    lastFailureReason: row.last_failure_reason || '',
    lastHttpStatus: Number(row.last_http_status) || 0,
    certExpiresAt: row.cert_expires_at || null,
    assertionCount: assertionCountOf(assertions),
    // 断言值只在详情/编辑器返回；列表只给数量（prep SEC-05）。
    assertions: detail ? assertions : null,
    maintenance: window ? { title: window.title, endsAt: window.endsAt } : null,
    availability24h: state.store.availability(row.id, day),
    availability30d: state.store.availability(row.id, month),
    heartbeats: state.store.listRecentHeartbeats(row.id, 50),
  };
}

function lastNotificationOf(row: MonitorRow) {
  const result = LAST_NOTIFICATION_RESULTS.has(row.last_notify_result)
    ? row.last_notify_result
    : 'none';
  return { result, detail: row.last_notify_detail || '', at: row.last_notified_at || null };
}

function notifyMissing(state: MonitorServiceState, rows: MonitorRow[]): boolean {
  const anyNotify = rows.some((row) => row.enabled && row.notify_enabled);
  if (!anyNotify || !state.crypto.keyPresent) return false;
  return !state.store.hasServiceDownChannel();
}

function statusPageState(state: MonitorServiceState) {
  const settings = state.statusPageStore.readStatusPageSettings();
  return {
    enabled: Boolean(settings.enabled),
    tokenRequired: Boolean(settings.tokenRequired),
    path: settings.slug ? `/status/${settings.slug}` : '',
    tokenHint: settings.tokenHint || '',
  };
}

function requireRow(state: MonitorServiceState, id: unknown): MonitorRow {
  const row = state.store.getMonitorRow(Number(id));
  if (!row) throw new HttpError(404, '监控项不存在', { code: 'not_found' });
  return row;
}

function assertNameAvailable(
  state: MonitorServiceState,
  name: string,
  excludeId: unknown = null,
): void {
  const existing = state.store.findMonitorByNameKey(nameKeyOf(name));
  if (existing && Number(existing.id) !== Number(excludeId)) {
    throw conflict('监控名称已存在（不区分大小写）');
  }
}

function listMonitors(state: MonitorServiceState, { pageSize, offset }: MonitorListQuery) {
  const rows = state.store.listMonitorRows();
  const items = rows.map((row) => buildMonitorItem(state, row));
  return {
    items: items.slice(offset, offset + pageSize),
    total: rows.length,
    summary: buildMonitorsSummary(rows),
    pingSupported: Boolean(state.pingCapability?.supported),
    notifyMissing: notifyMissing(state, rows),
    statusPage: statusPageState(state),
  };
}

function getMonitor(state: MonitorServiceState, id: unknown) {
  const row = requireRow(state, id);
  return {
    view: buildMonitorItem(state, row, { detail: true }),
    chart: state.store.chartSeries(row.id, nowMs(state)),
    lastNotification: lastNotificationOf(row),
    row,
  };
}

async function createMonitor(state: MonitorServiceState, input: MonitorInput) {
  const name = validateName(input.name);
  if (name.error) throw validationFailed(name.error, 'body.name', name.error);
  const group = validateGroup(input.group);
  if (group.error) throw validationFailed(group.error, 'body.group', group.error);
  const type = validateType(input.type);
  if (type.error) throw validationFailed(type.error, 'body.type', type.error);
  const options: MonitorOptionsResult = validateMonitorOptions(input);
  if (options.errors.length) throw validationFailed(options.errors[0], 'body', options.errors[0]);
  const assertions = validateAssertions(input.assertions, {
    type: type.value,
    method: options.value.method,
    timeoutSeconds: options.value.timeoutSeconds,
  });
  if (assertions.errors.length) {
    throw validationFailed(
      assertions.errors[0].message,
      assertions.errors[0].path,
      assertions.errors[0].message,
    );
  }
  if (state.store.countMonitors() >= MAX_MONITORS) {
    throw validationFailed(`最多只能创建 ${MAX_MONITORS} 个监控项`, 'body', '超过监控数量上限');
  }
  const nameValue = requiredValue(name.value, '名称');
  const optionsValue = options.value;
  const isHttp = type.value === 'http';
  assertNameAvailable(state, nameValue);
  const resolved = await resolveNewTarget(state, type.value, input.target);
  const enabled = input.enabled === undefined ? true : input.enabled;
  const cipher = encryptFields(state, resolved.canonical, resolved.summary);
  const id = state.store.insertMonitorRow({
    name: nameValue,
    nameKey: nameKeyOf(nameValue),
    type: type.value,
    group: requiredValue(group.value, '分组'),
    targetCipher: cipher.targetCipher,
    targetSummaryCipher: cipher.targetSummaryCipher,
    method: isHttp ? requiredValue(optionsValue.method, 'method') : 'GET',
    expectedStatus: isHttp ? requiredValue(optionsValue.expectedStatus, 'expectedStatus') : 200,
    intervalSeconds: requiredValue(optionsValue.intervalSeconds, 'intervalSeconds'),
    timeoutSeconds: requiredValue(optionsValue.timeoutSeconds, 'timeoutSeconds'),
    retries: requiredValue(optionsValue.retries, 'retries'),
    notifyEnabled: input.notifyEnabled === true,
    enabled,
    status: enabled ? 'pending' : 'paused',
    targetVersion: 1,
    assertionsJson: JSON.stringify(assertions.value),
    nowIso: nowIso(state),
  });
  const row = requireMonitorRow(state.store.getMonitorRow(id));
  return { view: buildMonitorItem(state, row), row };
}

function collectFieldChanges(
  state: MonitorServiceState,
  input: MonitorInput,
  row: MonitorRow,
): { changes: Record<string, SqlValue>; fields: string[] } {
  const changes: Record<string, SqlValue> = {};
  const fields: string[] = [];
  if (input.name !== undefined) {
    const name = validateName(input.name);
    if (name.error) throw validationFailed(name.error, 'body.name', name.error);
    const nameValue = requiredValue(name.value, '名称');
    assertNameAvailable(state, nameValue, row.id);
    changes.name = nameValue;
    changes.name_key = nameKeyOf(nameValue);
    fields.push('name');
  }
  if (input.group !== undefined) {
    const group = validateGroup(input.group);
    if (group.error) throw validationFailed(group.error, 'body.group', group.error);
    changes.group_name = requiredValue(group.value, '分组');
    fields.push('group');
  }
  const options: MonitorOptionsResult = validateMonitorOptions(input, { partial: true });
  if (options.errors.length) throw validationFailed(options.errors[0], 'body', options.errors[0]);
  const mapping = [
    ['intervalSeconds', 'interval_seconds'],
    ['timeoutSeconds', 'timeout_seconds'],
    ['retries', 'retries'],
    ['method', 'method'],
    ['expectedStatus', 'expected_status'],
  ];
  for (const [inputKey, column] of mapping) {
    if (options.value[inputKey] !== undefined) {
      changes[column] = options.value[inputKey];
      fields.push(inputKey);
    }
  }
  if (input.notifyEnabled !== undefined) {
    changes.notify_enabled = input.notifyEnabled ? 1 : 0;
    fields.push('notifyEnabled');
  }
  if (input.assertions !== undefined) {
    applyAssertionsChange(changes, fields, input, row);
  } else {
    // 未提交断言时，method/timeout 变更也必须重校验存量断言（SEC-04 / D2）。
    assertExistingAssertionsCompatible(row, input, changes);
  }
  return { changes, fields };
}

/** 校验并写入提交的断言；上下文取合并后的类型/方法/超时。 */
function applyAssertionsChange(
  changes: Record<string, SqlValue>,
  fields: string[],
  input: MonitorInput,
  row: MonitorRow,
): void {
  const type = input.type === undefined ? row.type : validateType(input.type).value || row.type;
  const method = input.method === undefined ? row.method : input.method;
  const timeoutSeconds =
    input.timeoutSeconds === undefined ? row.timeout_seconds : Number(input.timeoutSeconds);
  const assertions = validateAssertions(input.assertions, { type, method, timeoutSeconds });
  if (assertions.errors.length) {
    throw validationFailed(
      assertions.errors[0].message,
      assertions.errors[0].path,
      assertions.errors[0].message,
    );
  }
  changes.assertions_json = JSON.stringify(assertions.value);
  fields.push('assertions');
}

/** method/timeout 变更时的存量断言一致性校验（HEAD 与阈值 < 超时）。 */
function assertExistingAssertionsCompatible(
  row: MonitorRow,
  input: MonitorInput,
  changes: Record<string, SqlValue>,
): void {
  const nextType = input.type === undefined ? row.type : validateType(input.type).value || row.type;
  if (nextType !== 'http') return;
  const nextMethod = String(changes.method ?? row.method ?? 'GET').toUpperCase();
  const nextTimeout = Number(changes.timeout_seconds ?? row.timeout_seconds);
  const methodChanged = nextMethod !== String(row.method || 'GET').toUpperCase();
  const timeoutChanged = nextTimeout !== Number(row.timeout_seconds);
  if (!methodChanged && !timeoutChanged) return;
  const existing = parseAssertionsJson(row.assertions_json);
  if (methodChanged && nextMethod === 'HEAD' && hasBodyAssertions(existing)) {
    throw validationFailed(
      'HEAD 不支持正文断言，请显式清除正文断言后保存',
      'body.assertions',
      'HEAD 不支持正文断言',
    );
  }
  if (
    timeoutChanged &&
    Number.isInteger(existing.maxResponseMs) &&
    existing.maxResponseMs >= nextTimeout * 1000
  ) {
    throw validationFailed(
      `响应时间阈值需小于超时 ${nextTimeout * 1000} ms`,
      'body.assertions.maxResponseMs',
      '响应时间阈值需小于超时',
    );
  }
}

async function prepareTargetChange(
  state: MonitorServiceState,
  input: MonitorInput,
  row: MonitorRow,
): Promise<TargetChange | null> {
  const typeResult = input.type === undefined ? null : validateType(input.type);
  if (typeResult?.error) throw validationFailed(typeResult.error, 'body.type', typeResult.error);
  const nextType = typeResult ? typeResult.value : row.type;
  const changing =
    (input.type !== undefined && nextType !== row.type) || input.target !== undefined;
  if (!changing) return null;
  if (input.confirmTargetChange !== true) {
    throw conflict('修改类型或目标会清空历史心跳，需确认后重试');
  }
  const rawTarget =
    input.target !== undefined ? String(input.target) : decryptExistingTarget(state, row);
  const resolved = await resolveNewTarget(state, nextType, rawTarget);
  const cipher = encryptFields(state, resolved.canonical, resolved.summary);
  return {
    type: nextType,
    targetCipher: cipher.targetCipher,
    targetSummaryCipher: cipher.targetSummaryCipher,
    clearAssertions: nextType !== row.type,
  };
}

async function updateMonitor(state: MonitorServiceState, id: unknown, input: MonitorInput) {
  const row = requireRow(state, id);
  const { changes, fields } = collectFieldChanges(state, input, row);
  const targetChange = await prepareTargetChange(state, input, row);
  const hasFields = Object.keys(changes).length > 0;
  // 目标替换（清心跳/版本+1）与普通字段同一事务，失败时不留下半套状态。
  if (targetChange || hasFields) {
    state.store.withTransaction(() => {
      if (targetChange) {
        // 类型切换（HTTP → TCP/Ping）清空断言；仅目标变更保留断言语义。
        state.store.replaceMonitorTarget(row.id, { ...targetChange, nowIso: nowIso(state) });
        if (targetChange.clearAssertions) changes.assertions_json = '{}';
      }
      if (hasFields) state.store.updateMonitorRow(row.id, changes);
    });
  }
  if (targetChange) fields.push('type', 'target');
  const updated = requireMonitorRow(state.store.getMonitorRow(row.id));
  return { view: buildMonitorItem(state, updated), row: updated, fields };
}

function removeMonitor(state: MonitorServiceState, id: unknown, confirmName: unknown): MonitorRow {
  const row = requireRow(state, id);
  if (confirmName !== row.name) {
    throw validationFailed('名称不一致，未删除监控项', 'query.confirmName', '名称不一致');
  }
  state.store.deleteMonitorRow(row.id);
  return row;
}

function setEnabled(state: MonitorServiceState, id: unknown, enabled: unknown) {
  const row = requireRow(state, id);
  const changed = enabled !== Boolean(row.enabled);
  if (changed) {
    state.store.setMonitorEnabled(row.id, enabled, {
      status: enabled ? 'pending' : 'paused',
      nowIso: nowIso(state),
    });
  }
  const updated = requireMonitorRow(state.store.getMonitorRow(row.id));
  return { view: buildMonitorItem(state, updated), row: updated, changed };
}

function revealTarget(state: MonitorServiceState, id: unknown) {
  const row = requireRow(state, id);
  return { target: decryptExistingTarget(state, row), row };
}

export function createMonitorServices({
  db,
  crypto,
  clock = Date.now,
  statusPageStore,
  maintenance = null,
  pingCapability = null,
  dnsLookup = undefined,
}: MonitorServiceDeps) {
  if (!db) throw new Error('createMonitorServices 需要 db');
  if (!crypto) throw new Error('createMonitorServices 需要 crypto');
  if (!statusPageStore) throw new Error('createMonitorServices 需要 statusPageStore');
  const store = createMonitorStore({ db, crypto });
  const state: MonitorServiceState = {
    db,
    crypto,
    clock,
    statusPageStore,
    maintenance,
    pingCapability,
    dnsLookup,
    store,
  };
  return {
    store,
    list: (query: MonitorListQuery) => listMonitors(state, query),
    get: (id: unknown) => getMonitor(state, id),
    create: (input: MonitorInput) => createMonitor(state, input),
    update: (id: unknown, input: MonitorInput) => updateMonitor(state, id, input),
    remove: (id: unknown, confirmName: unknown) => removeMonitor(state, id, confirmName),
    setEnabled: (id: unknown, enabled: unknown) => setEnabled(state, id, enabled),
    revealTarget: (id: unknown) => revealTarget(state, id),
    requireRow: (id: unknown) => requireRow(state, id),
    buildMonitorItem: (row: MonitorRow) => buildMonitorItem(state, row),
    metricsEntity: (id: unknown) => store.getMonitorRow(Number(id)),
    buildMonitorsSummary,
    statusPageState: () => statusPageState(state),
  };
}
