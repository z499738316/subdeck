import type { Aggregate } from './aggregate-types';
import type { AggregateFormState } from './aggregate-model';

const TOKEN_REQUIRED = '访问密钥已开启，请填写密钥或关闭开关';
const TOKEN_MIN_LENGTH = '访问密钥至少需要 16 个字符';
const TOKEN_MAX_LENGTH = '访问密钥不能超过 128 个字符';
const TOKEN_MIN = 16;
const TOKEN_MAX = 128;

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

function numericField(
  aggregate: Aggregate | null | undefined,
  field: 'keyCount' | 'enabledKeyCount',
): number | null {
  const value = aggregate ? (aggregate as unknown as Record<string, unknown>)[field] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 密钥总数（含停用）；旧视图缺字段时返回 null，调用方回退 `hasAccessToken`。 */
export function aggregateKeyCount(aggregate: Aggregate | null | undefined): number | null {
  return numericField(aggregate, 'keyCount');
}

export function aggregateEnabledKeyCount(aggregate: Aggregate | null | undefined): number | null {
  return numericField(aggregate, 'enabledKeyCount');
}

/** 受保护判定：有启用密钥；缺字段时退回 `hasAccessToken`（02 §2.2.2）。 */
export function aggregateHasEnabledKey(aggregate: Aggregate | null | undefined): boolean {
  const enabled = aggregateEnabledKeyCount(aggregate);
  if (enabled !== null) return enabled > 0;
  return aggregateHasStoredToken(aggregate);
}

/** 有密钥但全部停用：卡片状态行显示「无启用密钥」，不伪造匿名可读。 */
export function aggregateHasKeysButNoneEnabled(aggregate: Aggregate | null | undefined): boolean {
  const total = aggregateKeyCount(aggregate);
  const enabled = aggregateEnabledKeyCount(aggregate);
  return total !== null && enabled !== null && total > 0 && enabled === 0;
}

function forcedLinkKind(aggregate: Aggregate | null | undefined): boolean {
  return aggregate?.kind === 'ai' || aggregate?.kind === 'profile';
}

/**
 * 卡片复制链接禁用原因：有密钥但无启用密钥时禁用；
 * AI/整包没有启用密钥（缺字段时按 hasAccessToken）同样禁用。
 */
export function aggregateCopyDisabledReason(
  aggregate: Aggregate | null | undefined,
): string | undefined {
  if (!aggregate) return undefined;
  const total = aggregateKeyCount(aggregate);
  const enabled = aggregateEnabledKeyCount(aggregate);
  if (total !== null && enabled !== null) {
    if (total > 0 && enabled === 0) return '没有启用的密钥';
    if (forcedLinkKind(aggregate) && enabled === 0) return '没有启用的密钥';
    return undefined;
  }
  if (forcedLinkKind(aggregate) && !aggregateHasStoredToken(aggregate)) {
    return '没有启用的密钥';
  }
  return undefined;
}

/**
 * 新建态首枚密钥校验：留空表示由服务端自动生成；填写则必须 16–128。
 * 编辑态密钥由访问密钥面板即时管理，保存聚合不提交也不校验 accessToken。
 */
export function tokenFormErrors(form: AggregateFormState, existing?: Aggregate | null): string[] {
  if (existing) return [];
  const forced = isForcedKind(form);
  if (!forced && !form.tokenEnabled) return [];
  if (form.tokenKind === 'set') {
    const value = form.tokenValue.trim();
    if (!value) return [];
    if (value.length < TOKEN_MIN) return [TOKEN_MIN_LENGTH];
    if (value.length > TOKEN_MAX) return [TOKEN_MAX_LENGTH];
    return [];
  }
  if (forced) return [];
  return [TOKEN_REQUIRED];
}
