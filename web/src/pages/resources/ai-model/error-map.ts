import type { FieldErrors, FieldPath } from 'react-hook-form';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { SectionKey } from './constants';
import type { AiModelFormValues } from './schema';

const FIELD_LABELS: Record<string, string> = {
  name: '名称',
  description: '描述',
  enabled: '启用状态',
  modelType: '模型类型',
  capabilities: '模型能力',
  endpoints: '端点',
  baseUrl: '接口地址',
  model: '模型名称',
  auth: '鉴权方式',
  allowPrivate: '允许内网',
  thinkingPolicy: 'Thinking 策略',
  apiKey: 'API Key',
  clearKey: '清除 API Key',
  typeConfigText: '类型专属配置',
  pricingMode: '计费方式',
  pricingExpression: '计费表达式',
  pricingInput: '输入价格',
  pricingOutput: '输出价格',
  pricingCacheWrite: '缓存写入价格',
  pricingCacheRead: '缓存读取价格',
  pricingRequest: '每次请求价格',
  pricingMultiplier: '倍率',
  pricingUnit: '计费单位',
  pricingUnitSize: '单位数量',
  pricingUnitPrice: '单位价格',
  pricingConfigured: '启用计费',
};

const ENDPOINT_FIELD_LABELS: Record<string, string> = {
  type: '类型',
  path: '路径',
  method: '方法',
};

const PRICING_SERVER_PATHS: Record<string, string> = {
  'pricing.mode': 'pricingMode',
  'pricing.expression': 'pricingExpression',
  'pricing.input': 'pricingInput',
  'pricing.output': 'pricingOutput',
  'pricing.cacheWrite': 'pricingCacheWrite',
  'pricing.cacheRead': 'pricingCacheRead',
  'pricing.request': 'pricingRequest',
  'pricing.multiplier': 'pricingMultiplier',
  'pricing.unit': 'pricingUnit',
  'pricing.unitSize': 'pricingUnitSize',
  'pricing.unitPrice': 'pricingUnitPrice',
  'pricing.configured': 'pricingConfigured',
};

export function labelForPath(path: string): string {
  const parts = path.split('.');
  const head = parts[0];
  if (head === 'endpoints') {
    const index = parts[1];
    const leaf = parts[2];
    const suffix = leaf ? ` · ${ENDPOINT_FIELD_LABELS[leaf] ?? leaf}` : '';
    return `端点${index === undefined ? '' : ` ${Number(index) + 1}`}${suffix}`;
  }
  if (head === 'capabilities') return '模型能力';
  return FIELD_LABELS[head] ?? path;
}

export function sectionForField(path: string): SectionKey {
  const head = path.split('.')[0];
  if (head.startsWith('pricing')) return 'billing';
  if (head === 'name' || head === 'description' || head === 'enabled') return 'publish';
  if (head === 'modelType' || head === 'capabilities') return 'model';
  return 'upstream';
}

export function fieldKeyForPath(path: string): FieldPath<AiModelFormValues> | null {
  const head = path.split('.')[0];
  if (head === 'endpoints' || head === 'capabilities') {
    return head as FieldPath<AiModelFormValues>;
  }
  if (head in FIELD_LABELS) return head as FieldPath<AiModelFormValues>;
  return null;
}

export function mapServerFieldPath(field: string): string | null {
  const path = String(field ?? '')
    .trim()
    .replace(/^ai\./, '');
  if (!path) return null;
  if (path.startsWith('budget')) return null;
  if (path.startsWith('endpoints')) return path;
  if (path.startsWith('capabilities')) return 'capabilities';
  if (path.startsWith('typeConfig')) return 'typeConfigText';
  if (path in PRICING_SERVER_PATHS) return PRICING_SERVER_PATHS[path];
  const head = path.split('.')[0];
  if (head in FIELD_LABELS) return head;
  return null;
}

export function flattenFormErrors(errors: FieldErrors<AiModelFormValues>): FormErrorItem[] {
  const items: FormErrorItem[] = [];
  walk(errors, [], items);
  return items;
}

function walk(value: unknown, path: string[], items: FormErrorItem[]): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message) {
    const field = path.join('.');
    items.push({ field, label: labelForPath(field), message: record.message });
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === 'ref' || key === 'types' || key === 'type') continue;
    walk(child, [...path, key], items);
  }
}

export function firstFormErrorPath(errors: FieldErrors<AiModelFormValues>): string | null {
  return flattenFormErrors(errors)[0]?.field ?? null;
}
