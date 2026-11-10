import type { JsonObject } from '@/lib/api-types';
import type { LampStatus } from '@/components/common/status-lamp';
import { formatCountdown } from '@/lib/format';
import {
  FAMILY_GROUP_MAX,
  FAMILY_INTERVAL_DEFAULT,
  FAMILY_INTERVAL_MAX,
  FAMILY_INTERVAL_MIN,
  FAMILY_NAME_MAX,
  STATUS_SLUG_MAX,
  type ClientLabelRow,
  type ClientRow,
  type FamilyFormErrors,
  type FamilyFormValues,
  type FamilyServiceRow,
  type FamilyServiceStatus,
  type FamilySummary,
} from './services-types';

export * from './services-types';
export * from './services-normalize';

const FAMILY_STATUS_META: Record<FamilyServiceStatus, { label: string; lamp: LampStatus }> = {
  online: { label: '在线', lamp: 'ok' },
  auth: { label: '需登录', lamp: 'warn' },
  error: { label: '异常', lamp: 'error' },
  offline: { label: '离线', lamp: 'error' },
  unknown: { label: '未检查', lamp: 'idle' },
};

const FAMILY_ERROR_TEXT: Record<string, string> = {
  timeout: '连接超时',
  dns: '域名解析失败',
  tls: 'TLS 证书校验失败',
  network: '网络不可达',
  redirect_limit: '重定向次数超过 3 次',
  redirect_blocked: '重定向目标被阻止（内网或云元数据）',
  target_blocked: '目标地址被阻止（内网或云元数据）',
  missing_url: '缺少服务地址',
  probe_failed: '探测失败',
};

const METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.azure.com',
  'instance-data',
]);

/* ------------------------------------------------------------------ */
/* 展示与交互辅助                                                      */
/* ------------------------------------------------------------------ */

export function familyStatusInfo(status: string): { label: string; lamp: LampStatus } {
  return FAMILY_STATUS_META[statusOf(status)];
}

function statusOf(value: unknown): FamilyServiceStatus {
  return value === 'online' ||
    value === 'auth' ||
    value === 'error' ||
    value === 'offline' ||
    value === 'unknown'
    ? value
    : 'unknown';
}

export function familyHostLabel(host: string): string {
  const value = host.trim();
  return value ? `${value}/****` : '地址未设置';
}

export function familyElapsedText(ms: number): string {
  if (ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

export function familyIntervalText(seconds: number): string {
  const value = seconds || FAMILY_INTERVAL_DEFAULT;
  if (value % 3600 === 0) return `${value / 3600} 小时`;
  if (value % 60 === 0) return `${value / 60} 分钟`;
  return `${value} 秒`;
}

export function familyCheckAllLabel(remainingSeconds: number): string {
  return remainingSeconds > 0 ? `全部检查（${formatCountdown(remainingSeconds)}）` : '全部检查';
}

export function familyErrorText(code: string): string {
  return FAMILY_ERROR_TEXT[code] || code;
}

export function groupFamilyServices(
  items: FamilyServiceRow[],
): { name: string; rows: FamilyServiceRow[] }[] {
  const groups = new Map<string, FamilyServiceRow[]>();
  for (const item of items) {
    const key = item.group.trim() || '未分组';
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.entries()].map(([name, rows]) => ({ name, rows }));
}

export function familySummaryMeta(summary: FamilySummary): string {
  const { counts } = summary;
  return `在线 ${counts.online} · 需登录 ${counts.auth} · 异常 ${counts.error} · 离线 ${counts.offline} · 未检查 ${counts.unknown} · 停用 ${counts.disabled}`;
}

export function clientStatusInfo(row: ClientRow): { label: string; lamp: LampStatus } {
  const code = row.lastStatus;
  if (row.statusClass === 'auth' || code === 401 || code === 403) {
    return { label: '需登录', lamp: 'warn' };
  }
  if (row.statusClass === 'ok' || (code >= 200 && code < 400)) {
    return { label: '正常', lamp: 'ok' };
  }
  if (row.statusClass === 'error' || code >= 400) {
    return { label: '异常', lamp: 'error' };
  }
  return { label: '未知', lamp: 'idle' };
}

export function clientFreshness(row: ClientRow, now = Date.now()): string {
  if (!row.latestAt) return '从未';
  if (row.lastStatus >= 400) return '失败';
  const time = new Date(row.latestAt).getTime();
  if (Number.isNaN(time)) return '未知';
  const age = Math.max(0, now - time);
  if (age <= 24 * 3600 * 1000) return '24 小时内';
  if (age <= 7 * 24 * 3600 * 1000) return '7 天内';
  return '超过 7 天';
}

export function statusSlugError(raw: string): string | null {
  const slug = raw.trim();
  if (!slug) return null;
  if (slug.length > STATUS_SLUG_MAX) {
    return `状态页路径不能超过 ${STATUS_SLUG_MAX} 个字符`;
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug)) {
    return '状态页路径只能包含小写字母、数字和短横线，且首尾必须是字母或数字';
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 家庭服务表单                                                        */
/* ------------------------------------------------------------------ */

export function familyFormValues(service: FamilyServiceRow | null): FamilyFormValues {
  return {
    name: service?.name ?? '',
    group: service?.group ?? '',
    url: '',
    intervalSeconds: String(service?.intervalSeconds ?? FAMILY_INTERVAL_DEFAULT),
    allowPrivate: service?.allowPrivate ?? false,
    enabled: service?.enabled ?? true,
  };
}

function metadataBlocked(raw: string): boolean {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return METADATA_HOSTS.has(host) || host.endsWith('.metadata.google.internal');
  } catch {
    return false;
  }
}

export function validateFamilyForm(values: FamilyFormValues, editing: boolean): FamilyFormErrors {
  const errors: FamilyFormErrors = {};
  const name = values.name.trim();
  if (!name) errors.name = '名称不能为空';
  else if (name.length > FAMILY_NAME_MAX) errors.name = `名称不能超过 ${FAMILY_NAME_MAX} 个字符`;
  if (values.group.trim().length > FAMILY_GROUP_MAX) {
    errors.group = `分组不能超过 ${FAMILY_GROUP_MAX} 个字符`;
  }
  const url = values.url.trim();
  if (!url && !editing) {
    errors.url = '服务 URL 不能为空';
  } else if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        errors.url = '服务 URL 只支持 http/https 地址';
      } else if (parsed.username || parsed.password) {
        errors.url = '服务 URL 不能包含账号密码';
      } else if (metadataBlocked(url)) {
        errors.url = '云元数据地址不允许探测';
      }
    } catch {
      errors.url = '服务 URL 不合法';
    }
  }
  const interval = Number(values.intervalSeconds);
  if (
    !Number.isInteger(interval) ||
    interval < FAMILY_INTERVAL_MIN ||
    interval > FAMILY_INTERVAL_MAX
  ) {
    errors.intervalSeconds = `检查间隔需在 ${FAMILY_INTERVAL_MIN}–${FAMILY_INTERVAL_MAX} 秒之间`;
  }
  return errors;
}

export function familyPayload(values: FamilyFormValues, editing: boolean): JsonObject {
  const url = values.url.trim();
  const payload: JsonObject = {
    name: values.name.trim(),
    group: values.group.trim(),
    intervalSeconds: Number(values.intervalSeconds),
    allowPrivate: values.allowPrivate,
    enabled: values.enabled,
  };
  if (!editing || url) payload.url = url;
  return payload;
}

export function mergeClientLabel(
  labels: ClientLabelRow[],
  family: string,
  label: string,
  confirmed: boolean,
): JsonObject[] {
  const source: ClientLabelRow[] = labels.length
    ? labels
    : [{ family, defaultLabel: label, label, confirmed: false, customized: false }];
  const exists = source.some((item) => item.family === family);
  const merged = source.map((item) =>
    item.family === family
      ? { family, label, confirmed }
      : { family: item.family, label: item.label, confirmed: item.confirmed },
  );
  if (!exists) merged.push({ family, label, confirmed });
  return merged;
}
