import { buildRulesAggregateContent } from '../../aggregates.js';
import { normalizeRuleType, RULE_TYPE_PROXY } from '../../legado-rules.js';
import { convertRuleSources } from '../rule-formats/service.js';
import { sendPublicContent } from '../../http/public-content.js';

/*
 * `/rules/*` 公开响应。
 *
 * 规则聚合生成、Legado 子类型归一化与格式转换全部保留根级单一实现；
 * collectRuleFormatSourcesForAggregate 由 server.js 注入，保证与 resources 域
 * 共用一份“可用规则来源”口径。
 */
export function createPublicRulesHandlers({
  sendText,
  logError,
  collectRuleFormatSourcesForAggregate,
}) {
  async function sendRulesAggregateContent(req, res, aggregate) {
    const ruleType = normalizeRuleType(aggregate.config?.ruleType);
    try {
      const result = buildRulesAggregateContent(aggregate);
      const headers = {
        'X-SubDeck-Mode':
          ruleType === RULE_TYPE_PROXY ? 'rules-aggregate' : `${ruleType}-rules-aggregate`,
        'X-SubDeck-Rule-Type': ruleType,
        'X-SubDeck-Rules': String(result.stats.rules),
        'X-SubDeck-Skipped': String(result.stats.skipped),
      };
      if (result.lastModified) {
        headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
      }
      sendPublicContent(req, res, result.content, result.contentType, headers);
    } catch (err) {
      logError(`[${ruleType}-rules-aggregate] 「${aggregate.name}」生成失败:`, err.message);
      sendText(res, 502, 'Rules Aggregate Unavailable');
    }
  }

  function sendRuleFormatContent(
    req,
    res,
    { resource = null, aggregate = null, format, strategy },
  ) {
    const collected = aggregate ? collectRuleFormatSourcesForAggregate(aggregate) : null;
    const sources = aggregate
      ? collected.sources
      : [{ content: resource.content, behavior: resource.behavior }];
    const result = convertRuleSources(sources, { format, strategy });
    const headers = {
      'X-SubDeck-Mode': aggregate ? 'rules-aggregate' : 'resource',
      'X-SubDeck-Format': format,
      'X-SubDeck-Converted': String(result.stats.converted),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    const lastModified = aggregate ? collected.lastModified : resource.updatedAt;
    if (lastModified) headers['Last-Modified'] = new Date(lastModified).toUTCString();
    sendPublicContent(req, res, result.body, result.contentType, headers);
  }

  return { sendRulesAggregateContent, sendRuleFormatContent };
}
