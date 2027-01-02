/*
 * 订阅聚合（substore）归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * 订阅列表直存 config，options 回落 existing.options。
 */
import { normalizeNodeDropConfig } from '../../../../shared/aggregate-node-drop.js';
import { DEFAULT_AGGREGATE_OPTIONS } from './constants.js';
import { normalizeSubstoreFullConfig } from './full-config.js';
import type {
  AggregateNormalizeInputLike,
  ExistingAggregateLike,
  NormalizeContext,
} from './common.js';

function applySubstoreSource(ctx: NormalizeContext): void {
  const { errors, subscriptions } = ctx;
  if (subscriptions !== null) {
    if (!subscriptions.length) errors.push('请至少选择一个代理订阅');
    ctx.config = { subscriptions };
  } else {
    errors.push('请至少选择一个代理订阅');
  }
}

function normalizeSubstoreOptions(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  warnings: string[],
): Record<string, unknown> {
  const rawOptions: Record<string, unknown> | null | undefined =
    input.options ?? existing?.options ?? {};
  const sourceOptions: Record<string, unknown> =
    rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {};
  const mixedPortRaw = Number(sourceOptions.mixedPort ?? DEFAULT_AGGREGATE_OPTIONS.mixedPort);
  const mixedPort =
    Number.isInteger(mixedPortRaw) && mixedPortRaw >= 1 && mixedPortRaw <= 65535
      ? mixedPortRaw
      : DEFAULT_AGGREGATE_OPTIONS.mixedPort;
  if (
    sourceOptions.mixedPort !== undefined &&
    (!Number.isInteger(mixedPortRaw) || mixedPortRaw < 1 || mixedPortRaw > 65535)
  ) {
    warnings.push('混合端口不合法，已使用 7890');
  }
  return {
    mixedPort,
    allowLan:
      sourceOptions.allowLan === undefined
        ? DEFAULT_AGGREGATE_OPTIONS.allowLan
        : Boolean(sourceOptions.allowLan),
    ipv6:
      sourceOptions.ipv6 === undefined
        ? DEFAULT_AGGREGATE_OPTIONS.ipv6
        : Boolean(sourceOptions.ipv6),
    dns: sourceOptions.dns === 'system' ? 'system' : 'fake-ip',
  };
}

/** 节点骤降通知配置：随聚合保存；关闭时保留合法值、非法值回落默认。 */
function applyNodeDropConfig(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  const raw =
    input?.config?.nodeDrop === undefined ? existing?.config?.nodeDrop : input.config.nodeDrop;
  const { value, errors } = normalizeNodeDropConfig(raw, { strict: false });
  for (const error of errors) {
    ctx.errors.push(error.message);
    ctx.fieldErrors.push({ field: error.field, message: error.message });
  }
  ctx.config = { ...ctx.config, nodeDrop: value };
}

export function normalizeSubstore(
  input: AggregateNormalizeInputLike,
  existing: ExistingAggregateLike | null,
  ctx: NormalizeContext,
): void {
  applySubstoreSource(ctx);
  applyNodeDropConfig(input, existing, ctx);
  normalizeSubstoreFullConfig(input, existing, ctx);
  ctx.options = normalizeSubstoreOptions(input, existing, ctx.warnings);
}
