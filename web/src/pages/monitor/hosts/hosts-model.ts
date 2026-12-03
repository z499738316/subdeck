import type { HostItem, HostStatus, HostsSummary } from '@/lib/api-types';
import type { StatusChipTone } from '@/components/common/status-chip';
import {
  formatHostRelative,
  hostGroupLabel,
  hostMemoryPercent,
  hostVirtLabel,
} from './hosts-format';

export * from './hosts-format';

/** 主机卡展示派生、过滤/排序、汇总与表单校验（02-ui §5.4 / §6.6）。 */

export type HostSort = 'name' | 'cpu' | 'memory' | 'lastReport';
export type HostDataState = 'normal' | 'none';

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
}

export function hostMatches(host: HostItem, filter: HostsFilter): boolean {
  const query = filter.q.trim().toLowerCase();
  if (query) {
    const haystack = [host.name, host.group, host.last?.ip ?? ''].join('\n').toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (filter.group === '__none__') {
    if (host.group.trim() !== '') return false;
  } else if (filter.group && host.group !== filter.group) {
    return false;
  }
  if (filter.status && host.status !== filter.status) return false;
  return true;
}

export function filterHosts(hosts: HostItem[], filter: HostsFilter): HostItem[] {
  return hosts.filter((host) => hostMatches(host, filter));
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
