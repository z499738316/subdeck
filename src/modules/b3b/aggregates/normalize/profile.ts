/*
 * 整包配置（profile）归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * 非对象 config 同时写 errors 与 fieldErrors 并回落 existing.config；
 * previous 只在 existing 同为 profile 时传入；访问密钥先回落 existing 再自动生成。
 */
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

export function normalizeProfile(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const { errors, warnings, fieldErrors } = ctx;
  let rawConfig: unknown = input.config;
  if (rawConfig === undefined) rawConfig = existing?.config ?? {};
  if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
    errors.push('整包配置格式不正确');
    fieldErrors.push({ field: 'config', message: '整包配置格式不正确' });
    rawConfig = existing?.config ?? {};
  }
  const normalized = ctx.deps.normalizeProfileConfig(rawConfig, {
    previous: existing?.kind === 'profile' ? existing.config : null,
    warnings,
    errors,
    fieldErrors,
  });
  ctx.config = normalized.config;
  ctx.collection = '';
  ctx.ruleIds = [];
  ctx.rulePolicies = {};
  ctx.options = {};
  // 整包配置天然包含订阅 token，必须启用访问密钥且不提供关闭入口。
  if (!ctx.accessToken) {
    if (existing?.accessToken) {
      ctx.accessToken = existing.accessToken;
    } else {
      ctx.accessToken = ctx.deps.generateAccessToken();
      warnings.push('整包配置必须启用访问密钥，已自动生成');
    }
  }
}
