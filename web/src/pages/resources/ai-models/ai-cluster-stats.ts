/*
 * AI 集群列表页的纯展示派生（卡/表/页头共用）：类型 chips、对外名预览、端点并集、
 * 元信息行、集群/模型/对外名总数。集群级派生只读 lib/ai-cluster，不复制其实现，
 * 也不写回表单或保存 payload。
 */
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import {
  CLUSTER_KEY_STATUS_LABELS,
  clusterEndpointSummary,
  clusterKeyStatus,
  clusterModelPreview,
  clusterModelStats,
  clusterTypeCounts,
  type AiTypeCount,
  type ClusterKeyStatus,
} from '@/lib/ai-cluster';
import { aiModelRows } from '@/lib/ai-models';
import { CheckCircle2, Cpu, Layers, Network } from 'lucide-react';
import type { StatItem } from '@/components/common/page-toolbar';
import type { ResourceListStats } from '../list/resource-counts';
import { updatedText } from '../list/resource-stats';

/** Key 状态 Badge 的语义 tone：已配置 success / 未配置 warn / 无需鉴权 neutral。 */
export const CLUSTER_KEY_TONE: Record<ClusterKeyStatus, 'success' | 'warn' | 'neutral'> = {
  configured: 'success',
  missing: 'warn',
  none: 'neutral',
};

export function clusterKeyText(ai: ResourceAi | null | undefined): string {
  return CLUSTER_KEY_STATUS_LABELS[clusterKeyStatus(ai)];
}

export interface ClusterTypeChipData {
  items: AiTypeCount[];
  more: number;
  title: string;
}

/** 类型分布 chips：最多 max 个 +N，title 给全量（按集群计数，含停用模型）。 */
export function clusterTypeChipData(
  ai: ResourceAi | null | undefined,
  max = 3,
): ClusterTypeChipData {
  const counts = clusterTypeCounts(ai);
  return {
    items: counts.slice(0, max),
    more: Math.max(0, counts.length - max),
    title: counts.map((item) => `${item.short} ${item.count}`).join('、'),
  };
}

export interface ClusterModelLine {
  text: string;
  title: string;
  /** 空模型/无对外名提示需要 warn 文字。 */
  tone: 'warn' | null;
}

/** 搜索命中：区分「匹配上游模型」与「匹配对外名」；否则展示对外名预览。 */
export function clusterModelLine(
  ai: ResourceAi | null | undefined,
  query: string,
): ClusterModelLine {
  const keyword = query.trim().toLowerCase();
  if (keyword) {
    const rows = aiModelRows(ai);
    const mappings: string[] = [];
    const upstreams: string[] = [];
    for (const row of rows) {
      for (const mapping of row.mappings) {
        if (mapping.toLowerCase().includes(keyword) && !mappings.includes(mapping)) {
          mappings.push(mapping);
        }
      }
      if (
        row.model &&
        row.model.toLowerCase().includes(keyword) &&
        !upstreams.includes(row.model)
      ) {
        upstreams.push(row.model);
      }
    }
    if (mappings.length) {
      return {
        text:
          mappings.length > 1
            ? `匹配对外名：${mappings[0]} 等 ${mappings.length} 个`
            : `匹配对外名：${mappings[0]}`,
        title: `匹配对外名：${mappings.join('、')}`,
        tone: null,
      };
    }
    if (upstreams.length) {
      return {
        text:
          upstreams.length > 1
            ? `匹配上游模型：${upstreams[0]} 等 ${upstreams.length} 个`
            : `匹配上游模型：${upstreams[0]}`,
        title: `匹配上游模型：${upstreams.join('、')}`,
        tone: null,
      };
    }
  }
  const stats = clusterModelStats(ai);
  if (!stats.modelCount) {
    return { text: '还没有模型', title: '还没有模型', tone: 'warn' };
  }
  if (!stats.mappingCount) {
    return { text: '还没有对外名', title: '还没有对外名', tone: 'warn' };
  }
  const preview = clusterModelPreview(ai, 3);
  return {
    text: `${preview.names.join('、')}${preview.more ? ` +${preview.more}` : ''}`,
    title: preview.title || preview.names.join('、'),
    tone: null,
  };
}

export interface ClusterEndpointLine {
  text: string;
  title: string;
}

/** 端点并集短名：最多 max 个 +N；无端点显示「端点未配置」。 */
export function clusterEndpointLine(
  ai: ResourceAi | null | undefined,
  max = 4,
): ClusterEndpointLine {
  const summary = clusterEndpointSummary(ai, max);
  if (!summary.labels.length) return { text: '端点未配置', title: '端点未配置' };
  const more = summary.more ? ` +${summary.more}` : '';
  return {
    text: `端点 ${summary.labels.join('/')}${more}`,
    title: `端点 ${summary.title}`,
  };
}

export function clusterModelCountText(total: number, enabled: number): string {
  return `${total} 个模型（${enabled} 启用）`;
}

export interface ClusterMetaLine {
  text: string;
  title: string;
  allDisabled: boolean;
}

/** 元信息单行：模型数（启用数）+ 对外名数 + 端点并集 + 更新时间；title 给全量。 */
export function clusterMetaLine(resource: ResourceSummary): ClusterMetaLine {
  const stats = clusterModelStats(resource.ai);
  const count = clusterModelCountText(stats.modelCount, stats.enabledCount);
  const mappings = `${stats.mappingCount} 个对外名`;
  const endpoint = clusterEndpointLine(resource.ai);
  const updated = `更新 ${updatedText(resource)}`;
  const disabled = stats.allDisabled ? ' · 全部模型停用' : '';
  return {
    text: `${count} · ${mappings} · ${endpoint.text} · ${updated}`,
    title: `${count} · ${mappings} · ${endpoint.title} · ${updated}${disabled}`,
    allDisabled: stats.allDisabled,
  };
}

export interface ClusterTotals {
  clusters: number;
  models: number;
  mappings: number;
}

/** 全量 AI 集群数/模型总数/对外名总数（含停用），用于页头 pill。 */
export function clusterTotals(resources: readonly ResourceSummary[]): ClusterTotals {
  let clusters = 0;
  let models = 0;
  let mappings = 0;
  for (const resource of resources) {
    if (resource.kind !== 'ai_model') continue;
    const stats = clusterModelStats(resource.ai);
    clusters += 1;
    models += stats.modelCount;
    mappings += stats.mappingCount;
  }
  return { clusters, models, mappings };
}

/** AI 模型页统计卡（02-ui §5.3）：取服务端 meta.stats；缺失/加载/失败显示 —。 */
export function aiClusterStatItems(
  stats: ResourceListStats | null,
  state: 'ready' | 'loading' | 'error',
): StatItem[] {
  const unavailable = state === 'loading' || state === 'error';
  const fallbackHint =
    state === 'loading' ? '加载中' : state === 'error' ? '资源不可用' : '统计不可用';
  const numberValue = (value: number | undefined): number | string =>
    !unavailable && typeof value === 'number' && Number.isFinite(value) ? value : '—';
  const hintFor = (value: number | undefined): string | undefined =>
    !unavailable && typeof value === 'number' && Number.isFinite(value) ? undefined : fallbackHint;
  const aiEnabled = stats?.aiEnabled as Record<string, number | undefined> | undefined;
  const kinds = stats?.kinds as Record<string, number | undefined> | undefined;
  const clusters = aiEnabled?.all ?? kinds?.ai_model;
  const enabled = aiEnabled?.on;
  return [
    {
      key: 'ai-clusters',
      label: '模型资源',
      icon: Cpu,
      value: numberValue(clusters),
      hint: hintFor(clusters),
    },
    {
      key: 'ai-models',
      label: '模型行',
      icon: Layers,
      value: numberValue(stats?.aiModels),
      hint: hintFor(stats?.aiModels),
    },
    {
      key: 'ai-endpoints',
      label: '端点',
      icon: Network,
      value: numberValue(stats?.aiEndpoints),
      hint: hintFor(stats?.aiEndpoints),
    },
    {
      key: 'ai-enabled',
      label: '启用',
      icon: CheckCircle2,
      tone: 'success',
      value: numberValue(enabled),
      hint: hintFor(enabled),
    },
  ];
}
