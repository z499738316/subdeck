import type { Aggregate } from '@/lib/api-types';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import type { AggregateFormState } from './aggregate-model';

const TOKEN_REQUIRED = '访问密钥已开启，请填写密钥或关闭开关';
const TOKEN_MIN_LENGTH = '访问密钥至少需要 6 个字符';

// AI 网关与整包配置由服务端自动生成密钥，不适用“必须填写”。
function isForcedKind(form: AggregateFormState): boolean {
  return form.kind === 'ai' || form.kind === 'profile';
}

/**
 * 聚合是否已有访问密钥：`stats.hasAccessToken` 与 secretVault 中的明文密钥取并集。
 * profile 的标记由服务端下发；非 profile 的标记由 sanitize 在响应进入 Query 缓存前
 * 按“本次响应是否带非空 accessToken”写入布尔（token 本身只进 vault），因此路由往返
 * 命中缓存、vault 已清空时仍能识别“已设置”。
 */
export function aggregateHasStoredToken(
  aggregate: Pick<Aggregate, 'id' | 'stats'> | null | undefined,
): boolean {
  if (!aggregate) return false;
  return (
    Boolean(aggregate.stats?.hasAccessToken) || secretVault.has(aggregateSecretKey(aggregate.id))
  );
}

/**
 * D-1 密钥校验：与后端一致按 trim 后长度判定，纯空白不能当作“替换/保持”，
 * 即使已有已存密钥也必须阻断，避免后端 trim 成空串后静默清空 token。
 */
export function tokenFormErrors(form: AggregateFormState, existing?: Aggregate | null): string[] {
  const value = form.tokenKind === 'set' ? form.tokenValue.trim() : '';
  const forced = isForcedKind(form);
  const errors: string[] = [];
  if (form.tokenKind === 'set' && (value || !forced) && value.length < 6) {
    errors.push(TOKEN_MIN_LENGTH);
  }
  if (forced || !form.tokenEnabled) return errors;
  if (form.tokenKind === 'set' && value.length >= 6) return errors;
  if (form.tokenKind !== 'set' && aggregateHasStoredToken(existing)) return errors;
  return [...errors, TOKEN_REQUIRED];
}
