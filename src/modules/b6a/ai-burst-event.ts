/*
 * AI 网关批量报错事件接入（AC-04，自 notifications.ts 迁出守 600 行上限）：
 * 白名单字段；旁路于既有渠道通知（不增不吞既有通知行为）。
 */
import { publishTriggerEvent } from '../ai-workbench/triggers/event-publisher.js';
import type { AiFailureInput, FailureEntry } from './notifications.js';

/** 名称清洗（原 notifications.alertName；迁入解导入环）。 */
export function alertName(value: unknown): string {
  const text = String(value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > 60 ? `${text.slice(0, 60 - 1)}…` : text;
}

export { publishAiGatewayBurstEvent };
/**
 * AI 网关批量报错事件接入（AC-04；B-3 终审返工）：objectKey 只用聚合编号、objectName
 * 只取聚合显示名（或「聚合 #编号」）——模型名来自网关客户端请求体（外部可控），
 * 不得进 objectName / objectKey 渲染链与审计；原始名只留 filter 字段 modelName
 * （目录声明 renderable=false，供过滤与脱敏详情，不进渲染与 objectName）。
 */
function publishAiGatewayBurstEvent(failure: AiFailureInput, list: FailureEntry[]): void {
  const aggregateId = Number(failure.aggregateId) || 0;
  const aggregateName = alertName(failure.aggregateName) || `聚合 #${aggregateId}`;
  publishTriggerEvent({
    eventKey: 'ai_gateway_error_burst',
    objectKey: `aggregate:${aggregateId}`,
    objectName: aggregateName,
    fields: {
      aggregateId,
      modelName: alertName(failure.model),
      failCount: list.length,
    },
  });
}
