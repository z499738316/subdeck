import type { Resource, ResourceAi, ResourceStats } from '@/lib/api-types';
import { formatBytes, formatDateTime, formatRelative } from '@/lib/format';
import {
  AI_CAPABILITY_LABELS,
  AI_MODEL_ENDPOINTS,
  AI_MODEL_TYPE_LABELS,
  AI_PRICING_MODE_LABELS,
  AI_PROTOCOL_LABELS,
  KIND_CODES,
} from './constants';
import { normalizeAiType } from './resource-filters';

function readNumber(stats: ResourceStats, key: string): number {
  const value = stats[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readBoolean(stats: ResourceStats, key: string): boolean {
  return stats[key] === true;
}

export function kindCode(resource: Resource): string {
  if (resource.kind === 'rules') {
    const suffix = resource.ruleType ? resource.ruleType.toUpperCase() : 'PROXY';
    return `RULE/${suffix}`;
  }
  if (resource.kind === 'ai_model') {
    return `AI/${normalizeAiType(resource.ai?.modelType).toUpperCase()}`;
  }
  return KIND_CODES[resource.kind] || String(resource.kind).toUpperCase();
}

export function aiModelTypeLabel(resource: Resource): string {
  const type = normalizeAiType(resource.ai?.modelType);
  return AI_MODEL_TYPE_LABELS[type]?.short || type;
}

export function formatResourceStats(resource: Resource): string {
  const stats = resource.stats || {};
  if (resource.kind === 'rules') {
    if (resource.ruleType && resource.ruleType !== 'proxy') {
      const extras = [
        readNumber(stats, 'duplicates') ? `${readNumber(stats, 'duplicates')} 个重复` : '',
        readNumber(stats, 'missingName') ? `${readNumber(stats, 'missingName')} 个缺名称` : '',
      ].filter(Boolean);
      const label = resource.ruleType === 'replace' ? '净化规则' : '目录规则';
      return `${readNumber(stats, 'rules')} 条${label}${
        extras.length ? ` · ${extras.join(' · ')}` : ''
      } · ${formatBytes(readNumber(stats, 'bytes'))}`;
    }
    return `${readNumber(stats, 'entries')} 条规则 · ${formatBytes(readNumber(stats, 'bytes'))}`;
  }
  if (resource.kind === 'tvbox_json') {
    if (readBoolean(stats, 'multiRepo')) {
      return `多仓 · ${readNumber(stats, 'urls')} 个单资源 · ${formatBytes(
        readNumber(stats, 'bytes'),
      )}`;
    }
    const lives = readNumber(stats, 'lives');
    return `${readNumber(stats, 'sites')} 个站点${lives ? ` · ${lives} 个直播` : ''} · ${formatBytes(
      readNumber(stats, 'bytes'),
    )}`;
  }
  if (resource.kind === 'legado_book_source') {
    const extras = [
      readNumber(stats, 'duplicates') ? `${readNumber(stats, 'duplicates')} 个重复` : '',
      readNumber(stats, 'missingName') ? `${readNumber(stats, 'missingName')} 个缺名称` : '',
    ].filter(Boolean);
    return `${readNumber(stats, 'bookSources')} 个书源${
      extras.length ? ` · ${extras.join(' · ')}` : ''
    } · ${formatBytes(readNumber(stats, 'bytes'))}`;
  }
  if (resource.kind === 'opml') {
    const categories = readNumber(stats, 'categories');
    return `${readNumber(stats, 'feeds')} 个订阅${categories ? ` · ${categories} 个分类` : ''}`;
  }
  if (resource.kind === 'ai_model') {
    const endpoints = endpointShortList(resource.ai);
    const model = String(resource.ai?.model || stats.model || '未填写模型');
    const hasKey = Boolean(resource.ai?.hasKey || stats.hasKey);
    return `${endpoints} · ${model} · ${hasKey ? '已配置密钥' : '未配置密钥'}`;
  }
  return `${readNumber(stats, 'entries')} 行 · ${formatBytes(readNumber(stats, 'bytes'))}`;
}

const CHAT_ENDPOINT_SHORTS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'Chat',
  'openai-response': 'Responses',
  'openai-response-compact': 'Responses Compact',
};

function endpointShort(type: string): string {
  if (CHAT_ENDPOINT_SHORTS[type]) return CHAT_ENDPOINT_SHORTS[type];
  for (const preset of Object.values(AI_MODEL_ENDPOINTS)) {
    if (preset.type === type) return preset.short;
  }
  return type;
}

export function endpointShortList(ai: ResourceAi | null | undefined): string {
  const endpoints = Array.isArray(ai?.endpoints) ? ai.endpoints : [];
  if (!endpoints.length)
    return AI_PROTOCOL_LABELS[String(ai?.protocol || 'anthropic')] || 'Anthropic';
  const names = endpoints.map((endpoint) => endpointShort(String(endpoint?.type || '')));
  return [...new Set(names)].join(' / ');
}

export function endpointPaths(ai: ResourceAi | null | undefined): string[] {
  const endpoints = Array.isArray(ai?.endpoints) ? ai.endpoints : [];
  return endpoints.map((endpoint) => String(endpoint?.path || '')).filter(Boolean);
}

export function aiDisplayPath(resource: Resource): string {
  if (resource.kind !== 'ai_model') return resource.publicPath;
  const base = String(resource.ai?.baseUrl || '').trim();
  const firstPath = endpointPaths(resource.ai)[0] || '';
  if (!base) return '未填写接口地址';
  return `${base.replace(/\/+$/, '')}${firstPath.startsWith('/') ? firstPath : `/${firstPath}`}`;
}

export function publicUrl(resource: Resource, baseUrl: string): string {
  if (!resource.publicPath) return '';
  const base = baseUrl.replace(/\/+$/, '');
  const path = resource.publicPath.startsWith('/')
    ? resource.publicPath
    : `/${resource.publicPath}`;
  return `${base}${path}`;
}

export function protectedUrl(resource: Resource, baseUrl: string, token: string | null): string {
  const url = publicUrl(resource, baseUrl);
  if (!url || !token) return url;
  return `${url}?token=${encodeURIComponent(token)}`;
}

export function capabilityLabels(resource: Resource): string[] {
  const list = Array.isArray(resource.ai?.capabilities) ? resource.ai?.capabilities : [];
  return (list || []).slice(0, 3).map((item) => AI_CAPABILITY_LABELS[String(item)] || String(item));
}

export function pricingLabel(resource: Resource): string {
  const pricing = resource.ai?.pricing;
  if (!pricing?.configured) return '';
  return AI_PRICING_MODE_LABELS[pricing.mode] || '按量计费';
}

export function sourceSummary(resource: Resource): string {
  if (resource.sourceError) return '来源更新失败';
  if (resource.sourceUrl && resource.sourceAutoUpdate) return '自动更新';
  if (resource.sourceUrl) return '第三方来源';
  return '';
}

export function formatSourceInterval(seconds: number): string {
  const value = Number(seconds) || 0;
  if (value >= 86400 && value % 86400 === 0) return `${value / 86400} 天`;
  if (value >= 3600) return `${Number((value / 3600).toFixed(1))} 小时`;
  return `${Math.max(1, Math.round(value / 60))} 分钟`;
}

export function updatedText(resource: Resource): string {
  if (!resource.updatedAt) return '—';
  return formatDateTime(resource.updatedAt);
}

export function relativeTime(value: string | null | undefined): string {
  return value ? formatRelative(value) : '—';
}

export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function latencyText(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return `${Math.round(ms)} ms`;
}
