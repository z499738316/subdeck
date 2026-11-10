import type { McpToken } from '@/lib/api-types';

export const TOKEN_STATUS_LABELS: Record<string, string> = {
  active: '有效',
  expired: '已过期',
  revoked: '已撤销',
};

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger' | 'info';

export function tokenTone(status: string | undefined): BadgeTone {
  if (status === 'active') return 'success';
  if (status === 'expired') return 'warn';
  if (status === 'revoked') return 'danger';
  return 'neutral';
}

export function isActiveToken(token: McpToken): boolean {
  return (token.status ?? 'active') === 'active';
}

/** D-2：最后一个有效 Token 允许撤销，但必须走强确认。 */
export function isLastActiveToken(tokens: McpToken[], target: McpToken): boolean {
  return isActiveToken(target) && tokens.filter(isActiveToken).length === 1;
}

export function canRotateToken(token: McpToken): boolean {
  return isActiveToken(token);
}

export function tokenToolCountLabel(
  token: McpToken,
  profileToolCounts: Record<string, number>,
): string {
  const count = profileToolCounts[token.profile];
  return Number.isFinite(count) ? String(count) : '—';
}

export type ExpiryMode = '90' | '365' | 'permanent' | 'custom';

export interface TokenCreateValues {
  name: string;
  profile: string;
  rateLimit: number;
  expiryMode: ExpiryMode;
  customDays: number;
}

export const TOKEN_EXPIRY_OPTIONS: { value: ExpiryMode; label: string }[] = [
  { value: '90', label: '90 天' },
  { value: '365', label: '365 天' },
  { value: 'permanent', label: '永久' },
  { value: 'custom', label: '自定义' },
];

export const TOKEN_RATE_MIN = 1;
export const TOKEN_RATE_MAX = 600;
export const TOKEN_RATE_DEFAULT = 60;
export const TOKEN_NAME_MAX = 64;

export function defaultTokenValues(profile = 'readonly'): TokenCreateValues {
  return { name: '', profile, rateLimit: TOKEN_RATE_DEFAULT, expiryMode: '365', customDays: 365 };
}

export function validateTokenValues(values: TokenCreateValues): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = values.name.trim();
  if (!name) errors.name = 'Token 名称不能为空';
  else if (name.length > TOKEN_NAME_MAX)
    errors.name = `Token 名称不能超过 ${TOKEN_NAME_MAX} 个字符`;
  if (!values.profile) errors.profile = '请选择 Profile';
  if (
    !Number.isInteger(values.rateLimit) ||
    values.rateLimit < TOKEN_RATE_MIN ||
    values.rateLimit > TOKEN_RATE_MAX
  ) {
    errors.rateLimit = `每分钟限流必须在 ${TOKEN_RATE_MIN}–${TOKEN_RATE_MAX} 之间`;
  }
  if (
    values.expiryMode === 'custom' &&
    (!Number.isInteger(values.customDays) || values.customDays < 1 || values.customDays > 3650)
  ) {
    errors.customDays = '有效期必须是 1–3650 天';
  }
  return errors;
}

export function tokenCreatePayload(values: TokenCreateValues): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: values.name.trim(),
    profile: values.profile,
    rateLimit: values.rateLimit,
  };
  if (values.expiryMode === 'permanent') payload.permanent = true;
  else if (values.expiryMode === 'custom') payload.expiresInDays = values.customDays;
  else payload.expiresInDays = Number(values.expiryMode);
  return payload;
}

export function formatExpiry(expiresAt: string | undefined, permanent?: boolean): string {
  if (permanent || !expiresAt) return '永久';
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
