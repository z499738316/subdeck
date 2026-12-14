import net from 'node:net';
import { HttpError } from '../../infra/errors.js';

/*
 * 主机管理/上报的输入校验（唯一实现）。
 *
 * 规则来源：01 §6.4（上报白名单）、§7.1（名称/分组/到期/标签）、§7.4（安装基地址）。
 * - 名称/分组/标签/系统字段按文本处理，拒绝 C0/DEL 控制字符；
 * - 上报只接受 own-key 白名单，逐字段读取，不 spread、不 Object.assign；
 * - 到期时间只接受 1970-01-01–2100-12-31 的真实日期。
 */

export const HOST_NAME_MAX = 32;
export const HOST_GROUP_MAX = 20;
export const HOST_TAG_MAX_COUNT = 3;
export const HOST_TAG_MAX_LENGTH = 16;

export const REPORT_BODY_LIMIT = 32 * 1024;
export const REPORT_MIN_INTERVAL_MS = 15_000;
export const REPORT_TS_PAST_SECONDS = 600;
export const REPORT_TS_FUTURE_SECONDS = 60;
export const VIRT_TYPES: Set<string> = new Set(['kvm', 'lxc', 'docker', 'physical', 'unknown']);

// 主机资源告警默认值与合法区间（4.5.0；服务端为准，前端同口径）。
export const HOST_ALERT_DEFAULTS = Object.freeze({
  alertCpuPct: 90,
  alertMemoryPct: 90,
  alertDiskPct: 90,
  alertLoadPerCore: 2,
  alertDurationMinutes: 5,
});
export const HOST_ALERT_PCT_MIN = 1;
export const HOST_ALERT_PCT_MAX = 100;
export const HOST_ALERT_LOAD_MIN = 0.1;
export const HOST_ALERT_LOAD_MAX = 100;
export const HOST_ALERT_DURATION_MIN = 1;
export const HOST_ALERT_DURATION_MAX = 60;

type JsonObject = Record<string, unknown>;

interface HostCreateFields {
  name: string;
  group: string;
  expiresAt: string | null;
  tags: string[];
}

interface HostUpdateFields {
  name?: string;
  group?: string;
  expiresAt?: string | null;
  tags?: string[];
  autoUpdate?: boolean;
  alertEnabled?: boolean;
  alertCpuPct?: number;
  alertMemoryPct?: number;
  alertDiskPct?: number;
  alertLoadPerCore?: number;
  alertDurationMinutes?: number;
  [field: string]: unknown;
}

interface UpgradeResultFields {
  status: 'success' | 'failed';
  from: string;
  to: string;
  error: string;
}

interface ReportSampleFields {
  cpuPct: number;
  memTotalBytes: number;
  memUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  netRxTotalBytes: number;
  netTxTotalBytes: number;
  load1: number;
  load5: number;
  load15: number;
  uptimeSeconds: number;
  ip: string;
}

interface ReportSnapshotFields extends ReportSampleFields {
  cpuCores: number | null;
  os: string;
  osVersion: string;
  arch: string;
  virt: string | null;
  latencyMs: number | null;
  packetLossPct: number | null;
}

interface ReportPayloadFields {
  ts: number;
  agentVersion?: string;
  upgradeResult: UpgradeResultFields | null;
  sample: ReportSampleFields;
  snapshot: ReportSnapshotFields;
}

const REPORT_FIELDS = new Set([
  'ts',
  'cpu_pct',
  'load1',
  'load5',
  'load15',
  'mem_total_bytes',
  'mem_used_bytes',
  'disk_total_bytes',
  'disk_used_bytes',
  'net_rx_total_bytes',
  'net_tx_total_bytes',
  'uptime_seconds',
  'os',
  'os_version',
  'arch',
  'ip',
  'agent_version',
  'cpu_cores',
  'virt',
  'latency_ms',
  'packet_loss_pct',
  'upgrade_result',
]);

/**
 * 升级结果上报（2.9.0，01 §4.3）：只接受 own-key 白名单与枚举错误码。
 * 非法/多余键/错误类型整条忽略（返回 null），绝不让结果字段改变上报状态码。
 */
export const UPGRADE_ERROR_CODES: Set<string> = new Set([
  'download_failed',
  'timeout',
  'size_exceeded',
  'hash_mismatch',
  'signature_invalid',
  'version_mismatch',
  'arch_mismatch',
  'origin_invalid',
  'permission_denied',
  'disk_full',
  'replace_failed',
  'exec_failed',
  'internal_error',
]);
const UPGRADE_RESULT_FIELDS = new Set(['from', 'to', 'status', 'error']);
// 与升级判定同一口径：严格三段十进制，拒绝前导零与超长数字。
const STRICT_VERSION_PATTERN = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

// eslint-disable-next-line no-control-regex -- 有意匹配 C0 控制字符与 DEL，按规则拒绝
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function charLength(text: string): number {
  return [...text].length;
}

function assertNoControlChars(value: string, label: string): void {
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw new HttpError(400, `${label}包含非法字符`);
  }
}

export function hostNameKey(name: string): string {
  return String(name).trim().toLowerCase();
}

export function normalizeHostName(raw: unknown): string {
  if (typeof raw !== 'string') throw new HttpError(400, '主机名称必须是字符串');
  assertNoControlChars(raw, '主机名称');
  const name = raw.trim();
  const length = charLength(name);
  if (length < 1 || length > HOST_NAME_MAX) {
    throw new HttpError(400, `主机名称需为 1–${HOST_NAME_MAX} 个字符`);
  }
  return name;
}

export function normalizeHostGroup(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw new HttpError(400, '分组必须是字符串');
  assertNoControlChars(raw, '分组');
  const group = raw.trim();
  if (charLength(group) > HOST_GROUP_MAX) {
    throw new HttpError(400, `分组最多 ${HOST_GROUP_MAX} 个字符`);
  }
  return group;
}

function isValidHostDate(text: string): boolean {
  const match = DATE_PATTERN.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 2100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function normalizeHostExpiresAt(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new HttpError(400, '到期时间格式应为 YYYY-MM-DD');
  assertNoControlChars(raw, '到期时间');
  const text = raw.trim();
  if (text === '') return null;
  if (!isValidHostDate(text)) {
    throw new HttpError(400, '到期时间需为 1970-01-01 至 2100-12-31 之间的有效日期');
  }
  return text;
}

export function normalizeHostTags(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, '标签必须是数组');
  const items: unknown[] = raw;
  if (items.length > HOST_TAG_MAX_COUNT) {
    throw new HttpError(400, `标签最多 ${HOST_TAG_MAX_COUNT} 个`);
  }
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') throw new HttpError(400, '标签必须是字符串');
    assertNoControlChars(item, '标签');
    const tag = item.trim();
    const length = charLength(tag);
    if (length < 1 || length > HOST_TAG_MAX_LENGTH) {
      throw new HttpError(400, `每个标签需为 1–${HOST_TAG_MAX_LENGTH} 个字符`);
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) throw new HttpError(400, '标签不能重复');
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

function requireObject(body: unknown): JsonObject {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '请求体不合法');
  }
  return body as JsonObject;
}

function hasOwn(source: JsonObject, key: string): boolean {
  return Object.hasOwn(source, key);
}

export function normalizeHostCreate(body: unknown): HostCreateFields {
  const source = requireObject(body);
  const name = normalizeHostName(source.name);
  const group = hasOwn(source, 'group') ? normalizeHostGroup(source.group) : '';
  const expiresAt = hasOwn(source, 'expiresAt') ? normalizeHostExpiresAt(source.expiresAt) : null;
  const tags = hasOwn(source, 'tags') ? normalizeHostTags(source.tags) : [];
  return { name, group, expiresAt, tags };
}

/** 编辑只校验请求里出现的字段；未出现的字段保持原值。 */
export function normalizeHostUpdate(body: unknown): HostUpdateFields {
  const source = requireObject(body);
  const changes: HostUpdateFields = {};
  if (hasOwn(source, 'name')) changes.name = normalizeHostName(source.name);
  if (hasOwn(source, 'group')) changes.group = normalizeHostGroup(source.group);
  if (hasOwn(source, 'expiresAt')) changes.expiresAt = normalizeHostExpiresAt(source.expiresAt);
  if (hasOwn(source, 'tags')) changes.tags = normalizeHostTags(source.tags);
  if (hasOwn(source, 'autoUpdate')) {
    if (typeof source.autoUpdate !== 'boolean') {
      throw new HttpError(400, '自动升级开关必须是布尔值');
    }
    changes.autoUpdate = source.autoUpdate;
  }
  for (const [field, value] of readAlertChanges(source)) changes[field] = value;
  return changes;
}

/** 十进制判断：放大 10 倍后与最近整数相差小于浮点容差，即最多 1 位小数。 */
function hasAtMostOneDecimal(value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const scaled = value * 10;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

// 告警字段严格校验：拒绝字符串、NaN/Infinity、小数百分比与越界值（SEC-05）。
function readAlertChanges(source: JsonObject): Array<[string, unknown]> {
  const changes: Array<[string, unknown]> = [];
  if (hasOwn(source, 'alertEnabled')) {
    if (typeof source.alertEnabled !== 'boolean') {
      throw new HttpError(400, '资源告警开关必须是布尔值');
    }
    changes.push(['alertEnabled', source.alertEnabled]);
  }
  for (const [field, label] of [
    ['alertCpuPct', 'CPU 使用率'],
    ['alertMemoryPct', '内存使用率'],
    ['alertDiskPct', '磁盘使用率'],
  ]) {
    if (!hasOwn(source, field)) continue;
    const value = source[field];
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < HOST_ALERT_PCT_MIN ||
      value > HOST_ALERT_PCT_MAX
    ) {
      throw new HttpError(400, `${label}需为 ${HOST_ALERT_PCT_MIN}–${HOST_ALERT_PCT_MAX} 的整数`);
    }
    changes.push([field, value]);
  }
  if (hasOwn(source, 'alertLoadPerCore')) {
    const value = source.alertLoadPerCore;
    if (
      typeof value !== 'number' ||
      !hasAtMostOneDecimal(value) ||
      value < HOST_ALERT_LOAD_MIN ||
      value > HOST_ALERT_LOAD_MAX
    ) {
      throw new HttpError(
        400,
        `每核负载需为 ${HOST_ALERT_LOAD_MIN.toFixed(1)}–${HOST_ALERT_LOAD_MAX.toFixed(1)}，最多 1 位小数`,
      );
    }
    changes.push(['alertLoadPerCore', Math.round(value * 10) / 10]);
  }
  if (hasOwn(source, 'alertDurationMinutes')) {
    const value = source.alertDurationMinutes;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < HOST_ALERT_DURATION_MIN ||
      value > HOST_ALERT_DURATION_MAX
    ) {
      throw new HttpError(
        400,
        `连续满足时长需为 ${HOST_ALERT_DURATION_MIN}–${HOST_ALERT_DURATION_MAX} 的整数分钟`,
      );
    }
    changes.push(['alertDurationMinutes', value]);
  }
  return changes;
}

function isStrictVersion(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 32 && STRICT_VERSION_PATTERN.test(value);
}

/** 解析升级结果；非法返回 null（调用方忽略但上报仍 200）。 */
export function parseUpgradeResult(value: unknown): UpgradeResultFields | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const record = value as JsonObject;
  const keys = Object.keys(record);
  if (keys.length < 3 || keys.length > 4) return null;
  if (!keys.every((key) => UPGRADE_RESULT_FIELDS.has(key))) return null;
  const from = hasOwn(record, 'from') ? record.from : undefined;
  const to = hasOwn(record, 'to') ? record.to : undefined;
  const status = hasOwn(record, 'status') ? record.status : undefined;
  if (
    typeof from !== 'string' ||
    !isStrictVersion(from) ||
    typeof to !== 'string' ||
    !isStrictVersion(to)
  ) {
    return null;
  }
  if (status !== 'success' && status !== 'failed') return null;
  const error = hasOwn(record, 'error') ? record.error : '';
  if (typeof error !== 'string' || error.length > 32) return null;
  if (status === 'failed') {
    if (!UPGRADE_ERROR_CODES.has(error)) return null;
  } else if (error !== '') {
    return null;
  }
  return { from, to, status, error: status === 'failed' ? error : '' };
}

/**
 * 安装命令基地址校验已随命令生成移到 install-command.js（normalizeInstallBase），
 * 避免本文件超过 400 行门禁；调用方仍从 install-command.js 导入同一实现。
 */

function requireFiniteNumber(
  value: unknown,
  label: string,
  { min = -Infinity, max = Infinity }: { min?: number; max?: number } = {},
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, `${label}必须是数值`);
  }
  if (value < min || value > max) throw new HttpError(400, `${label}超出允许范围`);
  return value;
}

function requireSafeInteger(
  value: unknown,
  label: string,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number } = {},
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new HttpError(400, `${label}必须是整数`);
  }
  if (value < min || value > max) throw new HttpError(400, `${label}超出允许范围`);
  return value;
}

function requireText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new HttpError(400, `${label}必须是字符串`);
  assertNoControlChars(value, label);
  if (charLength(value) > max) throw new HttpError(400, `${label}最多 ${max} 个字符`);
  return value;
}

function assertReportShape(body: unknown): JsonObject {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  const source = body as JsonObject;
  for (const key of Object.keys(source)) {
    if (!REPORT_FIELDS.has(key)) throw new HttpError(400, '请求体包含未知字段');
  }
  return source;
}

function reportField(body: JsonObject, name: string): unknown {
  return hasOwn(body, name) ? body[name] : undefined;
}

function requireReportField(body: JsonObject, name: string): unknown {
  const value = reportField(body, name);
  if (value === undefined) throw new HttpError(400, `请求体缺少必填字段：${name}`);
  return value;
}

function parseReportResources(body: JsonObject) {
  const memTotalBytes = requireSafeInteger(
    requireReportField(body, 'mem_total_bytes'),
    'mem_total_bytes',
  );
  const memUsedBytes = requireSafeInteger(
    requireReportField(body, 'mem_used_bytes'),
    'mem_used_bytes',
  );
  const diskTotalBytes = requireSafeInteger(
    requireReportField(body, 'disk_total_bytes'),
    'disk_total_bytes',
  );
  const diskUsedBytes = requireSafeInteger(
    requireReportField(body, 'disk_used_bytes'),
    'disk_used_bytes',
  );
  const netRxTotalBytes = requireSafeInteger(
    requireReportField(body, 'net_rx_total_bytes'),
    'net_rx_total_bytes',
  );
  const netTxTotalBytes = requireSafeInteger(
    requireReportField(body, 'net_tx_total_bytes'),
    'net_tx_total_bytes',
  );
  const uptimeSeconds = requireSafeInteger(
    requireReportField(body, 'uptime_seconds'),
    'uptime_seconds',
  );
  if (memUsedBytes > memTotalBytes) throw new HttpError(400, '内存已用量不能大于总量');
  if (diskUsedBytes > diskTotalBytes) throw new HttpError(400, '磁盘已用量不能大于总量');
  return {
    memTotalBytes,
    memUsedBytes,
    diskTotalBytes,
    diskUsedBytes,
    netRxTotalBytes,
    netTxTotalBytes,
    uptimeSeconds,
  };
}

function parseReportCore(body: JsonObject, nowSec: number) {
  const ts = requireSafeInteger(requireReportField(body, 'ts'), 'ts');
  if (ts < nowSec - REPORT_TS_PAST_SECONDS || ts > nowSec + REPORT_TS_FUTURE_SECONDS) {
    throw new HttpError(400, '采样时间戳超出允许窗口');
  }
  const cpuPct = requireFiniteNumber(requireReportField(body, 'cpu_pct'), 'cpu_pct', {
    min: 0,
    max: 100,
  });
  const load1 = requireFiniteNumber(requireReportField(body, 'load1'), 'load1', { min: 0 });
  const load5 = requireFiniteNumber(requireReportField(body, 'load5'), 'load5', { min: 0 });
  const load15 = requireFiniteNumber(requireReportField(body, 'load15'), 'load15', { min: 0 });
  const os = requireText(requireReportField(body, 'os'), 'os', 64);
  const osVersion = requireText(requireReportField(body, 'os_version'), 'os_version', 64);
  const arch = requireText(requireReportField(body, 'arch'), 'arch', 32);
  return {
    ts,
    cpuPct,
    load1,
    load5,
    load15,
    ...parseReportResources(body),
    os,
    osVersion,
    arch,
  };
}

function parseReportOptional(body: JsonObject) {
  let ip = '';
  if (hasOwn(body, 'ip')) {
    const value = body.ip;
    if (typeof value !== 'string' || !net.isIPv4(value) || value.startsWith('127.')) {
      throw new HttpError(400, 'ip 必须是有效的非回环 IPv4 地址');
    }
    ip = value;
  }
  let agentVersion: string | undefined;
  if (hasOwn(body, 'agent_version')) {
    agentVersion = requireText(body.agent_version, 'agent_version', 32);
  }
  let cpuCores: number | null = null;
  if (hasOwn(body, 'cpu_cores')) {
    cpuCores = requireSafeInteger(body.cpu_cores, 'cpu_cores', { min: 1, max: 1024 });
  }
  let virt: string | null = null;
  if (hasOwn(body, 'virt')) {
    const value = body.virt;
    if (typeof value !== 'string' || !VIRT_TYPES.has(value)) {
      throw new HttpError(400, 'virt 取值不合法');
    }
    virt = value;
  }
  let latencyMs: number | null = null;
  if (hasOwn(body, 'latency_ms')) {
    latencyMs = requireSafeInteger(body.latency_ms, 'latency_ms', { min: 0, max: 60000 });
  }
  let packetLossPct: number | null = null;
  if (hasOwn(body, 'packet_loss_pct')) {
    const value = requireFiniteNumber(body.packet_loss_pct, 'packet_loss_pct', {
      min: 0,
      max: 100,
    });
    if (Math.abs(value * 10 - Math.round(value * 10)) > 1e-6) {
      throw new HttpError(400, 'packet_loss_pct 最多一位小数');
    }
    packetLossPct = value;
  }
  return { ip, agentVersion, cpuCores, virt, latencyMs, packetLossPct };
}

/**
 * 上报载荷解析：严格白名单、字段级校验、时间窗校验。
 * 返回 { ts, agentVersion, sample（入库核心列）, snapshot（最后状态摘要） }，
 * 时序（409/429）由调用方在拿到主机行之后判断。
 */
export function parseReportPayload(body: unknown, nowSec: number): ReportPayloadFields {
  const source = assertReportShape(body);
  const core = parseReportCore(source, nowSec);
  const optional = parseReportOptional(source);
  return {
    ts: core.ts,
    agentVersion: optional.agentVersion,
    upgradeResult: parseUpgradeResult(reportField(source, 'upgrade_result')),
    sample: {
      cpuPct: core.cpuPct,
      memTotalBytes: core.memTotalBytes,
      memUsedBytes: core.memUsedBytes,
      diskTotalBytes: core.diskTotalBytes,
      diskUsedBytes: core.diskUsedBytes,
      netRxTotalBytes: core.netRxTotalBytes,
      netTxTotalBytes: core.netTxTotalBytes,
      load1: core.load1,
      load5: core.load5,
      load15: core.load15,
      uptimeSeconds: core.uptimeSeconds,
      ip: optional.ip,
    },
    snapshot: {
      cpuPct: core.cpuPct,
      cpuCores: optional.cpuCores,
      memTotalBytes: core.memTotalBytes,
      memUsedBytes: core.memUsedBytes,
      diskTotalBytes: core.diskTotalBytes,
      diskUsedBytes: core.diskUsedBytes,
      netRxTotalBytes: core.netRxTotalBytes,
      netTxTotalBytes: core.netTxTotalBytes,
      load1: core.load1,
      load5: core.load5,
      load15: core.load15,
      uptimeSeconds: core.uptimeSeconds,
      os: core.os,
      osVersion: core.osVersion,
      arch: core.arch,
      ip: optional.ip,
      virt: optional.virt,
      latencyMs: optional.latencyMs,
      packetLossPct: optional.packetLossPct,
    },
  };
}
