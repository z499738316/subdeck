import { findResourceById } from '../../db.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado-rules.js';
import {
  convertRuleSources,
  normalizeRuleFormat,
  normalizeStrategy,
  parseRuleSource,
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_IDS,
  RULE_FORMAT_MIHOMO_TEXT,
  RULE_FORMAT_MIHOMO_YAML,
  RULE_FORMAT_SING_BOX,
  RULE_FORMAT_INFO,
} from '../rule-formats/service.js';
import { renderPublicContent } from '../../resources.js';
import { buildRulesAggregateContent, findAggregateById } from '../../aggregates.js';
import { HttpError } from '../../errors.js';

/*
 * D12 规则格式预览（管理端）：resourceId / aggregateId 二选一。
 *
 * 格式转换、解析统计、聚合来源收集全部复用 src/rule-formats.js、
 * src/resources.js、src/aggregates.js；聚合来源收集由 server.js 注入的
 * collectRuleFormatSourcesForAggregate 完成，与公开端点共用一份实现。
 */
export function createRuleFormatPreviewHandlers({
  sendJson,
  collectRuleFormatSourcesForAggregate,
}) {
  async function handlePreviewRuleFormat(req, res, { query }) {
    const request = resolveRuleFormatRequest(query);
    if (request.resourceId) {
      const resource = findResourceById(request.resourceId);
      if (!resource) throw new HttpError(404, '资源不存在');
      sendJson(res, 200, previewResourceRuleFormat(resource, request));
      return;
    }
    const aggregate = findAggregateById(request.aggregateId);
    if (!aggregate) throw new HttpError(404, '聚合不存在');
    sendJson(
      res,
      200,
      previewAggregateRuleFormat(aggregate, request, collectRuleFormatSourcesForAggregate),
    );
  }

  return { handlePreviewRuleFormat };
}

function resolveRuleFormatRequest(query) {
  const format = normalizeRuleFormat(query?.get('format'));
  if (!format) {
    throw new HttpError(400, '不支持的规则输出格式', {
      formats: RULE_FORMAT_IDS,
    });
  }
  const resourceId = String(query?.get('resourceId') || '').trim();
  const aggregateId = String(query?.get('aggregateId') || '').trim();
  if (Boolean(resourceId) === Boolean(aggregateId)) {
    throw new HttpError(400, 'resourceId 与 aggregateId 必须且只能提供一个');
  }
  return {
    format,
    resourceId,
    aggregateId,
    strategy: normalizeStrategy(query?.get('strategy')),
    newFormat: format === RULE_FORMAT_SING_BOX || format === RULE_FORMAT_ADGUARD,
  };
}

function previewResourceRuleFormat(resource, { format, strategy, newFormat }) {
  if (resource.kind !== 'rules' || normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY) {
    throw new HttpError(400, '该资源不是代理规则');
  }
  const lastModified = resource.updatedAt;
  if (!newFormat) {
    const rendered = renderPublicContent({
      ...resource,
      format: format === RULE_FORMAT_MIHOMO_YAML ? 'yaml' : 'text',
    });
    const parsed = parseRuleSource(resource.content, { behavior: resource.behavior });
    return {
      format,
      contentType: rendered.contentType,
      content: rendered.body,
      stats: {
        format,
        converted: parsed.rules.length,
        skipped: parsed.skipped.length,
        total: parsed.rules.length + parsed.skipped.length,
      },
      skipped: parsed.skipped,
      lastModified,
    };
  }
  const result = convertRuleSources([{ content: resource.content, behavior: resource.behavior }], {
    format,
    strategy,
  });
  return {
    format,
    contentType: result.contentType,
    content: result.body,
    stats: result.stats,
    skipped: result.skipped,
    lastModified,
  };
}

function previewAggregateRuleFormat(aggregate, { format, strategy, newFormat }, collectSources) {
  if (
    aggregate.kind !== 'rules' ||
    normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY
  ) {
    throw new HttpError(400, '该聚合不是代理规则聚合');
  }
  const collected = collectSources(aggregate);
  if (!newFormat) {
    let content = '';
    let contentType =
      format === RULE_FORMAT_MIHOMO_YAML
        ? RULE_FORMAT_INFO[RULE_FORMAT_MIHOMO_YAML].contentType
        : RULE_FORMAT_INFO[RULE_FORMAT_MIHOMO_TEXT].contentType;
    let skipped = [];
    if (collected.sources.length) {
      try {
        const rendered = buildRulesAggregateContent({
          ...aggregate,
          config: {
            ...aggregate.config,
            format: format === RULE_FORMAT_MIHOMO_YAML ? 'yaml' : 'text',
          },
        });
        content = rendered.content;
        contentType = rendered.contentType;
        skipped = rendered.skipped || [];
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 502) throw err;
      }
    }
    const parsedRules = collected.sources.reduce((total, source) => {
      const parsed = parseRuleSource(source.content, { behavior: source.behavior });
      return total + parsed.rules.length + parsed.skipped.length;
    }, 0);
    return {
      format,
      contentType,
      content,
      stats: { format, converted: parsedRules, skipped: skipped.length, total: parsedRules },
      skipped,
      lastModified: collected.lastModified,
    };
  }
  const result = convertRuleSources(collected.sources, { format, strategy });
  return {
    format,
    contentType: result.contentType,
    content: result.body,
    stats: result.stats,
    skipped: result.skipped,
    lastModified: collected.lastModified,
  };
}
