import { z } from 'zod';
import type { PatTokenCreateRequest, PatTokenView } from '@/lib/contracts/generated';
import type { StatusChipTone } from '@/components/common/status-chip';
import { errorMessage, fieldErrorMap } from '@/lib/errors';

export const ACCESS_TOKEN_NAME_MAX = 40;
export const ACCESS_TOKEN_MAX = 50;
export const ACCESS_TOKEN_MASK = 'pat_****';
export const ACCESS_TOKEN_LIMIT_TEXT = '达到 50 枚上限；吊销不用的令牌后再新建。';

export type AccessTokenStatus = 'active' | 'expired' | 'revoked';
export type AccessTokenPermission = 'readonly' | 'readwrite';

export const STATUS_LABELS: Record<AccessTokenStatus, string> = {
  active: '有效',
  expired: '已过期',
  revoked: '已吊销',
};

export const STATUS_TONES: Record<AccessTokenStatus, StatusChipTone> = {
  active: 'success',
  expired: 'warn',
  revoked: 'neutral',
};

export const PERMISSION_LABELS: Record<AccessTokenPermission, string> = {
  readonly: '只读',
  readwrite: '读写',
};

export const PERMISSION_TONES: Record<AccessTokenPermission, 'neutral' | 'info'> = {
  readonly: 'neutral',
  readwrite: 'info',
};

// eslint-disable-next-line no-control-regex -- 与服务端一致：拒绝 C0/DEL、格式与代理字符
const FORBIDDEN_NAME = /[\u0000-\u001f\u007f]|\p{Cf}|\p{Cs}/u;

/** 状态推导 revoked > expired > active；服务端 status 只作兜底。 */
export function tokenStatusOf(item: PatTokenView, now = Date.now()): AccessTokenStatus {
  if (item.revokedAt) return 'revoked';
  if (item.expiresAt) {
    const expires = Date.parse(item.expiresAt);
    if (Number.isFinite(expires) && now >= expires) return 'expired';
  }
  if (item.status === 'revoked' || item.status === 'expired') return item.status;
  return 'active';
}

export function activeCountOf(items: PatTokenView[]): number {
  return items.filter((item) => tokenStatusOf(item) !== 'revoked').length;
}

export function permissionLabel(permission: string): string {
  return PERMISSION_LABELS[permission as AccessTokenPermission] || permission;
}

export function statusLabel(item: PatTokenView): string {
  return STATUS_LABELS[tokenStatusOf(item)];
}

/** 吊销确认文案：有效令牌强调立即 401；过期令牌强调释放名额。 */
export function revokeDescription(item: PatTokenView): string {
  const head = `令牌「${item.name}」· ${permissionLabel(item.permission)}。`;
  if (tokenStatusOf(item) === 'expired') {
    return `${head}令牌过期，请求本就返回 401；吊销会释放 1 个未吊销名额。`;
  }
  return `${head}使用该令牌的脚本会立即收到 401；不可恢复。`;
}

export function validateTokenName(value: string): string | null {
  const name = value.trim();
  if (!name) return '名称不能为空';
  if ([...name].length > ACCESS_TOKEN_NAME_MAX) return `名称需为 1–${ACCESS_TOKEN_NAME_MAX} 个字符`;
  if (FORBIDDEN_NAME.test(name)) return '名称不能包含控制字符';
  return null;
}

export function validateExpiresDays(value: string): string | null {
  const text = value.trim();
  if (!/^\d+$/.test(text)) return '有效天数需为 1–365 的整数';
  const days = Number(text);
  if (!Number.isInteger(days) || days < 1 || days > 365) return '有效天数需为 1–365 的整数';
  return null;
}

export const accessTokenFormSchema = z
  .object({
    name: z.string(),
    permission: z.enum(['readonly', 'readwrite']),
    expiresEnabled: z.boolean(),
    expiresInDays: z.string(),
  })
  .superRefine((values, ctx) => {
    const nameError = validateTokenName(values.name);
    if (nameError) ctx.addIssue({ code: 'custom', path: ['name'], message: nameError });
    if (values.expiresEnabled) {
      const daysError = validateExpiresDays(values.expiresInDays);
      if (daysError) ctx.addIssue({ code: 'custom', path: ['expiresInDays'], message: daysError });
    }
  });

export type AccessTokenFormValues = z.infer<typeof accessTokenFormSchema>;

export function accessTokenFormDefaults(): AccessTokenFormValues {
  return { name: '', permission: 'readonly', expiresEnabled: false, expiresInDays: '30' };
}

export function toCreateInput(values: AccessTokenFormValues): PatTokenCreateRequest {
  return {
    name: values.name.trim(),
    permission: values.permission,
    // 关闭时提交 null（永不过期）；开启时把字符串转整数，避免 Number('') === 0 陷阱。
    expiresInDays: values.expiresEnabled ? Number(values.expiresInDays.trim()) : null,
  };
}

export interface AccessTokenFieldErrors {
  name?: string;
  permission?: string;
  expiresInDays?: string;
}

/** 服务端字段错误（body.name 等）映射到本页字段；其它错误留表单级。 */
export function serverFieldErrors(error: unknown): AccessTokenFieldErrors {
  const mapped = fieldErrorMap(error);
  const result: AccessTokenFieldErrors = {};
  if (mapped['body.name']) result.name = mapped['body.name'];
  if (mapped['body.permission']) result.permission = mapped['body.permission'];
  if (mapped['body.expiresInDays']) result.expiresInDays = mapped['body.expiresInDays'];
  return result;
}

/** 创建失败文案：409 用本页固定文案；422 上限用服务端可读 message；其余通用错误。 */
export function createErrorMessage(error: unknown): string {
  const status = (error as { status?: number })?.status;
  const code = (error as { code?: string })?.code;
  if (status === 409 || code === 'conflict') return '名称与未吊销的令牌重复';
  if (status === 422) {
    const text = errorMessage(error);
    if (text && text !== '请求参数校验未通过') return text;
  }
  return errorMessage(error);
}

export function revokeErrorMessage(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 404) return '令牌不存在，列表可能已更新';
  return errorMessage(error);
}

/** 删除确认文案：强调物理删除不可恢复，操作日志保留。 */
export function purgeDescription(item: PatTokenView): string {
  return `令牌「${item.name}」· ${permissionLabel(item.permission)}。记录将从列表永久移除，不可恢复；操作日志保留。`;
}

export function purgeErrorMessage(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 404) return '令牌不存在，列表可能已更新';
  if (status === 409) return '仅吊销状态的令牌可删除';
  return errorMessage(error);
}
