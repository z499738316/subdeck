/*
 * 模型行端点错误定位与可读提示（自 ai-config/models.js 抽出，行为不变）。
 * 只依赖 shared/ai/protocol 目录信息，供行端点归一/校验复用。
 */
import { aiEndpointInfo, aiModelTypeInfo } from '../../../../shared/ai/protocol/index.js';

/** 行端点错误字段：ai.models.<i>.endpoints[.<j>[.<field>]]。 */
export function rowEndpointField(index, endpointIndex, field) {
  const base = `ai.models.${index}.endpoints`;
  if (endpointIndex === undefined) return base;
  return field ? `${base}.${endpointIndex}.${field}` : `${base}.${endpointIndex}`;
}

export function expectedEndpointLabels(effectiveType) {
  return (aiModelTypeInfo(effectiveType)?.allowedEndpointTypes || [])
    .map((type) => {
      const info = aiEndpointInfo(type);
      return info ? `${info.label}（${info.defaultPath}）` : type;
    })
    .join('、');
}

export function unsupportedEndpointMessage(effectiveType, semantic, type) {
  const rowLabel = aiModelTypeInfo(effectiveType)?.short || effectiveType;
  const endpointLabel = aiEndpointInfo(semantic)?.label || type;
  const expected = expectedEndpointLabels(effectiveType);
  return `「${rowLabel}」模型不支持「${endpointLabel}」端点${
    expected ? `；请改用 ${expected}或兼容路径` : ''
  }`;
}
