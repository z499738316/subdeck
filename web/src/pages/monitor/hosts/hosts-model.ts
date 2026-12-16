import type { HostItem, HostStatus, HostsSummary } from '../monitor-types';
import type { StatusChipTone } from '@/components/common/status-chip';
import {
  formatHostDateTime,
  formatHostRelative,
  hostExpiryDays,
  hostGroupLabel,
  hostMemoryPercent,
  hostVirtLabel,
} from './hosts-format';

export * from './hosts-format';

/** 主机卡展示派生、过滤/排序、汇总与表单校验（02-ui §5.4 / §6.6）。 */

export type HostSort = 'name' | 'cpu' | 'memory' | 'lastReport';
export type HostExpiryFilter = '' | 'expired' | 'within7d' | 'unset';
export type HostDataState = 'normal' | 'none';

export const HOST_EXPIRY_FILTERS: readonly Exclude<HostExpiryFilter, ''>[] = [
  'expired',
  'within7d',
  'unset',
];

/** 到期筛选选项（与后端 expiry 枚举及卡片状态同口径；'' 表示全部）。 */
export const HOST_EXPIRY_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'within7d', label: '7 天内到期' },
  { value: 'expired', label: '过期' },
  { value: 'unset', label: '未设置' },
] as const;

export const HOST_STATUS_LABEL: Record<HostStatus, string> = {
  online: '在线',
  offline: '离线',
  pending: '待接入',
};

export const HOST_STATUS_TONE: Record<HostStatus, StatusChipTone> = {
  online: 'success',
  offline: 'danger',
  pending: 'info',
};

export function hostStatusLabel(status: HostStatus): string {
  return HOST_STATUS_LABEL[status];
}

export function hostStatusTone(status: HostStatus): StatusChipTone {
  return HOST_STATUS_TONE[status];
}

export const HOST_STATUS_ORDER: Record<HostStatus, number> = {
  online: 0,
  pending: 1,
  offline: 2,
};

const EXPIRY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const EXPIRY_MIN = '1970-01-01';
const EXPIRY_MAX = '2100-12-31';
const TAG_MAX_COUNT = 3;
const TAG_MAX_LENGTH = 16;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function hostHasSample(host: HostItem): boolean {
  return host.status !== 'pending' && host.last !== null;
}

export function hostDataState(host: HostItem): HostDataState {
  return hostHasSample(host) ? 'normal' : 'none';
}

const HOST_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

export type HostVersion = readonly [number, number, number];

/** 严格三段十进制版本；`v2.8.1`、`2.8`、`2.8.1-beta`、`unknown`、空串均视为非法。 */
export function parseHostVersion(value: string | null | undefined): HostVersion | null {
  if (typeof value !== 'string') return null;
  const match = value.match(HOST_VERSION_PATTERN);
  if (!match) return null;
  const parts: HostVersion = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every((part) => Number.isSafeInteger(part)) ? parts : null;
}

export function compareHostVersion(a: string, b: string): number {
  const left = parseHostVersion(a);
  const right = parseHostVersion(b);
  if (!left || !right) return 0;
  for (let index = 0; index < 3; index += 1) {
    const diff = left[index] - right[index];
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 主机最近上报的合法版本；缺失/非法返回 null，不回显原始值。 */
export function hostAgentVersionText(host: HostItem): string | null {
  const version = host.agentVersion?.trim();
  return parseHostVersion(version) ? version : null;
}

export interface HostUpgrade {
  current: string;
  latest: string;
}

/** 仅当双方版本合法且当前低于最新时返回升级信息；同/高/未知/待接入返回 null。 */
export function hostUpgrade(
  host: HostItem,
  latestVersion: string | null | undefined,
): HostUpgrade | null {
  const current = hostAgentVersionText(host);
  const latest = parseHostVersion(latestVersion) ? (latestVersion as string) : null;
  if (!current || !latest) return null;
  return compareHostVersion(current, latest) < 0 ? { current, latest } : null;
}

/** 采集器支持自动升级的最低版本；前端能力阈值，不读取 package.json。 */
export const HOST_AUTO_UPDATE_MIN_VERSION = '2.9.0';

/** 仅当 agentVersion 合法且 ≥ 2.9.0 时支持自动升级；缺失/非法/更低一律不支持。 */
export function hostSupportsAutoUpdate(host: HostItem): boolean {
  const version = hostAgentVersionText(host);
  return version !== null && compareHostVersion(version, HOST_AUTO_UPDATE_MIN_VERSION) >= 0;
}

/** 服务端开关值；缺失（旧响应防御）按关闭处理。 */
export function hostAutoUpdateEnabled(host: HostItem): boolean {
  return host.autoUpdate === true;
}

export type HostLastUpgradeResult = 'none' | 'success' | 'failed';

/** 最近升级结果；缺失/非法按无记录处理。 */
export function hostLastUpgradeResult(host: HostItem): HostLastUpgradeResult {
  const result = host.lastUpgrade?.result;
  return result === 'success' || result === 'failed' ? result : 'none';
}

/** 错误码中文映射（唯一来源）：internal_error 与未知码统一「未知原因」，不回显原始值。 */
const HOST_AUTO_UPDATE_ERROR_LABELS: Record<string, string> = {
  download_failed: '下载失败',
  timeout: '下载超时',
  size_exceeded: '文件超限',
  hash_mismatch: '哈希校验失败',
  signature_invalid: '签名校验失败',
  version_mismatch: '版本不匹配',
  arch_mismatch: '架构不匹配',
  origin_invalid: '地址非 HTTPS 或跨源',
  permission_denied: '无写入或执行权限',
  disk_full: '磁盘空间不足',
  replace_failed: '替换失败',
  exec_failed: '新版本无法执行',
  internal_error: '未知原因',
};

export function hostAutoUpdateErrorLabel(code: string | null | undefined): string {
  if (typeof code !== 'string') return '未知原因';
  return HOST_AUTO_UPDATE_ERROR_LABELS[code] ?? '未知原因';
}

function isKnownAutoUpdateError(code: string): boolean {
  return Object.hasOwn(HOST_AUTO_UPDATE_ERROR_LABELS, code);
}

/** 版本只展示严格三段值，非法值兜底 —，避免回显任意服务端文本。 */
function safeUpgradeVersion(value: string | null | undefined): string {
  return typeof value === 'string' && parseHostVersion(value) ? value : '—';
}

/** 最近升级一行：无记录/成功/失败（未知码显示「升级失败（未知原因）」）。 */
export function hostLastUpgradeText(host: HostItem): string {
  const record = host.lastUpgrade;
  const result = hostLastUpgradeResult(host);
  if (!record || result === 'none') return '最近：暂无升级记录';
  const time = formatHostDateTime(record.at);
  if (result === 'success') {
    return `最近：升级成功 · ${safeUpgradeVersion(record.from)} → ${safeUpgradeVersion(record.to)} · ${time}`;
  }
  const code = record.error?.trim();
  if (code && isKnownAutoUpdateError(code) && code !== 'internal_error') {
    return `最近：升级失败 · ${hostAutoUpdateErrorLabel(code)} · ${time}`;
  }
  return `最近：升级失败（未知原因） · ${time}`;
}

/** 最近升级一行 title：全文；失败且为已知枚举码时追加错误码（不含其它原始值）。 */
export function hostLastUpgradeTitle(host: HostItem): string {
  const text = hostLastUpgradeText(host);
  const code = host.lastUpgrade?.error?.trim();
  if (hostLastUpgradeResult(host) === 'failed' && code && isKnownAutoUpdateError(code)) {
    return `${text}（错误码 ${code}）`;
  }
  return text;
}

/** 卡片标记 title：关只用「自动升级关」；开时补充最近结果。 */
export function hostAutoUpdateCardTitle(host: HostItem): string {
  if (!hostAutoUpdateEnabled(host)) return '自动升级关';
  const record = host.lastUpgrade;
  const result = hostLastUpgradeResult(host);
  if (!record || result === 'none') return '自动升级开 · 暂无升级记录';
  const time = formatHostDateTime(record.at);
  if (result === 'success') {
    return `自动升级开 · 最近升级成功：${safeUpgradeVersion(record.from)} → ${safeUpgradeVersion(record.to)}（${time}）`;
  }
  return `自动升级开 · 最近升级失败：${hostAutoUpdateErrorLabel(record.error)}（${time}）`;
}

/** 系统行：待接入 / 无数据 / 正常；virt 单独渲染以便测试与 title。 */
export function hostSystemLine(host: HostItem): { prefix: string; virt: string; line: string } {
  if (host.status === 'pending') {
    return { prefix: '等待首次上报 · ', virt: '—', line: '等待首次上报 · —' };
  }
  if (!host.last) return { prefix: '未知 · — · ', virt: '—', line: '未知 · — · —' };
  const os = host.last.os?.trim() || '未知';
  const version = host.last.osVersion?.trim();
  const arch = host.last.arch?.trim() || '—';
  const virt = hostVirtLabel(host.last.virt);
  return {
    prefix: `${version ? `${os} ${version}` : os} · ${arch} · `,
    virt,
    line: `${version ? `${os} ${version}` : os} · ${arch} · ${virt}`,
  };
}

export function hostIpLine(host: HostItem): string {
  if (host.status === 'pending') return `${hostGroupLabel(host.group)} · 尚无上报`;
  const ip = host.last?.ip?.trim() || '—';
  return `上报 IP ${ip} · ${hostGroupLabel(host.group)}`;
}

export function hostDiskMount(host: HostItem): string {
  if (!host.last) return '—';
  return host.last.os?.toLowerCase().startsWith('dsm') ? '系统卷 /volume1' : '根分区 /';
}

export interface HostsFilter {
  q: string;
  group: string;
  status: HostStatus | '';
  tag?: string;
  expiry?: HostExpiryFilter;
}

/** 标签精确匹配；空字符串视为不筛选。 */
export function hostMatchesTag(host: HostItem, tag: string): boolean {
  return !tag || host.tags.includes(tag);
}

/** 到期筛选谓词：7 天内含今天（自然日差 0..7），过期 <0，未设置为无/非法日期。 */
export function hostMatchesExpiry(
  host: HostItem,
  expiry: HostExpiryFilter | undefined,
  now: Date = new Date(),
): boolean {
  if (!expiry) return true;
  const days = hostExpiryDays(host.expiresAt, now);
  if (expiry === 'unset') return days === null;
  if (days === null) return false;
  if (expiry === 'expired') return days < 0;
  return days >= 0 && days <= 7;
}

export function hostMatches(host: HostItem, filter: HostsFilter, now: Date = new Date()): boolean {
  const query = filter.q.trim().toLowerCase();
  if (query) {
    const haystack = [host.name, host.group, host.last?.ip ?? '', ...host.tags]
      .join('\n')
      .toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (filter.group === '__none__') {
    if (host.group.trim() !== '') return false;
  } else if (filter.group && host.group !== filter.group) {
    return false;
  }
  if (filter.status && host.status !== filter.status) return false;
  if (!hostMatchesTag(host, filter.tag ?? '')) return false;
  return hostMatchesExpiry(host, filter.expiry, now);
}

export function filterHosts(
  hosts: HostItem[],
  filter: HostsFilter,
  now: Date = new Date(),
): HostItem[] {
  return hosts.filter((host) => hostMatches(host, filter, now));
}

function compareName(a: HostItem, b: HostItem): number {
  return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' });
}

function compareDescNullLast(a: number | null | undefined, b: number | null | undefined): number {
  const aMissing = !isFiniteNumber(a);
  const bMissing = !isFiniteNumber(b);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return b - a;
}

export function sortHosts(hosts: HostItem[], sort: HostSort | ''): HostItem[] {
  const sorted = [...hosts];
  sorted.sort((a, b) => {
    let result = 0;
    if (!sort) result = HOST_STATUS_ORDER[a.status] - HOST_STATUS_ORDER[b.status];
    else if (sort === 'cpu') result = compareDescNullLast(a.last?.cpuPct, b.last?.cpuPct);
    else if (sort === 'memory')
      result = compareDescNullLast(hostMemoryPercent(a.last), hostMemoryPercent(b.last));
    else if (sort === 'lastReport') {
      const aTime = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : null;
      const bTime = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : null;
      result = compareDescNullLast(aTime, bTime);
    }
    return result || compareName(a, b);
  });
  return sorted;
}

export function hostGroupOptions(hosts: HostItem[]): string[] {
  const names = new Set<string>();
  for (const host of hosts) {
    const group = host.group.trim();
    if (group) names.add(group);
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function summarizeHosts(hosts: HostItem[]): HostsSummary {
  const online = hosts.filter((host) => host.status === 'online');
  const avg = (pick: (host: HostItem) => number | null) => {
    const values = online.map(pick).filter(isFiniteNumber);
    if (!values.length) return null;
    return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  };
  const total = (pick: (host: HostItem) => number | null) => {
    const values = online.map(pick).filter(isFiniteNumber);
    return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  return {
    total: hosts.length,
    online: online.length,
    offline: hosts.filter((host) => host.status === 'offline').length,
    pending: hosts.filter((host) => host.status === 'pending').length,
    avgCpu: avg((host) => host.last?.cpuPct ?? null),
    avgMemory: avg((host) => hostMemoryPercent(host.last)),
    netUp: total((host) => host.rateUp),
    netDown: total((host) => host.rateDown),
  };
}

function textLength(value: string): number {
  return [...value].length;
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function validateHostName(raw: string, otherNames: string[]): string | null {
  const name = raw.trim();
  if (!name) return '请输入主机名称';
  if (hasControlChars(name)) return '名称包含非法字符';
  if (textLength(name) > 32) return '名称最多 32 个字符';
  const lower = name.toLowerCase();
  if (otherNames.some((other) => other.trim().toLowerCase() === lower)) return '名称重复，请换一个';
  return null;
}

export function validateHostGroup(raw: string): string | null {
  const group = raw.trim();
  if (hasControlChars(group)) return '分组包含非法字符';
  if (textLength(group) > 20) return '分组最多 20 个字符';
  return null;
}

export function validateHostExpiry(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  const match = value.match(EXPIRY_PATTERN);
  if (!match) return '日期格式应为 YYYY-MM-DD';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return '请输入有效日期';
  }
  if (value < EXPIRY_MIN || value > EXPIRY_MAX) return '日期需在 1970/01/01–2100/12/31 之间';
  return null;
}

export function normalizeHostTags(tags: string[]): string[] {
  const result: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    if (!tag || textLength(tag) > TAG_MAX_LENGTH || hasControlChars(tag)) continue;
    if (result.some((item) => item.toLowerCase() === tag.toLowerCase())) continue;
    result.push(tag);
  }
  return result;
}

export interface TagDraftResult {
  ok: boolean;
  tag?: string;
  error?: string;
}

export function validateTagDraft(raw: string, existing: string[]): TagDraftResult {
  const tag = raw.trim();
  if (existing.length >= TAG_MAX_COUNT) return { ok: false, error: '最多 3 个标签' };
  if (hasControlChars(tag)) return { ok: false, error: '标签包含非法字符' };
  if (!tag || textLength(tag) > TAG_MAX_LENGTH) return { ok: false, error: '标签 1–16 个字符' };
  if (existing.some((item) => item.trim().toLowerCase() === tag.toLowerCase())) {
    return { ok: false, error: '标签重复，请换一个' };
  }
  return { ok: true, tag };
}

export function validateHostTags(tags: string[]): string | null {
  if (tags.length > TAG_MAX_COUNT) return '最多 3 个标签';
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = raw.trim();
    if (hasControlChars(tag)) return '标签包含非法字符';
    if (!tag || textLength(tag) > TAG_MAX_LENGTH) return '标签 1–16 个字符';
    const lower = tag.toLowerCase();
    if (seen.has(lower)) return '标签重复，请换一个';
    seen.add(lower);
  }
  return null;
}

export function hostTagsTitle(tags: string[]): string {
  return tags.length ? tags.join('、') : '标签 —';
}

export function hostTagsForCard(tags: string[]): string[] {
  return normalizeHostTags(tags).slice(0, TAG_MAX_COUNT);
}

/** 可选区是否已有可展示内容（采集值或手填值）。 */
export function hostOptionalState(host: HostItem): 'ready' | 'empty' {
  return hostHasSample(host) || Boolean(host.expiresAt) || host.tags.length > 0 ? 'ready' : 'empty';
}

/** 探测条格数：3 格；未执行 0 填充，0 响应 3 格丢失。 */
export function hostProbeCounts(host: HostItem): { received: number; lost: number } {
  if (!hostHasSample(host)) return { received: 0, lost: 0 };
  const loss = host.last?.packetLossPct;
  const latency = host.last?.latencyMs;
  if (!isFiniteNumber(loss)) {
    return isFiniteNumber(latency) ? { received: 3, lost: 0 } : { received: 0, lost: 0 };
  }
  const received = Math.round(3 * (1 - Math.min(100, Math.max(0, loss)) / 100));
  return { received, lost: 3 - received };
}

export function hostProbeTitle(received: number, lost: number): string {
  if (received === 0 && lost === 0) return '延迟探测未执行或当前环境不支持';
  if (lost === 3) return '本周期 3 个 ICMP echo 无响应';
  return `本周期收到 ${received} 个 ICMP echo，丢失 ${lost} 个`;
}

export function hostLastReportText(host: HostItem, now = Date.now()): string {
  if (host.status === 'pending' || !host.lastSeenAt) return '尚未上报';
  const relative = formatHostRelative(host.lastSeenAt, now);
  return host.status === 'offline' ? `最后上报 ${relative} · 数据陈旧` : `最后上报 ${relative}`;
}
