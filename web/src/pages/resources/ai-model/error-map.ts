import type { FieldErrors, FieldPath } from 'react-hook-form';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { SectionKey } from './constants';
import type { AiModelFormValues } from './schema';
import { TTS_FIELD_LABELS } from './tts-config';

const FIELD_LABELS: Record<string, string> = {
  name: '名称',
  description: '描述',
  enabled: '启用状态',
  models: '模型列表',
  modelType: '模型类型',
  baseUrl: '接口地址',
  auth: '鉴权方式',
  thinkingPolicy: 'Thinking 策略',
};

const MODEL_ROW_FIELD_LABELS: Record<string, string> = {
  model: '上游模型名',
  mappings: '对外名',
  enabled: '启用',
  type: '类型',
  endpoints: '端点',
  pricing: '价格',
  budget: '预算',
};

const ENDPOINT_FIELD_LABELS: Record<string, string> = {
  name: '名称',
  type: '类型',
  path: '路径',
  method: '方法',
};

const BUDGET_FIELD_LABELS: Record<string, string> = {
  enabled: '启用预算',
  dailyTokens: '每日 Token 上限',
  monthlyTokens: '每月 Token 上限',
  dailyCost: '每日费用上限',
  monthlyCost: '每月费用上限',
  softPercent: '软阈值',
  hardAction: '硬限额动作',
};

const PRICING_FIELD_LABELS: Record<string, string> = {
  mode: '计费方式',
  expression: '表达式',
  input: '输入价格',
  output: '输出价格',
  cacheWrite: '缓存写入价格',
  cacheRead: '缓存读取价格',
  request: '每次请求价格',
  multiplier: '倍率',
  unit: '计费单位',
  unitSize: '单位数量',
  unitPrice: '单位价格',
  configured: '启用计费',
};

function rowUpstream(values: AiModelFormValues | null | undefined, index: number): string {
  const row = values?.models?.[index];
  const model = String(row?.model ?? '').trim();
  return model || '未填写';
}

function labelForPath(path: string, values?: AiModelFormValues | null): string {
  const parts = path.split('.');
  const head = parts[0];
  if (head === 'models') {
    const index = parts[1];
    if (index === undefined || index === '') return '模型列表';
    const rowNumber = Number(index) + 1;
    if (!Number.isInteger(rowNumber)) return '模型列表';
    const prefix = `模型 ${rowNumber}（${rowUpstream(values, Number(index))}）`;
    const leaf = parts[2];
    if (!leaf) return prefix;
    if (leaf === 'mappings') {
      const mappingIndex = parts[3];
      return mappingIndex === undefined || mappingIndex === ''
        ? `${prefix} · 对外名`
        : `${prefix} · 对外名 ${Number(mappingIndex) + 1}`;
    }
    if (leaf === 'endpoints') {
      const endpointIndex = parts[3];
      const field = parts[4];
      if (endpointIndex === undefined) return `${prefix} · 端点`;
      const suffix = field ? ` · ${ENDPOINT_FIELD_LABELS[field] ?? field}` : '';
      return `${prefix} · 端点 ${Number(endpointIndex) + 1}${suffix}`;
    }
    if (leaf === 'pricing') {
      const field = parts[3];
      return `${prefix} · 价格${field ? ` · ${PRICING_FIELD_LABELS[field] ?? field}` : ''}`;
    }
    if (leaf === 'budget') {
      const field = parts[3];
      return `${prefix} · 预算${field ? ` · ${BUDGET_FIELD_LABELS[field] ?? field}` : ''}`;
    }
    return `${prefix} · ${MODEL_ROW_FIELD_LABELS[leaf] ?? '字段'}`;
  }
  if (head === 'endpoints') return '端点（旧资源级）';
  if (head === 'tts') {
    const field = parts[1];
    return field
      ? `TTS 上游配置 · ${TTS_FIELD_LABELS[field as keyof typeof TTS_FIELD_LABELS] ?? field}`
      : 'TTS 上游配置';
  }
  return FIELD_LABELS[head] ?? path;
}

export function sectionForField(path: string): SectionKey {
  const head = path.split('.')[0];
  if (head === 'mappings') return 'mappings';
  if (head === 'models' || head === 'modelType' || head === 'endpoints') return 'models';
  if (head === 'pricing' || head.startsWith('pricing')) return 'models';
  return 'basic';
}

export function fieldKeyForPath(path: string): FieldPath<AiModelFormValues> | null {
  const head = path.split('.')[0];
  if (head === 'models' || head === 'endpoints') return null;
  if (head in FIELD_LABELS) return head as FieldPath<AiModelFormValues>;
  return null;
}

/** 服务端错误字段 → 表单路径；旧资源级字段不回填（新 UI 不编辑）。 */
export function mapServerFieldPath(field: string): string | null {
  const path = String(field ?? '')
    .trim()
    .replace(/^ai\./, '');
  if (!path) return null;
  if (path.startsWith('budget')) return null;
  if (path === 'model' || path.startsWith('model.')) return 'models.0.model';
  if (path.startsWith('models')) {
    const parts = path.split('.');
    const index = Number(parts[1]);
    if (!Number.isInteger(index) || index < 0) return 'models';
    const leaf = parts[2];
    if (!leaf) return 'models';
    if (leaf === 'pricing' || leaf === 'endpoints' || leaf === 'mappings' || leaf === 'budget') {
      return path;
    }
    if (leaf in MODEL_ROW_FIELD_LABELS) return path;
    return `models.${index}`;
  }
  if (path.startsWith('endpoints')) return 'models.0.endpoints';
  if (path === 'typeConfig') return 'tts';
  if (path.startsWith('typeConfig.')) {
    const field = path.slice('typeConfig.'.length).split('.')[0] ?? '';
    return field in TTS_FIELD_LABELS ? `tts.${field}` : null;
  }
  if (path.startsWith('capabilities')) return null;
  if (path === 'pricing' || path.startsWith('pricing.')) return null;
  const head = path.split('.')[0];
  if (head in FIELD_LABELS) return head;
  return null;
}

export function flattenFormErrors(
  errors: FieldErrors<AiModelFormValues>,
  values?: AiModelFormValues | null,
): FormErrorItem[] {
  const items: FormErrorItem[] = [];
  walk(errors, [], items, values);
  return items;
}

function walk(
  value: unknown,
  path: string[],
  items: FormErrorItem[],
  values: AiModelFormValues | null | undefined,
): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message) {
    const field = path.join('.');
    items.push({ field, label: labelForPath(field, values), message: record.message });
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === 'ref' || key === 'types' || key === 'type') continue;
    walk(child, [...path, key], items, values);
  }
}

export function firstFormErrorPath(errors: FieldErrors<AiModelFormValues>): string | null {
  return flattenFormErrors(errors)[0]?.field ?? null;
}
