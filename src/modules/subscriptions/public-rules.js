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

  // 规则格式只由 rules 聚合生成；资源直链已停用，不再接受资源兜底。
  function sendRuleFormatContent(req, res, { aggregate, format, strategy }) {
    const collected = collectRuleFormatSourcesForAggregate(aggregate);
    const result = convertRuleSources(collected.sources, { format, strategy });
    const headers = {
      'X-SubDeck-Mode': 'rules-aggregate',
      'X-SubDeck-Format': format,
      'X-SubDeck-Converted': String(result.stats.converted),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (collected.lastModified) {
      headers['Last-Modified'] = new Date(collected.lastModified).toUTCString();
    }
    sendPublicContent(req, res, result.body, result.contentType, headers);
  }

  return { sendRulesAggregateContent, sendRuleFormatContent };
}
