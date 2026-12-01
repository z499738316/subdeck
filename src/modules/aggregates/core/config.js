// 聚合配置生成/预览与订阅格式读取（S6-6b-1 自 src/aggregates.js 搬入）。
import { fetchCollectionContent } from '../../../substore.js';
import { HttpError } from '../../../errors.js';
import { buildBookSourceAggregateContent } from './book-source-content.js';
import { aggregateSubscriptionNames } from './rows.js';
import {
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_AI_MODEL_WEIGHT,
  buildAggregateConfig,
  normalizeAggregateInput,
  previewConfigFromInput,
  resolveAggregateCollection,
} from './shared-deps.js';

/*
 * 配置生成域实现在 modules/aggregates/config-build/（S4-10）。门面能力与
 * normalize/ 私有依赖以冻结 deps 注入（S4-7 先例）；本目录不反向引用根门面。
 */
const CONFIG_BUILD_DEPS = Object.freeze({
  aggregateSubscriptionNames,
  DEFAULT_AGGREGATE_OPTIONS,
  normalizeAggregateInput,
  DEFAULT_AI_MODEL_WEIGHT,
  buildBookSourceAggregateContent,
});

export async function generateAggregateConfig(aggregate) {
  return buildAggregateConfig(aggregate, CONFIG_BUILD_DEPS);
}

export async function previewAggregateConfig(input, baseUrl) {
  return previewConfigFromInput(input, baseUrl, CONFIG_BUILD_DEPS);
}

const INVALID_BODY_SNIFF_LIMIT = 8192;

/**
 * 引擎 200 也可能是错误页（HTML）或 JSON 错误信封。公开输出是透传，无法对
 * 14 种 target 做通用内容校验；这里只做窄口径嗅探，避免把错误页写成快照。
 */
function looksLikeInvalidContent(content) {
  const text = String(content || '');
  const trimmed = text.trimStart();
  if (/^<(?:!doctype|html|head|body)\b/i.test(trimmed)) return true;
  if (text.length > INVALID_BODY_SNIFF_LIMIT || !trimmed.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed.status === 'failed' || parsed.error),
    );
  } catch {
    return false;
  }
}

/**
 * 按订阅格式读取 Sub-Store 的原始输出。
 * Sub-Deck 不注入规则或代理组，所有格式均保持 Sub-Store 原样。
 */
export async function fetchAggregateFormat(
  aggregate,
  format,
  { includeUnsupportedProxy = false, prettyYaml = false, noFlow = false } = {},
) {
  if (aggregate.kind !== 'substore') {
    throw new HttpError(400, '只有订阅聚合支持订阅格式转换');
  }
  if (!format || typeof format !== 'object') {
    throw new HttpError(400, '订阅格式不正确');
  }

  const content = await fetchCollectionContent(
    await resolveAggregateCollection(aggregate, CONFIG_BUILD_DEPS),
    format.target,
    {
      includeUnsupportedProxy,
      prettyYaml,
      noFlow,
    },
  );
  if (!content || !String(content).trim()) {
    throw new HttpError(502, `订阅引擎格式「${format.label}」没有返回内容`);
  }
  if (looksLikeInvalidContent(content)) {
    throw new HttpError(502, `订阅引擎格式「${format.label}」返回内容异常`);
  }
  return {
    content,
    contentType: format.contentType,
    passthrough: true,
  };
}
