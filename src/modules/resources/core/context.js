// AI 资源上下文（S6-6b-1 自 src/resources.js 搬入）。
import { aiEndpointInfo, defaultAiEndpoints } from '../../../shared/ai/protocol/index.js';
import { RULE_TYPE_PROXY, legadoRuleLabel, normalizeRuleType } from '../../../legado-rules.js';
import { KIND_INFO } from './kind-info.js';

/** 提供给 AI 的当前资源上下文（超长时截断）。 */
export function buildResourceContext(resource, content, maxChars = 60000) {
  if (!resource) {
    return '当前没有打开任何资源。本次对话用于创建新配置。';
  }
  const info = KIND_INFO[resource.kind] || { label: resource.kind };
  const meta = [`名称：${resource.name}`, `类型：${resource.kind}（${info.label}）`];
  if (resource.kind === 'rules') {
    const ruleType = normalizeRuleType(resource.ruleType);
    meta.push(`规则子类型：${legadoRuleLabel(ruleType)}（${ruleType}）`);
    if (ruleType === RULE_TYPE_PROXY) {
      meta.push(`behavior：${resource.behavior}`, `输出格式：${resource.format}`);
    }
  }
  if (resource.kind === 'ai_model' && resource.ai) {
    const endpoints =
      Array.isArray(resource.ai.endpoints) && resource.ai.endpoints.length
        ? resource.ai.endpoints
        : defaultAiEndpoints(resource.ai.protocol);
    meta.push(
      `端点类型：${endpoints
        .map(
          (item) =>
            `${aiEndpointInfo(item.type)?.label || item.type}（${item.method} ${item.path}）`,
        )
        .join('、')}`,
      `模型：${resource.ai.model || '未填写'}`,
      `接口地址：${resource.ai.baseUrl || '未填写'}`,
    );
  }
  let body = content ?? resource.content ?? '';
  let truncated = false;
  if (body.length > maxChars) {
    const headLen = Math.floor(maxChars * 0.7);
    const tailLen = maxChars - headLen - 80;
    body = `${body.slice(0, headLen)}\n\n...[中间内容已截断]...\n\n${body.slice(-tailLen)}`;
    truncated = true;
  }
  return [
    '## 当前资源',
    meta.join('\n'),
    '',
    '## 当前内容',
    '```',
    body,
    '```',
    truncated ? '注意：内容过长，已截断展示。修改时请尽量只改动用户要求的部分。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}
