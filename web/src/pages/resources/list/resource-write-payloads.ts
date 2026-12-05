import type { ResourceSummary } from '@/lib/contracts/generated';

type ResourceWriteBody = Record<string, unknown>;

const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
const FORMATS = ['text', 'yaml'];

/** 与后端 strict schema 对齐的整数范围；越界字段不发，交给服务端沿用现值。 */
function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/**
 * PUT /api/v1/resources/{id} 是 strict schema + 必填 name 的全量更新。
 * 启停/待处理停用按页面当前资源合并出合法请求体：
 * - name/kind/slug 等摘要字段原样带回，避免服务端把列表摘要当成缺省；
 * - ruleType/behavior/format 只发契约枚举内的值（非规则资源的 ruleType 为空串）；
 * - content/ai/tvbox 不进 body：列表摘要没有 content，服务端按现有值合并，
 *   避免误清空资源内容或 AI 配置。
 */
export function resourceTogglePayload(
  resource: ResourceSummary,
  enabled: boolean,
): ResourceWriteBody {
  const payload: ResourceWriteBody = {
    name: resource.name,
    kind: resource.kind,
    slug: resource.slug,
    enabled,
  };
  if (inRange(resource.interval, 60, 2_592_000)) payload.interval = resource.interval;
  if (inRange(resource.sourceInterval, 300, 2_592_000)) {
    payload.sourceInterval = resource.sourceInterval;
  }
  if (typeof resource.description === 'string') payload.description = resource.description;
  if (typeof resource.sourceUrl === 'string') payload.sourceUrl = resource.sourceUrl;
  if (typeof resource.sourceAutoUpdate === 'boolean') {
    payload.sourceAutoUpdate = resource.sourceAutoUpdate;
  }
  if (resource.kind === 'rules') payload.ruleType = resource.ruleType || 'proxy';
  if (resource.behavior && BEHAVIORS.includes(resource.behavior)) {
    payload.behavior = resource.behavior;
  }
  if (resource.format && FORMATS.includes(resource.format)) payload.format = resource.format;
  return payload;
}
