/*
 * 订阅聚合（substore）归一化分支（S4-3 从 src/aggregates.js 搬移）：
 * 订阅列表 / 旧版 collection 二选一，options 回落 existing.options。
 */
import { DEFAULT_AGGREGATE_OPTIONS } from './constants.js';

function applySubstoreSource(ctx) {
  const { errors, subscriptions, collectionInput } = ctx;
  if (subscriptions !== null) {
    if (!subscriptions.length) errors.push('请至少选择一个代理订阅');
    // 新流程把订阅列表直接保存在聚合配置中，不再依赖用户维护的组合订阅。
    ctx.collection = '';
    ctx.config = { subscriptions };
  } else if (collectionInput) {
    // 兼容旧版 API：仍允许直接引用已有组合订阅，但界面不再提供该入口。
    ctx.collection = collectionInput;
    if (ctx.collection.length > 200) errors.push('组合订阅名称过长');
    ctx.config = {};
  } else {
    errors.push('请至少选择一个代理订阅');
  }
}

function normalizeSubstoreOptions(input, existing, warnings) {
  const rawOptions = input.options ?? existing?.options ?? {};
  const sourceOptions =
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

export function normalizeSubstore(input, existing, ctx) {
  applySubstoreSource(ctx);
  ctx.options = normalizeSubstoreOptions(input, existing, ctx.warnings);
}
