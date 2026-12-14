/*
 * 模型行端点的纯校验与摘要（页面唯一实现）：schema 与端点 JSON 预览共用。
 * 端点可选：空数组=未配置，读取/路由按有效类型+协议用默认端点；非空时校验
 * 计数、name/type 行内唯一、协议判断与行有效类型兼容（不处理单条语法，
 * 由 endpointValueSchema 负责）。
 */
import type { AiEndpoint } from '@/lib/ai-endpoints';
import {
  AI_CHAT_ENDPOINT_TYPES,
  AI_ENDPOINT_MAX,
  AI_MODEL_TYPE_ENDPOINT,
  endpointSemanticOf,
  endpointTypeShort,
} from '@/lib/ai-endpoints';
import { normalizeModelType } from '@/lib/ai-models';

export interface RowEndpointIssue {
  endpointIndex?: number;
  field?: 'name' | 'type' | 'path' | 'method';
  message: string;
}

export interface RowEndpointIssueOptions {
  /** true 时输出数量级文案（schema 的 min/max 已覆盖时置 false）。 */
  countLimit?: boolean;
}

function countIssues(
  endpoints: AiEndpoint[],
  type: string,
  opts: RowEndpointIssueOptions,
): RowEndpointIssue[] {
  if (opts.countLimit === false) return [];
  // 空端点合法：保存/读取为空，网关与测试连接使用该类型默认端点。
  if (!endpoints.length) return [];
  if (type === 'chat') {
    return endpoints.length > AI_ENDPOINT_MAX
      ? [{ message: `对话模型最多 ${AI_ENDPOINT_MAX} 条端点` }]
      : [];
  }
  return endpoints.length > 1 ? [{ message: '非对话模型只能有 1 条端点' }] : [];
}

function duplicateNameIssues(endpoints: AiEndpoint[]): RowEndpointIssue[] {
  const seen = new Map<string, number>();
  const issues: RowEndpointIssue[] = [];
  endpoints.forEach((endpoint, index) => {
    const name = String(endpoint.name ?? '').trim();
    if (!name) return;
    const first = seen.get(name);
    if (first === undefined) {
      seen.set(name, index);
      return;
    }
    issues.push({ endpointIndex: index, field: 'name', message: `名称重复：${name}` });
  });
  return issues;
}

function duplicateTypeIssues(endpoints: AiEndpoint[]): RowEndpointIssue[] {
  const seen = new Map<string, number>();
  const issues: RowEndpointIssue[] = [];
  endpoints.forEach((endpoint, index) => {
    const key = String(endpoint.type ?? '')
      .trim()
      .toLowerCase();
    if (!key) return;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, index);
      return;
    }
    issues.push({
      endpointIndex: index,
      field: 'type',
      message: `端点类型「${endpoint.type}」在该模型内重复（与端点 ${first + 1}）`,
    });
  });
  return issues;
}

function expectedSemantics(type: string): string[] {
  if (type === 'chat') return [...AI_CHAT_ENDPOINT_TYPES];
  const expected = AI_MODEL_TYPE_ENDPOINT[type];
  return expected ? [expected] : [];
}

function compatibilityIssue(
  endpoint: AiEndpoint,
  index: number,
  type: string,
): RowEndpointIssue | null {
  const semantic = endpointSemanticOf(endpoint);
  if (!semantic) {
    return {
      endpointIndex: index,
      field: 'path',
      message: '无法从类型或路径判断协议，请使用标准端点路径或内置类型',
    };
  }
  const allowed = expectedSemantics(type);
  if (!allowed.includes(semantic)) {
    return {
      endpointIndex: index,
      field: 'type',
      message: '端点类型与模型类型不兼容',
    };
  }
  return null;
}

/**
 * 行端点规则（与后端同规则）：
 * - 空数组合法（未配置，使用类型默认端点）；
 * - 非空时 chat ≤16、非对话恰好 1 条；
 * - 行内 name 唯一（trim、区分大小写）、type 唯一（不区分大小写）；
 * - 每条端点必须能判断协议并与行有效类型兼容。
 */
export function rowEndpointIssues(
  endpoints: AiEndpoint[] | null | undefined,
  effectiveType: string,
  opts: RowEndpointIssueOptions = {},
): RowEndpointIssue[] {
  const list = Array.isArray(endpoints) ? endpoints : [];
  const type = normalizeModelType(effectiveType);
  const issues = [...countIssues(list, type, opts)];
  if (!list.length) return issues;
  issues.push(...duplicateNameIssues(list), ...duplicateTypeIssues(list));
  list.forEach((endpoint, index) => {
    const issue = compatibilityIssue(endpoint, index, type);
    if (issue) issues.push(issue);
  });
  return issues;
}

export interface EndpointSummaryChip {
  key: string;
  label: string;
  title: string;
}

export interface RowEndpointSummary {
  count: number;
  empty: boolean;
  /** 多条时的前缀「N 条端点 · 」；单条/空为 ''。 */
  lead: string;
  /** 展示用 chips：单条 = `名称 · 路径`；多条 = 最多 3 个名称。 */
  chips: EndpointSummaryChip[];
  /** 多条超过 3 条时的 +N。 */
  more: number;
  /** ` · GET`（单条 GET）/ ` · 含 GET`（多条含 GET）/ ''。 */
  getSuffix: string;
  /** 完整摘要文本（aria/测试用）。 */
  text: string;
  /** 全量 title（METHOD path 列表）。 */
  title: string;
}

function endpointLabel(endpoint: AiEndpoint): string {
  const name = String(endpoint.name ?? '').trim();
  return name || endpointTypeShort(String(endpoint.type ?? '').trim());
}

function endpointTitle(endpoint: AiEndpoint): string {
  const method = String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  return `${endpointLabel(endpoint)} · ${method} ${endpoint.path}`;
}

function singleSummary(endpoints: AiEndpoint[]): RowEndpointSummary {
  const endpoint = endpoints[0];
  const label = `${endpointLabel(endpoint)} · ${endpoint.path}`;
  const method = String(endpoint.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  const getSuffix = method === 'GET' ? ' · GET' : '';
  return {
    count: 1,
    empty: false,
    lead: '',
    chips: [{ key: '0', label, title: endpointTitle(endpoint) }],
    more: 0,
    getSuffix,
    text: `${label}${getSuffix}`,
    title: endpointTitle(endpoint),
  };
}

function multiSummary(endpoints: AiEndpoint[]): RowEndpointSummary {
  const labels = endpoints.map(endpointLabel);
  const shown = labels.slice(0, 3);
  const more = Math.max(0, labels.length - shown.length);
  const hasGet = endpoints.some(
    (endpoint) => String(endpoint.method ?? 'POST').toUpperCase() === 'GET',
  );
  const getSuffix = hasGet ? ' · 含 GET' : '';
  const chips = endpoints.slice(0, 3).map((endpoint, index) => ({
    key: String(index),
    label: labels[index],
    title: endpointTitle(endpoint),
  }));
  const body = `${shown.join('、')}${more ? ` +${more}` : ''}`;
  return {
    count: endpoints.length,
    empty: false,
    lead: `${endpoints.length} 条端点 · `,
    chips,
    more,
    getSuffix,
    text: `${endpoints.length} 条端点 · ${body}${getSuffix}`,
    title: endpoints.map((endpoint) => endpointTitle(endpoint)).join('；'),
  };
}

/** 行摘要：1 条 `名称 · 路径`；多条 `N 条端点 · 名称…`；0 条 `未配置端点`（自动默认）。 */
export function rowEndpointSummary(endpoints: AiEndpoint[] | null | undefined): RowEndpointSummary {
  const list = Array.isArray(endpoints) ? endpoints : [];
  if (!list.length) {
    return {
      count: 0,
      empty: true,
      lead: '',
      chips: [],
      more: 0,
      getSuffix: '',
      text: '未配置端点',
      title: '未配置端点',
    };
  }
  return list.length === 1 ? singleSummary(list) : multiSummary(list);
}

/** 空端点时的自动默认提示：`未配置（自动：Chat /v1/chat/completions）`；不报错。 */
export function inheritedEndpointLabel(endpoints: AiEndpoint[] | null | undefined): string {
  const list = Array.isArray(endpoints) ? endpoints : [];
  const parts = list
    .slice(0, 2)
    .map((endpoint) => `${endpointTypeShort(String(endpoint.type ?? ''))} ${endpoint.path ?? ''}`);
  return parts.length
    ? `未配置（自动：${parts.join('、')}${list.length > 2 ? '…' : ''}）`
    : '未配置（自动）';
}

/** 行端点总数（仅用于摘要/计数展示）。 */
export function rowEndpointCount(endpoints: AiEndpoint[] | null | undefined): number {
  return Array.isArray(endpoints) ? endpoints.length : 0;
}
