/*
 * AI 集群编辑器的错误标签与定位：把 RHF/服务端错误路径映射到
 * 「基础信息 / 模型抽屉 / 模型映射 Tab / 设置」。
 * 只做纯映射，不直接操作 DOM；页面/hook 按返回 target 切 Tab、清筛选、开抽屉。
 */
import type { FieldErrors } from 'react-hook-form';
import type { FormErrorItem } from '@/components/common/form-error-summary';
import type { AiModelRowView } from '@/lib/ai-models';
import { TTS_FIELD_LABELS } from '../ai-model/tts-config';
import type { AiModelFormValues } from '../ai-model/schema';
import type { ClusterTab, DrawerField, DrawerSection, DrawerTarget, EndpointField } from './types';

const TOP_LABELS: Record<string, string> = {
  name: '集群名称',
  description: '说明',
  enabled: '启用状态',
  models: '模型列表',
  modelType: '模型类型',
  baseUrl: '接口地址',
  auth: '鉴权方式',
  thinkingPolicy: 'Thinking 策略',
  apiKey: '默认密钥',
  clearKey: '清除默认密钥',
  tts: 'TTS 上游配置',
};

const ROW_LABELS: Record<string, string> = {
  model: '上游模型名',
  mappings: '原始模型',
  enabled: '启用',
  type: '类型',
  endpoints: '端点',
  pricing: '价格',
  budget: '预算',
};

const PRICING_LABELS: Record<string, string> = {
  mode: '计费方式',
  expression: '计费表达式',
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

const BUDGET_LABELS: Record<string, string> = {
  enabled: '启用预算',
  dailyTokens: '每日 Token 上限',
  monthlyTokens: '每月 Token 上限',
  dailyCost: '每日费用上限',
  monthlyCost: '每月费用上限',
  softPercent: '软阈值',
  hardAction: '硬限额动作',
};

const ENDPOINT_LABELS: Record<EndpointField, string> = {
  name: '名称',
  json: 'JSON',
};

const CONNECTION_FIELDS = new Set(['baseUrl', 'auth', 'thinkingPolicy', 'apiKey', 'clearKey']);
const SETTINGS_FIELDS = new Set(['name', 'description', 'enabled']);

export interface ClusterErrorTarget {
  tab: ClusterTab;
  drawer?: DrawerTarget;
  focus?: string;
  connection?: boolean;
  settings?: boolean;
  /** TTS 上游配置字段：聚焦 #tts-field-<name>。 */
  ttsField?: string;
  /** 映射错误：清搜索后聚焦扁平行（data-model-index/data-mapping-index）。 */
  modelIndex?: number;
  mappingIndex?: number;
}

function rowLabel(index: number, rows: AiModelRowView[]): string {
  const name = rows[index]?.model || '未命名';
  return `模型 ${index + 1}（${name}）`;
}

/** 人类可读错误标签（与 02 §8.2 对齐）。 */
export function clusterFieldLabel(path: string, rows: AiModelRowView[]): string {
  const parts = path.split('.');
  const head = parts[0] ?? '';
  if (head === 'models') {
    const index = Number(parts[1]);
    if (parts[1] === undefined || parts[1] === '' || !Number.isInteger(index)) {
      return '模型列表';
    }
    if (!rows[index] && index >= rows.length) return '模型列表';
    const leaf = parts[2];
    if (!leaf) return rowLabel(index, rows);
    if (leaf === 'pricing') {
      const field = parts[3] as string | undefined;
      const suffix = field ? ` · ${PRICING_LABELS[field] ?? field}` : '';
      return `${rowLabel(index, rows)} · 价格${suffix}`;
    }
    if (leaf === 'budget') {
      const field = parts[3];
      const suffix = field ? ` · ${BUDGET_LABELS[field] ?? field}` : '';
      return `${rowLabel(index, rows)} · 预算${suffix}`;
    }
    if (leaf === 'endpoints') {
      const endpointIndex = Number(parts[3]);
      const field = parts[4] as EndpointField | undefined;
      if (parts[3] === undefined || parts[3] === '') {
        return `${rowLabel(index, rows)} · 端点`;
      }
      const suffix = field && ENDPOINT_LABELS[field] ? ` · ${ENDPOINT_LABELS[field]}` : ' · JSON';
      return `${rowLabel(index, rows)} · 端点 ${endpointIndex + 1}${suffix}`;
    }
    if (leaf === 'mappings') {
      if (parts[3] === undefined || parts[3] === '') {
        return '模型映射';
      }
      return `模型映射 · 第 ${Number(parts[3]) + 1} 行（模型 ${index + 1}）`;
    }
    return `${rowLabel(index, rows)} · ${ROW_LABELS[leaf] ?? '字段'}`;
  }
  if (head === 'budget') {
    const field = parts[1];
    return field ? `资源预算 · ${BUDGET_LABELS[field] ?? field}` : '资源预算';
  }
  if (head === 'tts') {
    const field = parts[1];
    const label = field ? TTS_FIELD_LABELS[field as keyof typeof TTS_FIELD_LABELS] : undefined;
    return field ? `TTS 上游配置 · ${label ?? field}` : 'TTS 上游配置';
  }
  return TOP_LABELS[head] ?? path;
}

function endpointTarget(parts: string[]): DrawerTarget | null {
  const index = Number(parts[1]);
  if (!Number.isInteger(index)) return null;
  const endpointIndex = parts[3] === undefined ? undefined : Number(parts[3]);
  // name 定位名称输入；path/method/type/JSON 级错误统一定位到该行 JSON。
  const endpointField: EndpointField | undefined =
    parts[4] === 'name' ? 'name' : parts[3] === undefined ? undefined : 'json';
  return {
    index,
    mode: 'edit',
    section: 'endpoints',
    field: undefined,
    endpointIndex: Number.isInteger(endpointIndex) ? endpointIndex : undefined,
    endpointField,
  };
}

/** 错误路径 → 定位动作（Tab/抽屉/映射输入/连接/设置）。 */
export function clusterTargetForPath(path: string): ClusterErrorTarget {
  const parts = path.split('.');
  const head = parts[0] ?? '';
  if (head === 'models') {
    const index = Number(parts[1]);
    if (parts[1] === undefined || parts[1] === '' || !Number.isInteger(index)) {
      return { tab: 'models', focus: 'model-add' };
    }
    const leaf = parts[2];
    if (leaf === 'mappings') {
      const j = Number(parts[3]);
      return {
        tab: 'mappings',
        modelIndex: index,
        mappingIndex: Number.isInteger(j) ? j : 0,
      };
    }
    if (leaf === 'endpoints') {
      return { tab: 'models', drawer: endpointTarget(parts) ?? undefined };
    }
    if (leaf === 'budget') {
      return {
        tab: 'models',
        drawer: {
          index,
          mode: 'edit',
          section: 'budget',
          budgetField: parts[3] as string | undefined,
        },
      };
    }
    if (leaf === 'pricing') {
      return {
        tab: 'models',
        drawer: {
          index,
          mode: 'edit',
          section: 'pricing',
          pricingField: parts[3] as string | undefined,
        },
      };
    }
    const field = (leaf === 'model' || leaf === 'type' || leaf === 'enabled' ? leaf : 'model') as
      DrawerField | undefined;
    const section: DrawerSection = 'basic';
    return { tab: 'models', drawer: { index, mode: 'edit', section, field } };
  }
  // 资源级 pricing/budget 新 UI 不编辑；服务端误报归入摘要「其他」，不给旧入口。
  if (head.startsWith('pricing') || head.startsWith('budget')) return { tab: 'models' };
  if (SETTINGS_FIELDS.has(head)) return { tab: 'models', settings: true, focus: head };
  if (CONNECTION_FIELDS.has(head)) return { tab: 'basic', connection: true, focus: head };
  if (head === 'tts') return { tab: 'basic', ttsField: parts[1] || 'provider' };
  if (head === 'modelType') return { tab: 'basic' };
  return { tab: 'models', focus: path };
}

function walk(
  value: unknown,
  path: string[],
  rows: AiModelRowView[],
  items: FormErrorItem[],
): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message) {
    const field = path.join('.');
    items.push({ field, label: clusterFieldLabel(field, rows), message: record.message });
    return;
  }
  for (const [key, child] of Object.entries(record)) {
    if (key === 'ref' || key === 'types' || key === 'type') continue;
    walk(child, [...path, key], rows, items);
  }
}

export function clusterErrorItems(
  errors: FieldErrors<AiModelFormValues>,
  rows: AiModelRowView[],
): FormErrorItem[] {
  const items: FormErrorItem[] = [];
  walk(errors, [], rows, items);
  return items;
}

export function firstClusterErrorPath(errors: FieldErrors<AiModelFormValues>): string | null {
  return clusterErrorItems(errors, [])[0]?.field ?? null;
}
