import type { BackupRun, ServerTimezone } from './backup-model';

export const CATEGORY_LABELS: Record<string, string> = {
  auth: '认证失败',
  not_found: '目录不存在或无权限',
  too_large: '包超过远程限制',
  rate_limited: '远程限流',
  server: '远程服务异常',
  network: '网络或证书错误',
  timeout: '远程操作超时',
  unsafe_redirect: '重定向地址被拒绝',
  list_failed: '远程列表读取失败',
  delete_failed: '远程清理失败',
  disk_full: '磁盘空间不足',
  permission: '目录不可写',
  busy: '数据库繁忙',
  key_missing: '密钥缺失或不匹配',
  integrity: '完整性校验失败',
  snapshot: '快照失败',
  limit: '备份大小或数量超限',
  passphrase_missing: '加密口令未配置',
  passphrase_weak: '加密口令不满足要求',
  encrypt_failed: '加密失败',
  interrupted: '运行中断',
  unknown: '未知错误',
};

export function categoryLabel(category: string | null): string {
  if (!category) return '未知错误';
  return CATEGORY_LABELS[category] ?? '未知错误';
}

export function basenameOf(filename: BackupRun['filename']): string {
  const base = (filename ?? '').split(/[\\/]/).pop() ?? '';
  return base || '未生成文件';
}

export function timezoneLabel(timezone: ServerTimezone): string {
  return `${timezone.name} (UTC${timezone.offset})`;
}

function padPart(value: string): string {
  return value.padStart(2, '0');
}

export function formatServerDateTime(value: string | null, timeZone: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    const formatter = new Intl.DateTimeFormat('zh-CN', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = Object.fromEntries(
      formatter.formatToParts(date).map((part) => [part.type, part.value]),
    );
    const hour = parts.hour === '24' ? '00' : parts.hour;
    return `${parts.year}-${padPart(parts.month)}-${padPart(parts.day)} ${padPart(hour)}:${padPart(parts.minute)}`;
  } catch {
    return '—';
  }
}
