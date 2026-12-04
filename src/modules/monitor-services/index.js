/*
 * 服务监控模块公共面：列表/详情响应构建、目标加密前检查与创建行结构。
 * handlers、scheduler 与测试都从这里复用同一份口径，避免出现第二套摘要/状态逻辑。
 */
import { HttpError } from '../../errors.js';
import { secretKeyExists } from '../../infra/crypto.js';
import { listChannels } from '../../notifications.js';
import { ensurePingCapability } from './probe-ping.js';
import * as store from './store.js';
import { formatTargetSummary, validateTargetForSave } from './validation.js';

const LAST_NOTIFICATION_RESULTS = new Set(['success', 'failed', 'skipped', 'none']);
const STATUS_PAGE_PATH_PREFIX = '/status-page/';

export function nowIso() {
  return new Date().toISOString();
}

export function nameKeyOf(name) {
  return String(name).toLowerCase();
}

export function effectiveStatus(row) {
  if (!row.enabled || row.status === 'paused') return 'paused';
  return row.status;
}

export function availabilityOf(row, nowMs) {
  const day = new Date(nowMs - 86400_000).toISOString();
  const month = new Date(nowMs - 30 * 86400_000).toISOString();
  return {
    availability24h: store.availability(row.id, day),
    availability30d: store.availability(row.id, month),
  };
}

export function buildMonitorItem(row, nowMs = Date.now()) {
  return {
    id: Number(row.id),
    name: row.name,
    group: row.group_name || '',
    type: row.type,
    status: effectiveStatus(row),
    targetSummary: store.targetSummaryOf(row),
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
    lastHttpStatus: Number(row.last_http_status) || 0,
    certExpiresAt: row.cert_expires_at || null,
    ...availabilityOf(row, nowMs),
    heartbeats: store.listRecentHeartbeats(row.id, 50),
  };
}

export function buildMonitorsSummary(rows) {
  const summary = { total: rows.length, up: 0, down: 0, paused: 0, unsupported: 0, pending: 0 };
  for (const row of rows) summary[effectiveStatus(row)] += 1;
  let overall = 'normal';
  if (summary.down > 0) overall = 'abnormal';
  else if (summary.pending > 0) overall = 'checking';
  else if (summary.up === 0) overall = 'none';
  return { ...summary, overall };
}

export function statusPageState() {
  const settings = store.readStatusPageSettings();
  return {
    enabled: Boolean(settings.enabled),
    tokenRequired: Boolean(settings.tokenRequired),
    path: settings.slug ? `${STATUS_PAGE_PATH_PREFIX}${settings.slug}` : '',
    tokenHint: settings.tokenHint || '',
  };
}

export function notifyMissing(rows) {
  const anyNotify = rows.some((row) => row.enabled && row.notify_enabled);
  if (!anyNotify || !secretKeyExists()) return false;
  return !listChannels().some(
    (channel) =>
      channel.enabled &&
      (channel.events.includes('service_down') || channel.events.includes('service_recovered')),
  );
}

export function lastNotificationOf(row) {
  const result = LAST_NOTIFICATION_RESULTS.has(row.last_notify_result)
    ? row.last_notify_result
    : 'none';
  return { result, detail: row.last_notify_detail || '', at: row.last_notified_at || null };
}

export function assertCanEncrypt() {
  if (!store.canEncryptNewTarget()) {
    throw new HttpError(503, store.MONITOR_SECRET_ERROR_MESSAGE);
  }
}

export function decryptExistingTarget(row) {
  const target = store.decryptMonitorTarget(row);
  if (!target) {
    throw new HttpError(
      503,
      '本地密钥 secret.key 缺失或不可用，无法读取已保存的目标；请恢复备份后重试',
    );
  }
  return target;
}

export async function resolveNewTarget(type, rawTarget) {
  const result = await validateTargetForSave(type, String(rawTarget ?? ''));
  if (!result.ok) throw new HttpError(result.status || 400, result.message);
  if (type === 'ping') {
    const capability = await ensurePingCapability();
    if (!capability.supported) {
      throw new HttpError(400, '当前环境不支持 Ping，可使用 HTTP/TCP 监控');
    }
  }
  assertCanEncrypt();
  return {
    canonical: result.canonical,
    summary: formatTargetSummary(type, result.canonical),
  };
}

export function createRowInput({
  name,
  group,
  type,
  options,
  canonical,
  summary,
  enabled,
  notifyEnabled = false,
}) {
  const cipher = store.encryptTargetFields(canonical, summary);
  return {
    name,
    nameKey: nameKeyOf(name),
    type,
    group,
    targetCipher: cipher.targetCipher,
    targetSummaryCipher: cipher.targetSummaryCipher,
    method: type === 'http' ? options.method : 'GET',
    expectedStatus: type === 'http' ? options.expectedStatus : 200,
    intervalSeconds: options.intervalSeconds,
    timeoutSeconds: options.timeoutSeconds,
    retries: options.retries,
    // 2.10.1 起新建默认不通知；只有显式布尔 true 才开启。
    notifyEnabled: notifyEnabled === true,
    enabled,
    status: enabled ? 'pending' : 'paused',
    targetVersion: 1,
    nowIso: nowIso(),
  };
}

export { getMonitorRow } from './store.js';
