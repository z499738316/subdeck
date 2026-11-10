import type { Aggregate, AggregateKind, JsonObject, Resource, RuleFormat } from '@/lib/api-types';
import {
  AI_SCENES,
  KIND_LABELS,
  RULE_TYPE_LABELS,
  type AggregateFilter,
} from './aggregate-options';
import { aggregateHasStoredToken, tokenFormErrors } from './aggregate-token';

export * from './aggregate-options';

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
  aiScene: string;
  aiModelIds: number[];
  aiStrategy: string;
  aiFailover: boolean;
  aiWeights: Record<string, string>;
  budget: BudgetForm;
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
  return [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))];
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

export function createAggregateForm(existing?: Aggregate | null): AggregateFormState {
  const config = asRecord(existing?.config);
  const sources: TvboxSourceForm[] = Array.isArray(config.sources)
    ? config.sources.map((item) => {
        const source = asRecord(item);
        return {
          name: toText(source.name),
          url: toText(source.url),
          enabled: source.enabled !== false,
        };
      })
    : [];
  const weights = asRecord(config.modelWeights);
  const aiWeights: Record<string, string> = {};
  for (const id of asNumberArray(config.modelIds)) {
    aiWeights[String(id)] = String(weights[String(id)] ?? 10);
  }
  return {
    kind: existing?.kind ?? 'substore',
    name: existing?.name ?? '',
    enabled: existing ? existing.enabled : true,
    tokenEnabled: aggregateHasStoredToken(existing),
    tokenKind: 'keep',
    tokenValue: '',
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
    aiScene: toText(config.scene, 'chat') || 'chat',
    aiModelIds: asNumberArray(config.modelIds),
    aiStrategy: ['first', 'weighted', 'normal'].includes(toText(config.strategy))
      ? toText(config.strategy)
      : 'weighted',
    aiFailover: config.failover !== false,
    aiWeights,
    budget: budgetFromConfig(config.budget),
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
  if (form.kind === 'ai') {
    const modelWeights: Record<string, number> = {};
    for (const id of form.aiModelIds) {
      const parsed = Number(form.aiWeights[String(id)] ?? 10);
      modelWeights[String(id)] =
        Number.isInteger(parsed) && parsed >= 1 && parsed <= 100 ? parsed : 10;
    }
    return {
      scene: form.aiScene,
      modelIds: form.aiModelIds,
      strategy: form.aiStrategy,
      failover: form.aiFailover,
      modelWeights,
      budget: budgetPayload(form.budget),
    };
  }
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
  };
  if (existing?.revision !== undefined) payload.revision = existing.revision;
  const tokenValue = form.tokenValue.trim();
  if (form.tokenKind === 'clear') payload.accessToken = '';
  else if (form.tokenKind === 'set' && tokenValue) payload.accessToken = tokenValue;
  if (form.kind === 'substore') payload.subscriptions = form.subscriptions;
  if (form.kind === 'rules') {
    payload.ruleIds = form.ruleIds;
    payload.rulePolicies = form.rulePolicies;
  }
  payload.config = kindConfig(form, existing);
  return payload;
}

export function validateAggregateForm(
  form: AggregateFormState,
  existing?: Aggregate | null,
): string[] {
  const errors: string[] = [];
  const name = form.name.trim();
  if (!name) errors.push('名称不能为空');
  else if (Array.from(name).length > 80) errors.push('名称不能超过 80 个字符');
  if (form.kind === 'substore' && !form.subscriptions.length) {
    errors.push('请至少选择一个代理订阅');
  }
  if (form.kind === 'rules' && !form.ruleIds.length) {
    errors.push(`请至少选择一个${RULE_TYPE_LABELS[form.ruleType] || '规则'}资源`);
  }
  if (form.kind === 'tvbox') {
    const enabledSources = form.tvboxSources.filter(
      (source) => source.enabled && source.url.trim(),
    );
    if (!enabledSources.length && !form.tvboxResourceIds.length) {
      errors.push('请至少启用一个 TVBox 源或勾选一个 TVBox 资源');
    }
    for (const source of form.tvboxSources) {
      if (source.enabled && !source.url.trim())
        errors.push(`源「${source.name || '未命名'}」缺少 URL`);
    }
  }
  if (
    form.kind === 'book_source' &&
    form.bookSourceMode === 'selected' &&
    !form.bookSourceIds.length
  ) {
    errors.push('请至少选择一个书源合集');
  }
  if (form.kind === 'ai') {
    if (!form.aiModelIds.length) errors.push('请至少选择一个 AI 模型');
    if (form.aiStrategy !== 'normal') {
      for (const id of form.aiModelIds) {
        const weight = Number(form.aiWeights[String(id)] ?? 10);
        if (!Number.isInteger(weight) || weight < 1 || weight > 100) {
          errors.push('模型权重必须是 1–100 的整数');
          break;
        }
      }
    }
  }
  if (!existing && (form.kind === 'ai' || form.kind === 'profile') && form.tokenKind === 'clear') {
    errors.push('AI 网关与整包配置必须启用访问密钥');
  }
  errors.push(...tokenFormErrors(form, existing));
  return errors;
}

export function generateAccessToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

export function aggregateMeta(aggregate: Aggregate): string[] {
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
    return [
      `${Number(stats.sources) || 0} 个源`,
      `${Number(stats.customResources) || 0} 个资源`,
      aggregate.cachedAt ? '缓存正常' : '待刷新',
    ];
  }
  if (aggregate.kind === 'book_source') {
    return [
      `${Number(stats.resources) || 0} 个合集`,
      aggregate.config?.healthFilter === 'reachable' ? '排除疑似失效' : '全部书源',
    ];
  }
  if (aggregate.kind === 'ai') {
    const scene = AI_SCENES.find((item) => item.value === aggregate.config?.scene) || AI_SCENES[0];
    return [
      `${Number(stats.models) || 0} 个模型`,
      scene.label,
      `${Number(stats.readyModels) || 0} 个可用`,
      aggregate.config?.failover === false ? '不故障转移' : '故障转移',
    ];
  }
  const config = asRecord(aggregate.config);
  return [
    `${Array.isArray(config.subscriptions) ? config.subscriptions.length : 0} 个订阅`,
    `${Array.isArray(config.rules) ? config.rules.length : 0} 个规则集`,
    `${Array.isArray(config.groups) ? config.groups.length : 0} 个策略组`,
    `终局 ${toText(config.final, 'PROXY')}`,
  ];
}

export function ruleTypeText(aggregate: Aggregate): string {
  if (aggregate.kind !== 'rules') return '';
  return RULE_TYPE_LABELS[toText(aggregate.config?.ruleType, 'proxy')] || '代理规则';
}

export function aggregateUrl(publicPath: string): string {
  if (!publicPath) return '';
  if (/^https?:\/\//i.test(publicPath)) return publicPath;
  return `${window.location.origin.replace(/\/+$/, '')}${publicPath}`;
}

export function withToken(url: string, token: string | null | undefined): string {
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

export function maskTokenUrl(url: string): string {
  return url.replace(/([?&]token=)[^&]*/i, '$1****');
}

export function formatsForAggregate(aggregate: Aggregate, formats: RuleFormat[]): RuleFormat[] {
  if (aggregate.kind === 'substore') return formats;
  return [];
}

export function resourcesOfKind(resources: Resource[], kind: Resource['kind']): Resource[] {
  return resources.filter((resource) => resource.kind === kind);
}

export function modelTypeOf(resource: Resource): string {
  const ai = asRecord(resource.ai);
  return toText(ai.modelType, 'chat') || 'chat';
}

export function sceneAccepts(scene: string, modelType: string): boolean {
  const info = AI_SCENES.find((item) => item.value === scene);
  return Boolean(info?.types.includes(modelType));
}
