import type { ResourceAi, ResourceStats, ResourceSummary } from '@/lib/contracts/generated';
import { AI_ENDPOINT_SHORT } from '@/lib/ai-endpoints';
import { clusterBaseHost } from '@/lib/ai-cluster';
import { aiModelRows, endpointUnionOfAi, modelTypesOf, typeSummaryOf } from '@/lib/ai-models';
import { formatBytes, formatDateTime } from '@/lib/format';
import { RULE_TYPE_LABELS } from '@/components/common/type-badge-model';
import { AI_MODEL_TYPE_LABELS, KIND_CODES } from './constants';
import { normalizeAiType } from './resource-filters';

/** 统计字段按动态键读取（契约只声明已知字段，未知字段按缺失处理）。 */
function statField(stats: ResourceStats, key: string): unknown {
  return (stats as Record<string, unknown>)[key];
}

function readNumber(stats: ResourceStats, key: string): number {
  const value = statField(stats, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function readBoolean(stats: ResourceStats, key: string): boolean {
  return statField(stats, key) === true;
}

export function kindCode(resource: ResourceSummary): string {
  if (resource.kind === 'rules') {
    const suffix = resource.ruleType ? resource.ruleType.toUpperCase() : 'PROXY';
    return `RULE/${suffix}`;
  }
  if (resource.kind === 'ai_model') {
    return `AI/${normalizeAiType(resource.ai?.modelType).toUpperCase()}`;
  }
  return KIND_CODES[resource.kind] || String(resource.kind).toUpperCase();
}

export function aiModelTypeLabel(resource: ResourceSummary): string {
  const types = modelTypesOf(resource);
  if (!types.length) {
    const type = normalizeAiType(resource.ai?.modelType);
    return AI_MODEL_TYPE_LABELS[type]?.short || type;
  }
  // 单类型与旧行为一致；多类型走共享 short 摘要（≤3 用 / 连接，>3 多类型（N））。
  return typeSummaryOf(resource, 'label');
}

/** AI 模型统计段：`N 个模型 · M 个对外名` / `未配置模型`，全部停用时追加标记。 */
export function aiModelCountText(resource: ResourceSummary): string {
  const rows = aiModelRows(resource.ai);
  if (!rows.length) return '未配置模型';
  const mappings = rows.reduce((sum, row) => sum + row.mappings.length, 0);
  const disabled = rows.every((row) => !row.enabled) ? '（全部停用）' : '';
  return `${rows.length} 个模型 · ${mappings} 个对外名${disabled}`;
}

export function formatResourceStats(resource: ResourceSummary): string {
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
    const hasKey = Boolean(resource.ai?.hasKey || stats.hasKey);
    return `${aiModelCountText(resource)} · ${endpoints} · ${hasKey ? '已配置密钥' : '未配置密钥'}`;
  }
  return `${readNumber(stats, 'entries')} 行 · ${formatBytes(readNumber(stats, 'bytes'))}`;
}

/** 卡片短名：统一用 lib 端点短名，`openai` 固定显示 OpenAI（与行摘要的 Chat 区分）。 */
function endpointCardShort(type: string): string {
  const key = String(type ?? '').trim();
  if (key.toLowerCase() === 'openai') return 'OpenAI';
  return AI_ENDPOINT_SHORT[key] ?? key;
}

/** 卡片端点摘要：所有行端点并集；无行/无端点回退镜像协议；同类型只显示一次。 */
export function endpointShortList(ai: ResourceAi | null | undefined): string {
  const union = endpointUnionOfAi(ai);
  if (!union.length) {
    return String(ai?.protocol ?? '').toLowerCase() === 'openai' ? 'OpenAI' : 'Anthropic';
  }
  return [...new Set(union.map((endpoint) => endpointCardShort(endpoint.type)))].join(' / ');
}

/** 「全部」表格地址列：AI 行与卡片共用 clusterBaseHost（主机名+路径，不带 query/fragment）。 */
export function resourceAddress(resource: ResourceSummary): { text: string; title: string } {
  if (resource.kind === 'ai_model') {
    const host = clusterBaseHost(resource.ai);
    return { text: host, title: host };
  }
  return {
    text: '聚合页创建',
    title: '资源只作为聚合来源；公开链接在聚合页创建后生成。',
  };
}

export function sourceSummary(resource: ResourceSummary): string {
  if (resource.sourceError) return '来源更新失败';
  if (resource.sourceUrl && resource.sourceAutoUpdate) return '自动更新';
  if (resource.sourceUrl) return '第三方来源';
  return '';
}

export function updatedText(resource: ResourceSummary): string {
  if (!resource.updatedAt) return '—';
  return formatDateTime(resource.updatedAt);
}

export interface ResourceFact {
  label: string;
  value: string;
  title?: string;
}

function hasStat(stats: ResourceStats, key: string): boolean {
  const value = statField(stats, key);
  return typeof value === 'number' && Number.isFinite(value);
}

function readStat(stats: ResourceStats, key: string): number {
  return hasStat(stats, key) ? Number(statField(stats, key)) : 0;
}

/** 规则/通用卡的格式事实：resource.format 大写（TEXT/YAML），缺失按 TEXT。 */
function formatFact(resource: ResourceSummary): ResourceFact {
  return { label: '格式', value: String(resource.format || 'text').toUpperCase() };
}

function present(items: Array<ResourceFact | null>): ResourceFact[] {
  return items.filter((item): item is ResourceFact => item !== null);
}

function sizeFactOf(stats: ResourceStats): ResourceFact | null {
  return hasStat(stats, 'bytes')
    ? { label: '大小', value: formatBytes(readStat(stats, 'bytes')) }
    : null;
}

/** 代理规则逐行计数；净化/目录规则是 JSON 条目，展示规则数与重复数。 */
function ruleFacts(
  resource: ResourceSummary,
  stats: ResourceStats,
  sizeFact: ResourceFact | null,
): ResourceFact[] {
  if (resource.ruleType && resource.ruleType !== 'proxy') {
    return present([
      { label: '规则', value: String(readStat(stats, 'rules')) },
      { label: '重复', value: String(readStat(stats, 'duplicates')) },
      sizeFact,
    ]);
  }
  return present([
    { label: '条目', value: String(readStat(stats, 'entries')) },
    formatFact(resource),
    sizeFact,
  ]);
}

function tvboxFacts(stats: ResourceStats, sizeFact: ResourceFact | null): ResourceFact[] {
  if (readBoolean(stats, 'multiRepo')) {
    const resources = hasStat(stats, 'entries')
      ? readStat(stats, 'entries')
      : readStat(stats, 'urls');
    return present([
      { label: '多仓', value: String(readStat(stats, 'urls')) },
      { label: '资源', value: String(resources) },
      sizeFact,
    ]);
  }
  return present([
    { label: '站点', value: String(readStat(stats, 'sites')) },
    { label: '直播', value: String(readStat(stats, 'lives')) },
    sizeFact,
  ]);
}

function aiFacts(resource: ResourceSummary): ResourceFact[] {
  const rows = aiModelRows(resource.ai);
  return [
    { label: '模型', value: String(rows.length) },
    { label: '对外名', value: String(rows.reduce((sum, row) => sum + row.mappings.length, 0)) },
    { label: '端点', value: String(endpointUnionOfAi(resource.ai).length) },
  ];
}

/** 卡片事实区（02-ui §5.2）：按类型给 3 项真实统计，缺项由调用方省略。 */
export function resourceFacts(resource: ResourceSummary): ResourceFact[] {
  const stats = resource.stats || {};
  const sizeFact = sizeFactOf(stats);
  if (resource.kind === 'rules') return ruleFacts(resource, stats, sizeFact);
  if (resource.kind === 'tvbox_json') return tvboxFacts(stats, sizeFact);
  if (resource.kind === 'legado_book_source') {
    return present([
      { label: '书源', value: String(readStat(stats, 'bookSources')) },
      { label: '重复', value: String(readStat(stats, 'duplicates')) },
      sizeFact,
    ]);
  }
  if (resource.kind === 'opml') {
    return present([
      { label: '订阅', value: String(readStat(stats, 'feeds')) },
      { label: '分类', value: String(readStat(stats, 'categories')) },
      sizeFact,
    ]);
  }
  if (resource.kind === 'ai_model') return aiFacts(resource);
  return present([
    { label: '行', value: String(readStat(stats, 'entries')) },
    formatFact(resource),
    sizeFact,
  ]);
}

/** 标题区副标题：AI 显示上游 base host，其他类型显示来源与子类型。 */
export function resourceSubtitle(resource: ResourceSummary): string {
  if (resource.kind === 'ai_model') {
    // 与卡片/表格同口径：只出主机名+路径，绝不带 userinfo/query/fragment（R6/R26）。
    return clusterBaseHost(resource.ai);
  }
  const source = resource.sourceUrl ? '第三方来源' : '自定义';
  if (resource.kind === 'rules' && resource.ruleType) {
    return `${source} · ${RULE_TYPE_LABELS[resource.ruleType] ?? resource.ruleType}`;
  }
  return `${source} · ${KIND_CODES[resource.kind] || resource.kind}`;
}

export function percentText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function latencyText(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return `${Math.round(ms)} ms`;
}
