import type {
  Aggregate,
  AggregateKind,
  JsonObject,
  Resource,
} from '@/pages/aggregates/aggregate-types';
import {
  aiModelRows,
  enabledModelCountOf,
  modelCountOf,
  modelTypesOf,
  typeSummaryOf,
} from '@/lib/ai-models';
import {
  FILE_FORMAT_LABELS,
  FILE_FORMAT_VALUES,
  KIND_LABELS,
  RULE_TYPE_LABELS,
  type AggregateFilter,
  type FileFormat,
} from './aggregate-options';
import {
  aiTargetsPayload,
  createAiTargets,
  normalizeAiMode,
  validateAiTargets,
  type AiAggregateMode,
  type AiTargetForm,
} from './ai-aggregate-model';
import { aggregateHasStoredToken, tokenFormErrors } from './aggregate-token';
import { tvboxMemberStats } from './aggregate-member-stats';
import {
  expiryFormError,
  expiryFormFromSaved,
  expiryPayload,
  type ExpiryFormValue,
} from './aggregate-expiry-model';
import {
  nodeDropFieldErrors,
  nodeDropFromConfig,
  nodeDropPayload,
  type NodeDropForm,
} from './aggregate-node-drop-model';
import { formatBytes } from '@/lib/format';
import { memberNameOf } from '@/lib/aggregate-error-copy';

export * from './aggregate-options';
export * from './ai-aggregate-model';
export type { NodeDropForm } from './aggregate-node-drop-model';
export { bookSourceMemberCount, tvboxMemberStats } from './aggregate-member-stats';
// 聚合选择器与单测统一从本模块取多模型派生函数，避免页面重复实现。
export { aiModelRows, enabledModelCountOf, modelCountOf, modelTypesOf, typeSummaryOf };

export interface BudgetForm {
  enabled: boolean;
  dailyTokens: string;
  monthlyTokens: string;
  dailyCost: string;
  monthlyCost: string;
  softPercent: string;
  hardAction: 'reject' | 'warn';
}

export interface TvboxSourceForm {
  name: string;
  url: string;
  enabled: boolean;
}

export interface AggregateFormState {
  kind: AggregateKind;
  name: string;
  enabled: boolean;
  /** 有效期：默认永久；已保存值回填为自定义日期（01 AC-01）。 */
  expiry: ExpiryFormValue;
  tokenEnabled: boolean;
  tokenKind: 'keep' | 'set' | 'clear';
  tokenValue: string;
  subscriptions: string[];
  ruleType: string;
  behavior: string;
  format: string;
  ruleIds: number[];
  rulePolicies: Record<string, string>;
  tvboxSources: TvboxSourceForm[];
  tvboxResourceIds: number[];
  bookSourceMode: 'all' | 'selected';
  bookSourceIds: number[];
  bookSourceHealth: 'all' | 'reachable';
  /** 文件聚合：opml / raw；与规则聚合的 format 独立。 */
  fileFormat: FileFormat;
  fileResourceIds: number[];
  /** AI 聚合：模式 + 目标池（targets 顺序即同 priority 的先后）。 */
  aiMode: AiAggregateMode;
  aiTargets: AiTargetForm[];
  budget: BudgetForm;
  /** 订阅聚合：节点骤降通知（字符串编辑值，保存转数字）。 */
  nodeDrop: NodeDropForm;
  profileConfig: JsonObject;
}

export function asRecord(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

export function asNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    const name = memberNameOf(item);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function toText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value === 0 ? '0' : fallback;
}

export function defaultBudget(): BudgetForm {
  return {
    enabled: false,
    dailyTokens: '',
    monthlyTokens: '',
    dailyCost: '',
    monthlyCost: '',
    softPercent: '80',
    hardAction: 'reject',
  };
}

/** 文件编辑器的资源查询状态：仅文件类型使用，其他类型行为不变。 */
export interface AggregateResourcesState {
  loading: boolean;
  error: boolean;
  retry: () => void;
}

/** 文件格式回读：非法/缺失回退 opml（与后端默认一致）。 */
export function fileFormatOf(value: unknown): FileFormat {
  return value === 'raw' ? 'raw' : 'opml';
}

/** 格式对应的资源 kind：opml ↔ 订阅清单，raw ↔ 通用。 */
export function fileResourceKind(format: FileFormat): 'opml' | 'raw' {
  return format === 'opml' ? 'opml' : 'raw';
}

/** 卡片格式徽标：OPML / RAW。 */
export function fileFormatBadge(format: FileFormat): 'OPML' | 'RAW' {
  return format === 'raw' ? 'RAW' : 'OPML';
}

export function fileSelectionError(format: FileFormat): string {
  return `请至少选择一个 ${format === 'raw' ? 'raw' : 'OPML'} 资源`;
}

export interface FileFieldErrors {
  format?: string;
  resources?: string;
}

/**
 * 文件字段行内错误：格式合法性、资源非空、已选资源被删除/格式不匹配。
 * resources 为 null 表示资源列表未加载，无法判断删除/不匹配，交给服务端校验。
 */
export function fileFieldErrors(
  form: AggregateFormState,
  resources?: Resource[] | null,
): FileFieldErrors {
  if (form.kind !== 'file') return {};
  const errors: FileFieldErrors = {};
  if (!FILE_FORMAT_VALUES.includes(form.fileFormat)) {
    errors.format = '文件格式无效';
  }
  const ids = asNumberArray(form.fileResourceIds);
  if (!ids.length) {
    errors.resources = fileSelectionError(form.fileFormat);
    return errors;
  }
  if (!resources) return errors;
  const byId = new Map(resources.map((resource) => [resource.id, resource]));
  const expected = fileResourceKind(form.fileFormat);
  for (const id of ids) {
    const resource = byId.get(id);
    if (!resource) {
      errors.resources = '该资源已删除，保存前请移除。';
      continue;
    }
    if (resource.kind !== expected) {
      errors.resources = '所选资源与当前格式不匹配，请重新选择。';
    }
  }
  return errors;
}

/** 新建聚合默认类型跟随当前具体筛选；全部/MCP 回退代理订阅。 */
export function defaultCreateKind(filter: AggregateFilter): AggregateKind {
  if (filter === 'all' || filter === 'mcp') return 'substore';
  return filter;
}

/** 删除确认文案：文件聚合没有隐藏订阅链接。 */
export function aggregateDeleteDescription(kind?: AggregateKind): string {
  return kind === 'file'
    ? '公开链接会立即失效，配置与缓存会被删除，且不可恢复。'
    : '公开链接会立即失效，配置、缓存和隐藏订阅链接都会被删除，且不可恢复。';
}

export function budgetFromConfig(raw: unknown): BudgetForm {
  const budget = asRecord(raw);
  const text = (value: unknown) => (typeof value === 'number' ? String(value) : '');
  return {
    enabled: budget.enabled === true,
    dailyTokens: text(budget.dailyTokens),
    monthlyTokens: text(budget.monthlyTokens),
    dailyCost: text(budget.dailyCost),
    monthlyCost: text(budget.monthlyCost),
    softPercent: text(budget.softPercent) || '80',
    hardAction: budget.hardAction === 'warn' ? 'warn' : 'reject',
  };
}

export function createAggregateForm(
  existing?: Aggregate | null,
  createKind?: AggregateKind,
): AggregateFormState {
  const config = asRecord(existing?.config);
  const sources: TvboxSourceForm[] = Array.isArray(config.sources)
    ? config.sources.map((item: unknown) => {
        const source = asRecord(item);
        return {
          name: toText(source.name),
          url: toText(source.url),
          enabled: source.enabled !== false,
        };
      })
    : [];
  const weights = asRecord(config.modelWeights);
  void weights;
  return {
    kind: existing?.kind ?? createKind ?? 'substore',
    name: existing?.name ?? '',
    enabled: existing ? existing.enabled : true,
    expiry: expiryFormFromSaved(existing?.expiresAt),
    // 新建聚合默认启用访问密钥并生成一把；编辑保持已存状态。
    tokenEnabled: existing ? aggregateHasStoredToken(existing) : true,
    tokenKind: existing ? 'keep' : 'set',
    tokenValue: existing ? '' : generateSkAccessToken(),
    subscriptions: asStringArray(existing?.subscriptions),
    ruleType: toText(config.ruleType, 'proxy') || 'proxy',
    behavior: toText(config.behavior, 'classical') || 'classical',
    format: toText(config.format, 'text') || 'text',
    ruleIds: Array.isArray(existing?.ruleIds) ? existing.ruleIds : [],
    rulePolicies: asRecord(existing?.rulePolicies) as Record<string, string>,
    tvboxSources: sources,
    tvboxResourceIds: asNumberArray(config.customResourceIds),
    bookSourceMode: config.mode === 'all' ? 'all' : 'selected',
    bookSourceIds: asNumberArray(config.resourceIds),
    bookSourceHealth: config.healthFilter === 'reachable' ? 'reachable' : 'all',
    fileFormat: fileFormatOf(config.format),
    // 加载时去重保序；保存前再次去重，重复 id 不提交。
    fileResourceIds: asNumberArray(config.resourceIds),
    aiMode: normalizeAiMode(config.mode),
    aiTargets: createAiTargets(config),
    budget: budgetFromConfig(config.budget),
    nodeDrop: nodeDropFromConfig(config.nodeDrop),
    profileConfig: existing?.kind === 'profile' ? config : {},
  };
}

function budgetPayload(budget: BudgetForm): JsonObject | null {
  const number = (value: string) => (value.trim() === '' ? null : Number(value));
  const payload = {
    enabled: budget.enabled,
    dailyTokens: number(budget.dailyTokens),
    monthlyTokens: number(budget.monthlyTokens),
    dailyCost: number(budget.dailyCost),
    monthlyCost: number(budget.monthlyCost),
    softPercent: Number(budget.softPercent) || 80,
    hardAction: budget.hardAction,
  };
  const configured =
    payload.enabled ||
    [payload.dailyTokens, payload.monthlyTokens, payload.dailyCost, payload.monthlyCost].some(
      (value) => value !== null,
    );
  return configured ? payload : null;
}

function kindConfig(form: AggregateFormState, existing?: Aggregate | null): JsonObject {
  if (form.kind === 'rules') {
    return form.ruleType === 'proxy'
      ? { ruleType: 'proxy', behavior: form.behavior, format: form.format }
      : { ruleType: form.ruleType };
  }
  if (form.kind === 'tvbox') {
    const existingConfig = asRecord(existing?.config);
    return {
      sources: form.tvboxSources,
      customResourceIds: form.tvboxResourceIds,
      options: asRecord(existingConfig.options),
    };
  }
  if (form.kind === 'book_source') {
    return form.bookSourceMode === 'all'
      ? { mode: 'all', healthFilter: form.bookSourceHealth }
      : {
          mode: 'selected',
          resourceIds: form.bookSourceIds,
          healthFilter: form.bookSourceHealth,
        };
  }
  if (form.kind === 'file') {
    return {
      format: form.fileFormat,
      // 保存前去重并保持首次出现顺序；顺序即 OPML 合并 / raw 拼接顺序。
      resourceIds: asNumberArray(form.fileResourceIds),
    };
  }
  if (form.kind === 'ai') {
    return {
      mode: form.aiMode,
      targets: aiTargetsPayload(form.aiTargets),
      budget: budgetPayload(form.budget),
    };
  }
  if (form.kind === 'substore') return { nodeDrop: nodeDropPayload(form.nodeDrop) };
  if (form.kind === 'profile') return form.profileConfig;
  return {};
}

export function buildAggregatePayload(
  form: AggregateFormState,
  existing?: Aggregate | null,
): JsonObject {
  const payload: JsonObject = {
    name: form.name.trim(),
    slug: existing?.slug,
    kind: form.kind,
    enabled: form.enabled,
    // 永久 null；快捷按保存时刻 + N 天；自定义按所选日期当天结束（浏览器本地时区）。
    expiresAt: expiryPayload(form.expiry),
  };
  // 访问密钥只在新建时随聚合提交；编辑保存不携带 accessToken（由访问密钥面板即时管理）。
  if (!existing) {
    const tokenValue = form.tokenValue.trim();
    if (form.tokenKind === 'clear') payload.accessToken = '';
    else if (form.tokenKind === 'set' && tokenValue) payload.accessToken = tokenValue;
  }
  if (form.kind === 'substore') payload.subscriptions = form.subscriptions;
  if (form.kind === 'rules') {
    payload.ruleIds = form.ruleIds;
    // 3.0 不再接受 rulePolicies：规则策略由服务端按资源派生，旧字段只存在于视图。
  }
  payload.config = kindConfig(form, existing);
  return payload;
}

function fileValidationErrors(form: AggregateFormState, resources?: Resource[] | null): string[] {
  const fieldErrors = fileFieldErrors(form, resources);
  return [fieldErrors.format, fieldErrors.resources].filter((message): message is string =>
    Boolean(message),
  );
}

function tvboxValidationErrors(form: AggregateFormState): string[] {
  const errors: string[] = [];
  const enabledSources = form.tvboxSources.filter((source) => source.enabled && source.url.trim());
  if (!enabledSources.length && !form.tvboxResourceIds.length) {
    errors.push('请至少启用一个 TVBox 源或勾选一个 TVBox 资源');
  }
  for (const source of form.tvboxSources) {
    if (source.enabled && !source.url.trim())
      errors.push(`源「${source.name || '未命名'}」缺少 URL`);
  }
  return errors;
}

export function validateAggregateForm(
  form: AggregateFormState,
  existing?: Aggregate | null,
  resources?: Resource[] | null,
): string[] {
  const errors: string[] = [];
  const name = form.name.trim();
  if (!name) errors.push('名称不能为空');
  else if (Array.from(name).length > 80) errors.push('名称不能超过 80 个字符');
  if (form.kind === 'substore' && !form.subscriptions.length) {
    errors.push('请至少选择一个代理订阅');
  }
  if (form.kind === 'substore') {
    const nodeDropErrors = nodeDropFieldErrors(form.nodeDrop);
    errors.push(
      ...[nodeDropErrors.minCount, nodeDropErrors.minPercent, nodeDropErrors.cooldownHours].filter(
        (message): message is string => Boolean(message),
      ),
    );
  }
  if (form.kind === 'file') errors.push(...fileValidationErrors(form, resources));
  if (form.kind === 'rules' && !form.ruleIds.length) {
    errors.push(`请至少选择一个${RULE_TYPE_LABELS[form.ruleType] || '规则'}资源`);
  }
  if (form.kind === 'tvbox') errors.push(...tvboxValidationErrors(form));
  if (
    form.kind === 'book_source' &&
    form.bookSourceMode === 'selected' &&
    !form.bookSourceIds.length
  ) {
    errors.push('请至少选择一个书源合集');
  }
  if (form.kind === 'ai') {
    errors.push(...validateAiTargets(form.aiTargets, resources, form.aiMode));
  }
  if (!existing && (form.kind === 'ai' || form.kind === 'profile') && form.tokenKind === 'clear') {
    errors.push('AI 聚合与整包配置必须启用访问密钥');
  }
  const expiryError = expiryFormError(form.expiry);
  if (expiryError) errors.push(expiryError);
  errors.push(...tokenFormErrors(form, existing));
  return errors;
}

/** 订阅内部标识（`sub-` 前缀）仍用旧生成器；不得改为 sk- 格式。 */
export function generateAccessToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const SK_TOKEN_PREFIX = 'sk-';
const SK_TOKEN_BODY_LENGTH = 48;
const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * 统一访问密钥格式：`sk-` + 48 位 base62（总长 51）。
 * 拒绝采样：字节 < 248（62 的整数倍）才接受，避免取模偏差。
 */
export function generateSkAccessToken(): string {
  let body = '';
  while (body.length < SK_TOKEN_BODY_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(SK_TOKEN_BODY_LENGTH));
    for (const byte of bytes) {
      if (byte >= 248) continue;
      body += BASE62_ALPHABET[byte % 62];
      if (body.length === SK_TOKEN_BODY_LENGTH) break;
    }
  }
  return `${SK_TOKEN_PREFIX}${body}`;
}

export function aggregateMatches(
  aggregate: Aggregate,
  kind: AggregateFilter,
  search: string,
): boolean {
  if (kind !== 'all' && aggregate.kind !== kind) return false;
  const query = search.trim().toLowerCase();
  if (!query) return true;
  const haystack = [
    aggregate.name,
    aggregate.slug,
    aggregate.publicPath,
    KIND_LABELS[aggregate.kind],
    ...aggregate.subscriptions,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

function fileAggregateMeta(aggregate: Aggregate, stats: Record<string, unknown>): string[] {
  const format = fileFormatOf(aggregate.config?.format);
  const ids = Array.isArray(aggregate.config?.resourceIds) ? aggregate.config.resourceIds : [];
  const parts = [FILE_FORMAT_LABELS[format], `${ids.length} 个资源`];
  // stats 缺失时省略该段，不显示假 0。
  if (format === 'opml' && typeof stats.feeds === 'number') {
    parts.push(`合并后 ${stats.feeds} 个订阅`);
  } else if (format === 'raw' && typeof stats.bytes === 'number') {
    parts.push(formatBytes(stats.bytes));
  }
  return parts;
}

/** 聚合卡描述项；TVBox 有成员统计时改用站点/直播/资源，其余 kind 与旧文案一致。 */
export function aggregateMeta(aggregate: Aggregate, resources?: Resource[] | null): string[] {
  const stats = asRecord(aggregate.stats);
  if (aggregate.kind === 'substore') {
    return [`${aggregate.subscriptions.length} 个订阅`, `${Number(stats.formats) || 0} 种格式`];
  }
  if (aggregate.kind === 'rules') {
    return [
      `${ruleTypeText(aggregate)}`,
      `${aggregate.ruleIds.length} 个资源`,
      `${toText(aggregate.config?.behavior, 'classical')} · ${toText(aggregate.config?.format, 'text')}`,
    ];
  }
  if (aggregate.kind === 'tvbox') {
    const members = tvboxMemberStats(aggregate, resources);
    if (members) {
      return [`${members.sites} 个站点`, `${members.lives} 个直播`, `${members.resources} 个资源`];
    }
    // 回退分支：缓存文案已删除（AC-20），只保留源/资源两项。
    return [`${Number(stats.sources) || 0} 个源`, `${Number(stats.customResources) || 0} 个资源`];
  }
  if (aggregate.kind === 'book_source') {
    return [
      `${Number(stats.resources) || 0} 个合集`,
      aggregate.config?.healthFilter === 'reachable' ? '排除疑似失效' : '全部书源',
    ];
  }
  if (aggregate.kind === 'ai') {
    const targets = Number(stats.targets) || 0;
    const names = Number(stats.names) || 0;
    const healthy = Number(stats.healthy) || 0;
    return [
      `${targets} 个目标`,
      `${names} 个对外名`,
      aggregate.config?.mode === 'regular' ? '常规' : '主备',
      targets > 0 ? `健康 ${healthy}/${targets}` : '健康 —',
    ];
  }
  if (aggregate.kind === 'file') return fileAggregateMeta(aggregate, stats);
  const config = asRecord(aggregate.config);
  return [
    `${Array.isArray(config.subscriptions) ? config.subscriptions.length : 0} 个订阅`,
    `${Array.isArray(config.rules) ? config.rules.length : 0} 个规则集`,
    `${Array.isArray(config.groups) ? config.groups.length : 0} 个策略组`,
    `终局 ${toText(config.final, 'PROXY')}`,
  ];
}

function ruleTypeText(aggregate: Aggregate): string {
  if (aggregate.kind !== 'rules') return '';
  return RULE_TYPE_LABELS[toText(aggregate.config?.ruleType, 'proxy')] || '代理规则';
}

/** 仅用于旧单模型标签：首个条目的有效类型；无模型时回退资源级类型。 */
export function modelTypeOf(resource: Resource): string {
  const row = aiModelRows(resource.ai)[0];
  return row?.effectiveType || toText(asRecord(resource.ai).modelType, 'chat') || 'chat';
}

/** 未编辑的旧单模型资源：只有 1 行且只有 1 个有效类型，选项标签保持旧样式。 */
export function isSingleModelResource(resource: Resource): boolean {
  return modelCountOf(resource) === 1 && modelTypesOf(resource).length === 1;
}

function singleModelLabel(resource: Resource): string {
  const row = aiModelRows(resource.ai)[0];
  const clientName = row?.mappings[0] || row?.model || '';
  return [row?.effectiveType || modelTypeOf(resource), clientName].filter(Boolean).join(' · ');
}

/** 多模型摘要：`chat / embedding · 2 个模型（1 启用）`；全部启用时不显示启用数。 */
export function modelSummaryMeta(resource: Resource): string {
  const count = modelCountOf(resource);
  const enabled = enabledModelCountOf(resource);
  const summary = [typeSummaryOf(resource, 'raw'), `${count} 个模型`].filter(Boolean).join(' · ');
  return enabled < count ? `${summary}（${enabled} 启用）` : summary;
}

/** 聚合选项 meta：单模型保持 `chat · model` 旧标签，多模型显示类型/模型数。 */
export function aggregateModelOptionMeta(resource: Resource): string {
  return isSingleModelResource(resource) ? singleModelLabel(resource) : modelSummaryMeta(resource);
}

/** 已选行 meta：单模型只显示有效类型；多模型显示类型/模型数/启用数。 */
export function aggregateSelectedModelMeta(resource: Resource): string {
  return isSingleModelResource(resource) ? modelTypeOf(resource) : modelSummaryMeta(resource);
}

function modelRowLabel(row: ReturnType<typeof aiModelRows>[number]): string {
  // 对外名是客户端可见名；无映射时回退上游名便于定位。
  const name = row.mappings.join('、') || row.model || '未填写模型';
  return `${name}（${row.effectiveType}${row.enabled ? '' : '，停用'}）`;
}

/** 模型明细：`模型：a（chat）、b（embedding，停用）`，最多 3 个 + `等 N 个`。 */
export function modelDetailText(resource: Resource, limit = 3): string {
  const rows = aiModelRows(resource.ai);
  if (!rows.length) return '未配置模型';
  const listed = rows.slice(0, limit).map(modelRowLabel).join('、');
  return `模型：${listed}${rows.length > limit ? ` 等 ${rows.length} 个` : ''}`;
}

/** 完整模型列表（已选行 title），不限条数。 */
export function modelListTitle(resource: Resource): string {
  const rows = aiModelRows(resource.ai);
  return rows.length ? `模型：${rows.map(modelRowLabel).join('、')}` : '未配置模型';
}
