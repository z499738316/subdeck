import type { Aggregate } from './aggregate-types';
import type { AggregateFormState } from './aggregate-model';

const TOKEN_REQUIRED = '访问密钥已开启，请填写密钥或关闭开关';
const TOKEN_MIN_LENGTH = '访问密钥至少需要 16 个字符';
const TOKEN_MIN = 16;

// AI 网关与整包配置由服务端自动生成密钥，不适用“必须填写”。
function isForcedKind(form: AggregateFormState): boolean {
  return form.kind === 'ai' || form.kind === 'profile';
}

/** 聚合是否已有访问密钥：3.0 只信任服务端 `hasAccessToken`，前端不再持有明文。 */
export function aggregateHasStoredToken(
  aggregate: Pick<Aggregate, 'hasAccessToken'> | null | undefined,
): boolean {
  return Boolean(aggregate?.hasAccessToken);
}

/**
 * D-1 密钥校验：与后端一致按 trim 后长度判定，纯空白不能当作“替换/保持”，
 * 即使已有已存密钥也必须阻断，避免后端 trim 成空串后静默清空 token。
 */
export function tokenFormErrors(form: AggregateFormState, existing?: Aggregate | null): string[] {
  const value = form.tokenKind === 'set' ? form.tokenValue.trim() : '';
  const forced = isForcedKind(form);
  const errors: string[] = [];
  if (form.tokenKind === 'set' && (value || !forced) && value.length < TOKEN_MIN) {
    errors.push(TOKEN_MIN_LENGTH);
  }
  if (forced || !form.tokenEnabled) return errors;
  if (form.tokenKind === 'set' && value.length >= TOKEN_MIN) return errors;
  if (form.tokenKind !== 'set' && aggregateHasStoredToken(existing)) return errors;
  return [...errors, TOKEN_REQUIRED];
}
