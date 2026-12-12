// AI 资源上下文（S6-6b-1 自 src/resources.js 搬入）。
import { aiEndpointInfo, defaultAiEndpoints } from '../../../shared/ai/protocol/index.js';
import { aiEndpointUnion, aiModelRows } from '../../../shared/ai/models.js';
import { RULE_TYPE_PROXY, legadoRuleLabel, normalizeRuleType } from '../../legado/rules/index.js';
import { KIND_INFO } from './kind-info.js';
import type { AiModelEndpoint, AiModelResource } from '../../../types/ai.js';

/* 模型摘要：对外名（映射）优先；多模型列「上游名 → 对外名」与总数。 */
function aiModelSummary(ai: AiModelResource) {
  const rows = aiModelRows(ai);
  if (rows.length <= 1) return rows[0]?.mappings[0] || ai.model || '未填写';
  return `${rows
    .map((row) =>
      row.mappings.length ? `${row.model || '未命名'} → ${row.mappings.join('/')}` : '未命名',
    )
    .join('、')}（共 ${rows.length} 个）`;
}

/* 端点展示文本：保持旧格式（类型 label + 方法 + 路径），字符串端点按类型名兜底。 */
function aiEndpointText(item: AiModelEndpoint | string) {
  if (typeof item === 'string') return item;
  return `${aiEndpointInfo(item.type)?.label || item.type}（${item.method} ${item.path}）`;
}

/*
 * 端点类型行：所有行端点并集（多类型资源不因镜像只含首行而丢类型）；
 * 无模型时保持旧镜像/协议回退，单模型输出与改造前等价。
 */
function aiEndpointSummary(ai: AiModelResource) {
  const union = aiEndpointUnion(ai);
  if (union.length || aiModelRows(ai).length) return union.map(aiEndpointText).join('、');
  const endpoints =
    Array.isArray(ai.endpoints) && ai.endpoints.length
      ? ai.endpoints
      : defaultAiEndpoints(ai.protocol);
  return endpoints.map(aiEndpointText).join('、');
}

export interface ResourceContextSource extends AiModelResource {
  name?: unknown;
  kind?: string;
  ruleType?: unknown;
  behavior?: unknown;
  format?: unknown;
  content?: string | null;
  ai?: AiModelResource | null;
}

/** 提供给 AI 的当前资源上下文（超长时截断）。 */
export function buildResourceContext(
  resource: ResourceContextSource | null | undefined,
  content?: string | null,
  maxChars = 60000,
) {
  if (!resource) {
    return '当前没有打开任何资源。本次对话用于创建新配置。';
  }
  const kind = resource.kind;
  const info = (kind !== undefined && KIND_INFO[kind]) || { label: kind };
  const meta = [`名称：${resource.name}`, `类型：${resource.kind}（${info.label}）`];
  if (resource.kind === 'rules') {
    const ruleType = normalizeRuleType(resource.ruleType);
    meta.push(`规则子类型：${legadoRuleLabel(ruleType)}（${ruleType}）`);
    if (ruleType === RULE_TYPE_PROXY) {
      meta.push(`behavior：${resource.behavior}`, `输出格式：${resource.format}`);
    }
  }
  if (resource.kind === 'ai_model' && resource.ai) {
    meta.push(
      `端点类型：${aiEndpointSummary(resource.ai)}`,
      `模型：${aiModelSummary(resource.ai)}`,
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
