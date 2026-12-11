/*
 * 模型行端点错误定位与可读提示（自 ai-config/models.js 抽出，行为不变）。
 * 只依赖 shared/ai/protocol 目录信息，供行端点归一/校验复用。
 */
import { aiEndpointInfo, aiModelTypeInfo } from '../../../../shared/ai/protocol/index.js';

/** 错误回调统一携带的可选附加信息（区间/重复项），字段随错误类型而定。 */
export type AiErrorExtra = {
  index?: number;
  length?: number;
  duplicateOf?: unknown;
  [key: string]: unknown;
};

/** 归一化错误回调：message + 字段定位 + 可选附加信息。 */
export type AiAddError = (message: string, field?: string, extra?: AiErrorExtra) => void;

/** 归一化错误明细（field 定位 + message + 附加信息）。 */
export type AiErrorDetail = {
  field?: string;
  message?: string;
  index?: number;
  length?: number;
  [key: string]: unknown;
};

/** 行端点错误字段：ai.models.<i>.endpoints[.<j>[.<field>]]。 */
export function rowEndpointField(index: number, endpointIndex?: number, field?: string) {
  const base = `ai.models.${index}.endpoints`;
  if (endpointIndex === undefined) return base;
  return field ? `${base}.${endpointIndex}.${field}` : `${base}.${endpointIndex}`;
}

export function expectedEndpointLabels(effectiveType: string) {
  return (aiModelTypeInfo(effectiveType)?.allowedEndpointTypes || [])
    .map((type) => {
      const info = aiEndpointInfo(type);
      return info ? `${info.label}（${info.defaultPath}）` : type;
    })
    .join('、');
}

export function unsupportedEndpointMessage(effectiveType: string, semantic: string, type: string) {
  const rowLabel = aiModelTypeInfo(effectiveType)?.short || effectiveType;
  const endpointLabel = aiEndpointInfo(semantic)?.label || type;
  const expected = expectedEndpointLabels(effectiveType);
  return `「${rowLabel}」模型不支持「${endpointLabel}」端点${
    expected ? `；请改用 ${expected}或兼容路径` : ''
  }`;
}
