import {
  db,
  findResourceById,
  isSubscriptionEnabled,
  listResourcesByKind,
} from './db.js';
import { randomToken, sha1 } from './crypto.js';
import { HttpError } from './errors.js';
import { budgetHasConfig, normalizeAiBudget } from './shared/ai/budget-config.js';
import {
  AI_AGGREGATE_SCENES,
  aiModelTypeInfo,
  aiSceneAcceptsModelType,
  aiSceneInfo,
  normalizeAiScene,
} from './shared/ai/protocol/index.js';
import {
  BEHAVIORS,
  FORMATS,
  isValidSlug,
  resourcePublicPath,
  isRuleLine,
  normalizeInterval,
  splitLines,
} from './resources.js';
import { normalizeRuleProviderYaml } from './proxy-rules.js';
import {
  aggregateCollectionName,
  ensureAggregateCollection,
  fetchCollectionContent,
  fetchCollectionProxies,
} from './substore.js';
import {
  LEGADO_BOOK_SOURCE_KIND,
  mergeBookSources,
  stringifyBookSources,
} from './legado.js';
import {
  getActiveSuspectHashes,
  previewBookSourceHealthAggregate,
} from './book-source-checks.js';
import {
  RULE_TYPES,
  RULE_TYPE_PROXY,
  isLegadoRuleType,
  legadoRuleLabel,
  mergeLegadoRules,
  normalizeRuleType,
} from './legado-rules.js';
import { normalizeTvboxSpec } from './tvbox.js';
import {
  clearTvboxCache,
  getTvboxCacheInfo,
  previewTvboxAggregate,
} from './tvbox-aggregates.js';
import {
  buildProfileContent,
  normalizeProfileConfig,
} from './profile.js';

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

export const AGGREGATE_KINDS = ['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile'];

// 切换策略保留「首个生效」「权重」「常规」三个值；random / round_robin 仅用于
// 兼容旧数据，读取和写入都会归一化为 weighted。
// normal（常规）按客户端请求的 model 在聚合内精确匹配同名资源，权重不参与路由。
const AI_STRATEGIES = new Set(['first', 'weighted', 'normal']);
const LEGACY_AI_STRATEGIES = new Set(['random', 'round_robin']);
const LEGACY_AI_STRATEGY_LABELS = {
  random: '随机切换',
  round_robin: '轮询',
};
const DEFAULT_AI_MODEL_WEIGHT = 10;
const MIN_AI_MODEL_WEIGHT = 1;
const MAX_AI_MODEL_WEIGHT = 100;

export function normalizeAiStrategy(value, fallback = 'weighted') {
  if (AI_STRATEGIES.has(value)) return value;
  if (LEGACY_AI_STRATEGIES.has(value)) return 'weighted';
  return fallback;
}

function isLegacyAiStrategy(value) {
  return LEGACY_AI_STRATEGIES.has(value);
}

/**
 * 解析单个模型权重。空值（未配置 / null / 空字符串）按默认 10 处理且不告警；
 * 其余不合法的数字（0、负数、小数、>100、非数字、布尔、对象等）同样回退 10，
 * 但会标记 invalid 供写入路径生成 warning。
 */
function readAiModelWeight(value) {
  if (value === undefined || value === null) {
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: false };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: false };
    const parsed = Number(trimmed);
    if (
      Number.isInteger(parsed) &&
      parsed >= MIN_AI_MODEL_WEIGHT &&
      parsed <= MAX_AI_MODEL_WEIGHT
    ) {
      return { weight: parsed, invalid: false };
    }
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
  }
  if (typeof value === 'number') {
    if (
      Number.isInteger(value) &&
      value >= MIN_AI_MODEL_WEIGHT &&
      value <= MAX_AI_MODEL_WEIGHT
    ) {
      return { weight: value, invalid: false };
    }
    return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
  }
  // 布尔、数组、对象等不能隐式转成有效权重。
  return { weight: DEFAULT_AI_MODEL_WEIGHT, invalid: true };
}

/**
 * 按 modelIds 生成有效权重表：
 * - 只为已选模型保留条目，未选中的权重静默丢弃；
 * - 缺省 / 空值按 10，非法值回退 10；
 * - 传入 warn 时才输出 warning，读取路径保持静默。
 */
function normalizeAiModelWeights(modelIds, rawWeights, { modelNames = null, warn = null } = {}) {
  const weights = {};
  let source = {};
  if (rawWeights !== undefined && rawWeights !== null) {
    if (typeof rawWeights !== 'object' || Array.isArray(rawWeights)) {
      if (warn) warn('模型权重格式不正确，已使用默认权重 10');
    } else {
      source = rawWeights;
    }
  }
  for (const id of modelIds) {
    const key = String(id);
    const parsed = readAiModelWeight(source[key]);
    weights[key] = parsed.weight;
    if (parsed.invalid && warn) {
      const name = modelNames?.get(id) || `#${id}`;
      warn(`「${name}」的权重不合法，已使用默认权重 10`);
    }
  }
  return weights;
}

export function aggregatePublicPath(aggregate) {
  if (aggregate?.kind === 'profile') return `/profile/${aggregate?.slug || ''}.yaml`;
  if (aggregate?.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate?.config?.ruleType);
    if (ruleType === 'replace') return `/rules/replacerule/${aggregate.slug}.json`;
    if (ruleType === 'toc') return `/rules/tocrule/${aggregate.slug}.json`;
    return `/rules/proxy/${aggregate.slug}.list`;
  }
  if (aggregate?.kind === 'tvbox') return `/tvbox/${aggregate.slug}.json`;
  if (aggregate?.kind === 'book_source') return `/booksource/${aggregate.slug}.json`;
  if (aggregate?.kind === 'ai') return `/cc/${aggregate.slug}`;
  return `/sub/${aggregate?.slug || ''}.yaml`;
}

export const DEFAULT_RULES_AGGREGATE_CONFIG = {
  ruleType: RULE_TYPE_PROXY,
  behavior: 'classical',
  format: 'text',
};

export const AGGREGATE_GROUPS = {
  proxy: '🚀 节点选择',
  auto: '♻️ 自动选择',
  direct: '🎯 全球直连',
  match: '🐟 漏网之鱼',
};

export const AGGREGATE_POLICIES = [
  AGGREGATE_GROUPS.proxy,
  AGGREGATE_GROUPS.auto,
  AGGREGATE_GROUPS.direct,
  'DIRECT',
  'REJECT',
];

export const DEFAULT_AGGREGATE_OPTIONS = {
  mixedPort: 7890,
  allowLan: false,
  ipv6: true,
  dns: 'fake-ip',
};

/**
 * 对外订阅格式。顺序与 Sub-Store 的「预览/拷贝订阅」保持一致。
 * - target 为 Sub-Store 的下载目标；
 * - 所有格式都原样输出 Sub-Store 内容，Sub-Deck 不注入规则或代理组。
 */
export const AGGREGATE_FORMATS = [
  {
    id: 'json',
    label: 'Plain JSON',
    target: 'JSON',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    description: '节点对象数组，便于自行处理',
  },
  {
    id: 'stash',
    label: 'Stash',
    target: 'Stash',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Stash 配置',
  },
  {
    id: 'mihomo',
    label: 'Clash.Meta (mihomo)',
    target: 'ClashMeta',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Clash.Meta / mihomo 配置',
  },
  {
    id: 'surfboard',
    label: 'Surfboard',
    target: 'Surfboard',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Surfboard 配置',
  },
  {
    id: 'surge',
    label: 'Surge',
    target: 'Surge',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Surge 配置',
  },
  {
    id: 'surgemac',
    label: 'SurgeMac',
    target: 'SurgeMac',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'SurgeMac 配置，必要时由 mihomo 接管不支持的协议',
  },
  {
    id: 'loon',
    label: 'Loon',
    target: 'Loon',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Loon 配置',
  },
  {
    id: 'egern',
    label: 'Egern',
    target: 'Egern',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Egern 配置',
  },
  {
    id: 'shadowrocket',
    label: 'Shadowrocket',
    target: 'Shadowrocket',
    ext: 'yaml',
    contentType: 'text/yaml; charset=utf-8',
    description: 'Shadowrocket 配置',
  },
  {
    id: 'quantumultx',
    label: 'QX (Quantumult X)',
    target: 'QuantumultX',
    ext: 'conf',
    contentType: 'text/plain; charset=utf-8',
    description: 'Quantumult X 配置',
  },
  {
    id: 'singbox',
    label: 'sing-box',
    target: 'singbox',
    ext: 'json',
    contentType: 'application/json; charset=utf-8',
    description: 'sing-box 配置',
  },
  {
    id: 'v2ray',
    label: 'V2Ray',
    target: 'V2Ray',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: 'Base64 编码的节点 URI 列表',
  },
  {
    id: 'uri',
    label: 'V2Ray URI',
    target: 'URI',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: '逐行节点 URI',
  },
  {
    id: 'default',
    label: '通用订阅',
    target: '',
    ext: 'txt',
    contentType: 'text/plain; charset=utf-8',
    description: 'Sub-Store 默认输出，通常为 Base64 节点列表',
  },
];

const AGGREGATE_FORMAT_BY_ID = new Map(AGGREGATE_FORMATS.map((format) => [format.id, format]));

const AGGREGATE_FORMAT_ALIASES = new Map([
  ['', 'mihomo'],
  ['default', 'default'],
  ['base64', 'default'],
  ['general', 'default'],
  ['通用', 'default'],
  ['通用订阅', 'default'],
  ['mihomo', 'mihomo'],
  ['meta', 'mihomo'],
  ['clash', 'mihomo'],
  ['clashmeta', 'mihomo'],
  ['stash', 'stash'],
  ['egern', 'egern'],
  ['surfboard', 'surfboard'],
  ['surge', 'surge'],
  ['surgemac', 'surgemac'],
  ['loon', 'loon'],
  ['shadowrocket', 'shadowrocket'],
  ['quantumultx', 'quantumultx'],
  ['qx', 'quantumultx'],
  ['singbox', 'singbox'],
  ['v2', 'v2ray'],
  ['v2ray', 'v2ray'],
  ['uri', 'uri'],
  ['json', 'json'],
]);

function formatKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '');
}

export function resolveAggregateFormat(value) {
  const key = formatKey(value);
  const id = AGGREGATE_FORMAT_ALIASES.get(key) || key;
  return AGGREGATE_FORMAT_BY_ID.get(id) || null;
}

export function getAggregateFormats() {
  return AGGREGATE_FORMATS.map((format) => ({
    id: format.id,
    label: format.label,
    ext: format.ext,
    contentType: format.contentType,
    aggregate: Boolean(format.aggregate),
    description: format.description || '订阅引擎原样输出',
  }));
}

const RESERVED_NODE_NAMES = new Set([
  ...Object.values(AGGREGATE_GROUPS),
  'DIRECT',
  'REJECT',
  'GLOBAL',
  'PASS',
]);

/* ------------------------------------------------------------------ */
/* 数据行                                                              */
/* ------------------------------------------------------------------ */

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function rowToAggregate(row) {
  if (!row) return null;
  const ruleIdsRaw = parseJson(row.rule_ids, []);
  const policiesRaw = parseJson(row.rule_policies, {});
  const optionsRaw = parseJson(row.options, {});
  const configRaw = parseJson(row.config, {});
  const kind = AGGREGATE_KINDS.includes(row.kind) ? row.kind : 'substore';
  let config =
    configRaw && typeof configRaw === 'object' && !Array.isArray(configRaw) ? configRaw : {};
  if (kind === 'profile') {
    // 读取时只做宽松归一化，不因旧数据/成员删除产生噪音；保存前再严格校验。
    config = normalizeProfileConfig(configRaw, { strict: false }).config;
  } else if (kind === 'rules') {
    const ruleType = normalizeRuleType(config.ruleType);
    config = isLegadoRuleType(ruleType)
      ? { ruleType }
      : {
          ruleType,
          behavior: BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical',
          format: FORMATS.includes(config.format) ? config.format : 'text',
        };
  } else if (kind === 'ai') {
    const modelIds = Array.isArray(config.modelIds)
      ? [...new Set(config.modelIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];
    // 读取时静默归一化：旧 random / round_robin 统一为 weighted，
    // 权重缺失或非法按 10 返回；这里不写库，也不触碰任何密钥字段。
    const budget = normalizeAiBudget(config.budget || {}, { strict: false }).value;
    config = {
      // 1.33.0 新增网关场景；旧聚合缺失或未知值按 chat，行为与 1.32.2 一致。
      scene: normalizeAiScene(config.scene),
      modelIds,
      strategy: normalizeAiStrategy(config.strategy),
      failover: config.failover !== false,
      modelWeights: normalizeAiModelWeights(modelIds, config.modelWeights),
      // D8：只有确实配置过预算时才输出 budget，未配置的旧聚合返回结构保持 1.29.1。
      ...(budgetHasConfig(budget) ? { budget } : {}),
    };
  } else if (kind === 'book_source') {
    config = {
      mode: config.mode === 'all' ? 'all' : 'selected',
      resourceIds: Array.isArray(config.resourceIds)
        ? [...new Set(config.resourceIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        : [],
      healthFilter: config.healthFilter === 'reachable' ? 'reachable' : 'all',
    };
  }
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind,
    collection: row.collection || '',
    config,
    ruleIds: Array.isArray(ruleIdsRaw) ? ruleIdsRaw.map(Number).filter((n) => n > 0) : [],
    rulePolicies:
      policiesRaw && typeof policiesRaw === 'object' && !Array.isArray(policiesRaw)
        ? policiesRaw
        : {},
    options: {
      ...DEFAULT_AGGREGATE_OPTIONS,
      ...(optionsRaw && typeof optionsRaw === 'object' && !Array.isArray(optionsRaw) ? optionsRaw : {}),
    },
    accessToken: row.access_token || '',
    enabled: Boolean(row.enabled),
    hidden: Boolean(row.hidden),
    revision: Number(row.revision),
    cachedContent: row.cached_content || '',
    cachedAt: row.cached_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 订阅聚合直接引用资源配置中的订阅名称。
 * 旧版聚合只保存 collection，读取时可由调用方补充成员，保持旧数据可用。
 */
export function aggregateSubscriptionNames(aggregate) {
  const raw = aggregate?.config?.subscriptions;
  if (!Array.isArray(raw)) return [];
  const names = [];
  for (const item of raw) {
    const name =
      item && typeof item === 'object'
        ? String(item.name ?? '').trim()
        : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

function aggregateStats(aggregate) {
  if (aggregate.kind === 'profile') {
    const config = aggregate.config || {};
    const subscriptions = Array.isArray(config.subscriptions) ? config.subscriptions : [];
    const rules = Array.isArray(config.rules) ? config.rules : [];
    const groups = Array.isArray(config.groups) ? config.groups : [];
    let enabledRules = 0;
    for (const entry of rules) {
      if (entry?.type === 'aggregate') {
        const source = findAggregateById(entry.id);
        if (
          source &&
          source.kind === 'rules' &&
          normalizeRuleType(source.config?.ruleType) === RULE_TYPE_PROXY &&
          source.enabled
        ) {
          enabledRules += 1;
        }
      } else {
        const source = findResourceById(entry?.id);
        if (
          source &&
          source.kind === 'rules' &&
          normalizeRuleType(source.ruleType) === RULE_TYPE_PROXY &&
          source.enabled
        ) {
          enabledRules += 1;
        }
      }
    }
    return {
      subscriptions: subscriptions.length,
      enabledSubscriptions: subscriptions.filter((item) => isSubscriptionEnabled(item?.name)).length,
      rules: rules.length,
      enabledRules,
      groups: groups.length,
      final: config.final || 'DIRECT',
      hasAccessToken: Boolean(aggregate.accessToken),
    };
  }
  if (aggregate.kind === 'rules') {
    const ruleType = normalizeRuleType(aggregate.config?.ruleType);
    let enabledRules = 0;
    for (const id of aggregate.ruleIds) {
      const resource = findResourceById(id);
      if (
        resource &&
        resource.kind === 'rules' &&
        resource.ruleType === ruleType &&
        resource.enabled
      ) {
        enabledRules += 1;
      }
    }
    const stats = {
      ruleType,
      ruleTypeLabel: legadoRuleLabel(ruleType),
      rules: aggregate.ruleIds.length,
      enabledRules,
    };
    if (ruleType === RULE_TYPE_PROXY) {
      stats.behavior = aggregate.config?.behavior || 'classical';
      stats.format = aggregate.config?.format || 'text';
    }
    return stats;
  }
  if (aggregate.kind === 'tvbox') {
    const sources = Array.isArray(aggregate.config?.sources) ? aggregate.config.sources : [];
    const customResourceIds = Array.isArray(aggregate.config?.customResourceIds)
      ? aggregate.config.customResourceIds
      : [];
    let enabledCustomResources = 0;
    for (const id of customResourceIds) {
      const resource = findResourceById(id);
      if (resource && resource.kind === 'tvbox_json' && resource.enabled) {
        enabledCustomResources += 1;
      }
    }
    return {
      sources: sources.length,
      enabledSources: sources.filter((source) => source && source.enabled !== false).length,
      customResources: customResourceIds.length,
      enabledCustomResources,
    };
  }
  if (aggregate.kind === 'book_source') {
    const resources = listBookSourceAggregateResources(aggregate);
    return {
      mode: aggregate.config?.mode === 'all' ? 'all' : 'selected',
      healthFilter: aggregate.config?.healthFilter === 'reachable' ? 'reachable' : 'all',
      resources: resources.length,
      enabledResources: resources.filter((resource) => resource.enabled).length,
    };
  }
  if (aggregate.kind === 'ai') {
    const modelIds = Array.isArray(aggregate.config?.modelIds) ? aggregate.config.modelIds : [];
    let enabledModels = 0;
    let readyModels = 0;
    for (const id of modelIds) {
      const resource = findResourceById(id);
      if (!resource || resource.kind !== 'ai_model') continue;
      if (resource.enabled) {
        enabledModels += 1;
        if (resource.ai?.auth === 'none' || resource.ai?.hasKey) readyModels += 1;
      }
    }
    const strategy = normalizeAiStrategy(aggregate.config?.strategy);
    return {
      models: modelIds.length,
      enabledModels,
      readyModels,
      strategy,
      failover: aggregate.config?.failover !== false,
    };
  }
  return {
    formats: AGGREGATE_FORMATS.length,
    subscriptions: aggregateSubscriptionNames(aggregate).length,
  };
}

export function serializeAggregate(aggregate) {
  const { cachedContent, ...rest } = aggregate;
  const stats = aggregateStats(aggregate);
  return {
    ...rest,
    subscriptions: aggregateSubscriptionNames(aggregate),
    publicPath: aggregatePublicPath(aggregate),
    stats,
    ruleCount: aggregate.ruleIds.length,
    cachedBytes: cachedContent ? Buffer.byteLength(cachedContent, 'utf8') : 0,
    ...(aggregate.kind === 'tvbox' ? { cache: getTvboxCacheInfo(aggregate.id) } : {}),
  };
}

export function listAggregates() {
  return db
    .prepare('SELECT * FROM aggregates WHERE hidden = 0 ORDER BY updated_at DESC, id DESC')
    .all()
    .map(rowToAggregate);
}

export function findAggregateById(id) {
  return rowToAggregate(db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)));
}

export function findAggregateBySlug(slug) {
  return rowToAggregate(db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(String(slug)));
}

export function findAggregateBySlugAndKind(slug, kind) {
  return rowToAggregate(
    db
      .prepare('SELECT * FROM aggregates WHERE slug = ? AND kind = ?')
      .get(String(slug), String(kind))
  );
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

function readSubscriptionNames(value, errors) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    errors.push('代理订阅列表格式不正确');
    return null;
  }
  const names = [];
  for (const raw of value) {
    const name = String(raw ?? '').trim();
    if (!name) continue;
    if (name.includes('/')) {
      errors.push('代理订阅名称不能包含 /');
      continue;
    }
    if (name.length > 128) {
      errors.push('代理订阅名称不能超过 128 个字符');
      continue;
    }
    if (!names.includes(name)) names.push(name);
  }
  if (names.length > 100) errors.push('订阅聚合最多选择 100 条代理订阅');
  return names;
}

export function normalizeAggregateInput(input = {}, existing = null) {
  const errors = [];
  const warnings = [];
  const fieldErrors = [];

  const name = String(input.name ?? existing?.name ?? '').trim();
  const slug = String(input.slug ?? existing?.slug ?? '').trim();
  // 聚合类型创建后不可变更，避免公开路径在客户端使用期间发生变化。
  const kind = String(existing ? existing.kind : (input.kind ?? 'substore'));
  const enabled =
    input.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(input.enabled);
  let accessToken = String(input.accessToken ?? existing?.accessToken ?? '').trim();
  const hidden =
    input.hidden === undefined ? Boolean(existing?.hidden) : Boolean(input.hidden);
  const collectionInput = String(input.collection ?? existing?.collection ?? '').trim();
  const subscriptions = readSubscriptionNames(
    input.subscriptions !== undefined ? input.subscriptions : existing?.config?.subscriptions,
    errors
  );

  if (!name) errors.push('名称不能为空');
  if (name.length > 80) errors.push('名称不能超过 80 个字符');
  if (!isValidSlug(slug)) {
    errors.push('公开链接只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符');
  }
  if (!AGGREGATE_KINDS.includes(kind)) errors.push('未知的聚合类型');
  if (accessToken && accessToken.length < 6) errors.push('访问密钥至少需要 6 个字符');

  let collection = existing?.collection || '';
  let ruleIds = Array.isArray(existing?.ruleIds) ? existing.ruleIds : [];
  let rulePolicies = existing?.rulePolicies || {};
  let options = existing?.options ? { ...DEFAULT_AGGREGATE_OPTIONS, ...existing.options } : {};
  let config = existing?.config && typeof existing.config === 'object' ? existing.config : {};

  if (kind === 'substore') {
    if (subscriptions !== null) {
      if (!subscriptions.length) errors.push('请至少选择一个代理订阅');
      // 新流程把订阅列表直接保存在聚合配置中，不再依赖用户维护的组合订阅。
      collection = '';
      config = { subscriptions };
    } else if (collectionInput) {
      // 兼容旧版 API：仍允许直接引用已有组合订阅，但界面不再提供该入口。
      collection = collectionInput;
      if (collection.length > 200) errors.push('组合订阅名称过长');
      config = {};
    } else {
      errors.push('请至少选择一个代理订阅');
    }

    const rawOptions = input.options ?? existing?.options ?? {};
    const sourceOptions =
      rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {};
    const mixedPortRaw = Number(sourceOptions.mixedPort ?? DEFAULT_AGGREGATE_OPTIONS.mixedPort);
    const mixedPort =
      Number.isInteger(mixedPortRaw) && mixedPortRaw >= 1 && mixedPortRaw <= 65535
        ? mixedPortRaw
        : DEFAULT_AGGREGATE_OPTIONS.mixedPort;
    if (
      sourceOptions.mixedPort !== undefined &&
      (!Number.isInteger(mixedPortRaw) || mixedPortRaw < 1 || mixedPortRaw > 65535)
    ) {
      warnings.push('混合端口不合法，已使用 7890');
    }
    options = {
      mixedPort,
      allowLan:
        sourceOptions.allowLan === undefined
          ? DEFAULT_AGGREGATE_OPTIONS.allowLan
          : Boolean(sourceOptions.allowLan),
      ipv6:
        sourceOptions.ipv6 === undefined
          ? DEFAULT_AGGREGATE_OPTIONS.ipv6
          : Boolean(sourceOptions.ipv6),
      dns: sourceOptions.dns === 'system' ? 'system' : 'fake-ip',
    };
  } else if (kind === 'rules') {
    const rawConfig = input.config ?? {};
    if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
      errors.push('规则聚合配置格式不正确');
    }
    const sourceConfig = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
    // 规则子类型创建后不可变更；旧聚合没有 ruleType，按代理规则处理。
    const ruleType = normalizeRuleType(existing ? existing.config?.ruleType : sourceConfig.ruleType);
    if (
      !existing &&
      sourceConfig.ruleType !== undefined &&
      sourceConfig.ruleType !== null &&
      !RULE_TYPES.includes(String(sourceConfig.ruleType))
    ) {
      warnings.push('未知的规则子类型，已使用代理规则');
    }
    const typeLabel = legadoRuleLabel(ruleType);
    let behavior = DEFAULT_RULES_AGGREGATE_CONFIG.behavior;
    let format = DEFAULT_RULES_AGGREGATE_CONFIG.format;
    if (ruleType === RULE_TYPE_PROXY) {
      behavior = BEHAVIORS.includes(String(sourceConfig.behavior))
        ? String(sourceConfig.behavior)
        : DEFAULT_RULES_AGGREGATE_CONFIG.behavior;
      format = FORMATS.includes(String(sourceConfig.format))
        ? String(sourceConfig.format)
        : DEFAULT_RULES_AGGREGATE_CONFIG.format;
      if (sourceConfig.behavior !== undefined && behavior !== sourceConfig.behavior) {
        warnings.push('规则 behavior 不合法，已使用 classical');
      }
      if (sourceConfig.format !== undefined && format !== sourceConfig.format) {
        warnings.push('规则输出格式不合法，已使用 text');
      }
    }

    const rawRuleIds = input.ruleIds ?? existing?.ruleIds ?? [];
    if (!Array.isArray(rawRuleIds)) errors.push('规则资源列表格式不正确');
    const seen = new Set();
    ruleIds = [];
    for (const raw of Array.isArray(rawRuleIds) ? rawRuleIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const resource = findResourceById(id);
      if (!resource) {
        warnings.push(`规则资源 #${id} 不存在，已忽略`);
        continue;
      }
      if (resource.kind !== 'rules') {
        warnings.push(`「${resource.name}」不是规则资源，已忽略`);
        continue;
      }
      if (resource.ruleType !== ruleType) {
        warnings.push(`「${resource.name}」不是${typeLabel}资源，已忽略`);
        continue;
      }
      if (!resource.enabled) {
        warnings.push(`「${resource.name}」已停用，暂不参与聚合`);
      } else if (ruleType === RULE_TYPE_PROXY && resource.behavior !== behavior) {
        warnings.push(
          `「${resource.name}」的 behavior 为 ${resource.behavior}，与聚合输出 ${behavior} 不一致，生成时会跳过`
        );
      }
      ruleIds.push(id);
    }
    if (!ruleIds.length) errors.push(`请至少选择一个${typeLabel}资源`);
    rulePolicies = {};
    options = {};
    config =
      ruleType === RULE_TYPE_PROXY
        ? { ruleType, behavior, format }
        : { ruleType };
  } else if (kind === 'tvbox') {
    let rawConfig = input.config ?? input.content ?? existing?.config ?? {};
    if (typeof rawConfig === 'string') {
      try {
        rawConfig = JSON.parse(rawConfig);
      } catch (err) {
        errors.push(`TVBox 聚合配置不是合法 JSON：${err.message}`);
        rawConfig = {};
      }
    }
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
      errors.push('TVBox 聚合配置必须是一个 JSON 对象');
      rawConfig = {};
    }
    const parsed = normalizeTvboxSpec(rawConfig);
    errors.push(...parsed.errors);
    warnings.push(...parsed.warnings);
    config = parsed.value;
    for (const id of config.customResourceIds || []) {
      const resource = findResourceById(id);
      if (!resource) {
        warnings.push(`TVBox 源 #${id} 不存在`);
      } else if (resource.kind !== 'tvbox_json') {
        warnings.push(`「${resource.name}」不是 TVBox 源`);
      } else if (!resource.enabled) {
        warnings.push(`TVBox 源「${resource.name}」已停用，暂不参与聚合`);
      }
    }
    ruleIds = [];
    rulePolicies = {};
    options = {};
    collection = existing?.collection || '';
  } else if (kind === 'ai') {
    const rawConfig = input.config ?? (existing?.kind === 'ai' ? existing.config : {});
    if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
      errors.push('AI 聚合配置格式不正确');
    }
    const sourceConfig =
      rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
    const rawModelIds = input.modelIds
      ?? sourceConfig.modelIds
      ?? (existing?.kind === 'ai' ? existing.config?.modelIds : []);
    if (!Array.isArray(rawModelIds)) errors.push('AI 模型列表格式不正确');
    const seenModels = new Set();
    const modelIds = [];
    const modelNames = new Map();
    for (const raw of Array.isArray(rawModelIds) ? rawModelIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seenModels.has(id)) continue;
      seenModels.add(id);
      const resource = findResourceById(id);
      if (!resource) {
        warnings.push(`AI 模型 #${id} 不存在，已忽略`);
        continue;
      }
      if (resource.kind !== 'ai_model') {
        warnings.push(`「${resource.name}」不是 AI 模型资源，已忽略`);
        continue;
      }
      if (!resource.enabled) {
        warnings.push(`「${resource.name}」已停用，暂不参与网关`);
      } else if (resource.ai?.auth !== 'none' && !resource.ai?.hasKey) {
        warnings.push(`「${resource.name}」还没有配置 API Key，请求时会跳过`);
      }
      modelNames.set(id, resource.name);
      modelIds.push(id);
    }
    if (!modelIds.length) errors.push('请至少选择一个 AI 模型');

    /*
     * 网关场景（1.33.0）：新建默认 chat，旧聚合缺失按 chat。服务端强校验，
     * 不依赖前端过滤；语音场景同时接受 TTS 与 ASR，其余场景只接受对应类型。
     */
    const rawScene =
      input.scene ??
      sourceConfig.scene ??
      (existing?.kind === 'ai' ? existing.config?.scene : undefined);
    let scene = normalizeAiScene(rawScene);
    if (rawScene !== undefined && rawScene !== null && rawScene !== '') {
      const candidate = String(rawScene).trim().toLowerCase();
      if (!AI_AGGREGATE_SCENES.includes(candidate)) {
        errors.push(`网关场景必须是 ${AI_AGGREGATE_SCENES.join(' / ')} 之一`);
      } else {
        scene = candidate;
      }
    }
    for (const id of modelIds) {
      const resource = findResourceById(id);
      const modelType = resource?.ai?.modelType || 'chat';
      if (aiSceneAcceptsModelType(scene, modelType)) continue;
      const typeLabel = aiModelTypeInfo(modelType)?.label || modelType;
      const sceneLabel = aiSceneInfo(scene)?.label || scene;
      errors.push(
        `模型「${modelNames.get(id) || resource?.name || `#${id}`}」是「${typeLabel}」，不能加入${sceneLabel}`
      );
    }

    // 新写入产生 first / weighted / normal；旧 random / round_robin 升级为 weighted 并提示，
    // 未知值同样回退 weighted，但不让已有脚本直接 400。
    const rawStrategy = sourceConfig.strategy;
    let strategy = 'weighted';
    if (AI_STRATEGIES.has(rawStrategy)) {
      strategy = rawStrategy;
    } else if (isLegacyAiStrategy(rawStrategy)) {
      warnings.push(
        `切换策略「${LEGACY_AI_STRATEGY_LABELS[rawStrategy]}」已升级为「权重」`
      );
    } else if (rawStrategy !== undefined && rawStrategy !== null) {
      warnings.push('切换策略不合法，已使用权重');
    }
    // 「首个生效」也可以开启故障转移：正常从第 1 个开始，失败后按顺序尝试下一个。
    const failover =
      sourceConfig.failover === undefined ? true : Boolean(sourceConfig.failover);
    const modelWeights = normalizeAiModelWeights(modelIds, sourceConfig.modelWeights, {
      modelNames,
      // 常规策略不使用权重：权重错误既不阻塞保存也不提示；值仍按 modelIds
      // 归一化后原样保存，切回「权重」后继续使用。
      warn: strategy === 'normal' ? null : (message) => warnings.push(message),
    });

    // D8：预算未提交时保留已有配置；提交空对象视为清空。
    let budget = existing?.kind === 'ai' ? existing.config?.budget || null : null;
    if (sourceConfig.budget !== undefined) {
      if (
        sourceConfig.budget === null ||
        sourceConfig.budget === '' ||
        (typeof sourceConfig.budget === 'object' &&
          !Array.isArray(sourceConfig.budget) &&
          Object.keys(sourceConfig.budget).length === 0)
      ) {
        budget = null;
      } else if (typeof sourceConfig.budget !== 'object' || Array.isArray(sourceConfig.budget)) {
        errors.push('预算配置格式不正确');
      } else {
        const budgetResult = normalizeAiBudget(sourceConfig.budget);
        errors.push(...budgetResult.errors);
        budget = budgetResult.value;
      }
    }

    collection = '';
    ruleIds = [];
    rulePolicies = {};
    options = {};
    config = {
      scene,
      modelIds,
      strategy,
      failover,
      modelWeights,
      ...(budget ? { budget } : {}),
    };
    // 网关 token 与上游 API Key 分开；AI 聚合必须鉴权，未填写时自动生成。
    if (!accessToken) {
      accessToken = randomToken(24);
      warnings.push('AI 网关必须启用访问密钥，已自动生成');
    }
  } else if (kind === 'book_source') {
    const rawConfig = input.config ?? {};
    if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
      errors.push('书源订阅配置格式不正确');
    }
    const sourceConfig =
      rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
    const rawMode =
      input.mode
      ?? sourceConfig.mode
      ?? (existing?.kind === 'book_source' ? existing.config?.mode : undefined);
    const mode = rawMode === 'all' ? 'all' : 'selected';
    if (rawMode !== undefined && rawMode !== 'all' && rawMode !== 'selected') {
      warnings.push('书源订阅成员模式不合法，已使用手动选择');
    }
    const resourceIds = [];
    if (mode === 'all') {
      // 自动模式不需要预先勾选：公开链接生成时动态读取全部书源合集。
      if (!listResourcesByKind(LEGADO_BOOK_SOURCE_KIND).length) {
        warnings.push('当前还没有书源合集，添加后会自动加入订阅');
      }
    } else {
      const rawIds =
        input.resourceIds
        ?? sourceConfig.resourceIds
        ?? (existing?.kind === 'book_source' ? existing.config?.resourceIds : []);
      if (!Array.isArray(rawIds)) errors.push('书源合集列表格式不正确');
      const seenSources = new Set();
      for (const raw of Array.isArray(rawIds) ? rawIds : []) {
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0 || seenSources.has(id)) continue;
        seenSources.add(id);
        const resource = findResourceById(id);
        if (!resource) {
          warnings.push(`书源合集 #${id} 不存在，已忽略`);
          continue;
        }
        if (resource.kind !== LEGADO_BOOK_SOURCE_KIND) {
          warnings.push(`「${resource.name}」不是书源合集，已忽略`);
          continue;
        }
        if (!resource.enabled) {
          warnings.push(`「${resource.name}」已停用，暂不参与聚合`);
        }
        resourceIds.push(id);
      }
      if (!resourceIds.length) errors.push('请至少选择一个书源合集');
    }

    const rawHealthFilter =
      input.healthFilter
      ?? sourceConfig.healthFilter
      ?? (existing?.kind === 'book_source' ? existing.config?.healthFilter : undefined);
    const healthFilter = rawHealthFilter === 'reachable' ? 'reachable' : 'all';
    if (rawHealthFilter !== undefined && rawHealthFilter !== 'all' && rawHealthFilter !== 'reachable') {
      warnings.push('健康过滤参数不合法，已使用「全部书源」');
    }

    collection = '';
    ruleIds = [];
    rulePolicies = {};
    options = {};
    config = { mode, resourceIds, healthFilter };
  } else if (kind === 'profile') {
    let rawConfig = input.config;
    if (rawConfig === undefined) rawConfig = existing?.config ?? {};
    if (rawConfig && (typeof rawConfig !== 'object' || Array.isArray(rawConfig))) {
      errors.push('整包配置格式不正确');
      fieldErrors.push({ field: 'config', message: '整包配置格式不正确' });
      rawConfig = existing?.config ?? {};
    }
    const normalized = normalizeProfileConfig(rawConfig, {
      previous: existing?.kind === 'profile' ? existing.config : null,
      warnings,
      errors,
      fieldErrors,
    });
    config = normalized.config;
    collection = '';
    ruleIds = [];
    rulePolicies = {};
    options = {};
    // 整包配置天然包含订阅 token，必须启用访问密钥且不提供关闭入口。
    if (!accessToken) {
      if (existing?.accessToken) {
        accessToken = existing.accessToken;
      } else {
        accessToken = randomToken(24);
        warnings.push('整包配置必须启用访问密钥，已自动生成');
      }
    }
  }

  return {
    errors,
    warnings,
    fieldErrors,
    value: {
      slug,
      name,
      kind,
      collection,
      config,
      ruleIds,
      rulePolicies,
      options,
      accessToken,
      enabled,
      hidden,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 配置生成                                                            */
/* ------------------------------------------------------------------ */

function quote(value) {
  return JSON.stringify(String(value ?? ''));
}

function comment(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ');
}

function sanitizeProviderName(value) {
  const name = String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+/, '');
  return name || 'rules';
}

function uniqueNodeName(original, used) {
  let base = String(original || '').trim();
  if (!base) return '';
  if (RESERVED_NODE_NAMES.has(base)) base = `${base} (节点)`;
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${base} ${index}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function pushGroup(lines, name, type, proxies, extra = []) {
  lines.push(`  - name: ${quote(name)}`);
  lines.push(`    type: ${type}`);
  for (const line of extra) lines.push(`    ${line}`);
  lines.push('    proxies:');
  for (const proxyName of proxies) lines.push(`      - ${quote(proxyName)}`);
}

async function resolveAggregateCollection(aggregate) {
  const all = aggregateSubscriptionNames(aggregate);
  const subscriptions = all.filter(isSubscriptionEnabled);
  if (subscriptions.length) {
    const name = aggregateCollectionName(aggregate.id);
    await ensureAggregateCollection(name, subscriptions, { displayName: aggregate.name || '' });
    return name;
  }
  if (all.length) {
    throw new HttpError(503, `订阅聚合「${aggregate.name}」中的代理订阅均已停用`);
  }
  if (aggregate.collection) return aggregate.collection;
  throw new HttpError(400, '请至少选择一个代理订阅');
}

export async function generateAggregateConfig(aggregate) {
  const collection = await resolveAggregateCollection(aggregate);
  const proxies = await fetchCollectionProxies(collection);
  if (!proxies.length) {
    throw new HttpError(502, `订阅聚合「${aggregate.name}」中没有可用节点`);
  }

  const usedNames = new Set();
  const nodes = [];
  for (const rawProxy of proxies) {
    const proxy = { ...rawProxy };
    for (const key of Object.keys(proxy)) {
      if (key.startsWith('_')) delete proxy[key];
    }
    const finalName = uniqueNodeName(proxy.name, usedNames);
    if (!finalName) continue;
    proxy.name = finalName;
    nodes.push(proxy);
  }
  if (!nodes.length) {
    throw new HttpError(502, `订阅聚合「${aggregate.name}」中没有可用节点`);
  }

  const nodeNames = nodes.map((node) => node.name);
  const options = { ...DEFAULT_AGGREGATE_OPTIONS, ...(aggregate.options || {}) };
  const lines = [];
  lines.push('# Sub-Deck 聚合配置');
  const subscriptions = aggregateSubscriptionNames(aggregate);
  const sourceLabel = subscriptions.length
    ? `代理订阅 ${subscriptions.map((name) => `「${comment(name)}」`).join('、')}`
    : `组合订阅「${comment(aggregate.collection)}」`;
  lines.push(`# 节点来源：${sourceLabel}`);
  lines.push(`# 节点数量：${nodes.length}`);
  lines.push('# 由 Sub-Deck 自动生成，请勿手动修改');
  lines.push('');
  lines.push(`mixed-port: ${options.mixedPort}`);
  lines.push(`allow-lan: ${Boolean(options.allowLan)}`);
  lines.push('mode: rule');
  lines.push('log-level: info');
  lines.push(`ipv6: ${Boolean(options.ipv6)}`);
  if (options.dns === 'fake-ip') {
    lines.push('');
    lines.push('dns:');
    lines.push('  enable: true');
    lines.push('  ipv6: false');
    lines.push('  enhanced-mode: fake-ip');
    lines.push('  fake-ip-range: 198.18.0.1/16');
    lines.push('  fake-ip-filter:');
    lines.push('    - "*.lan"');
    lines.push('    - "*.local"');
    lines.push('  nameserver:');
    lines.push('    - "223.5.5.5"');
    lines.push('    - "119.29.29.29"');
    lines.push('  fallback:');
    lines.push('    - "https://1.1.1.1/dns-query"');
    lines.push('    - "https://8.8.8.8/dns-query"');
  }
  lines.push('');
  lines.push('proxies:');
  for (const node of nodes) lines.push(`  - ${JSON.stringify(node)}`);
  lines.push('');
  lines.push('proxy-groups:');
  pushGroup(
    lines,
    AGGREGATE_GROUPS.proxy,
    'select',
    [AGGREGATE_GROUPS.auto, 'DIRECT', ...nodeNames]
  );
  pushGroup(lines, AGGREGATE_GROUPS.auto, 'url-test', nodeNames, [
    `url: "http://www.gstatic.com/generate_204"`,
    'interval: 300',
    'tolerance: 50',
    'lazy: true',
  ]);
  pushGroup(lines, AGGREGATE_GROUPS.direct, 'select', ['DIRECT', AGGREGATE_GROUPS.proxy]);
  pushGroup(lines, AGGREGATE_GROUPS.match, 'select', [AGGREGATE_GROUPS.proxy, 'DIRECT']);

  const providerLines = [];
  const ruleLines = [];
  const usedProviders = new Set();
  const skipped = [];
  let providerCount = 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      continue;
    }
    if (!resource.enabled) {
      skipped.push(resource.name);
      continue;
    }

    let providerName = sanitizeProviderName(`rules_${resource.slug}`);
    let suffix = 2;
    while (usedProviders.has(providerName)) {
      providerName = sanitizeProviderName(`rules_${resource.slug}_${suffix}`);
      suffix += 1;
    }
    usedProviders.add(providerName);

    const tokenQuery = resource.accessToken
      ? `?token=${encodeURIComponent(resource.accessToken)}`
      : '';
    const publicPath = resourcePublicPath(resource) || `/rules/proxy/${resource.slug}.list`;
    const url = `{{BASE}}${publicPath}${tokenQuery}`;
    const behavior = ['classical', 'domain', 'ipcidr'].includes(resource.behavior)
      ? resource.behavior
      : 'classical';
    const format = resource.format === 'yaml' ? 'yaml' : 'text';
    const policy = AGGREGATE_POLICIES.includes(aggregate.rulePolicies?.[String(id)])
      ? aggregate.rulePolicies[String(id)]
      : AGGREGATE_GROUPS.proxy;

    providerLines.push(`  ${quote(providerName)}:`);
    providerLines.push('    type: http');
    providerLines.push(`    behavior: ${behavior}`);
    providerLines.push(`    format: ${format}`);
    providerLines.push(`    url: ${quote(url)}`);
    providerLines.push(`    interval: ${normalizeInterval(resource.interval)}`);
    providerLines.push(`    path: ${quote(`./rules/${providerName}.yaml`)}`);
    ruleLines.push(`RULE-SET,${providerName},${policy}`);
    providerCount += 1;
  }

  if (skipped.length) {
    lines.push('');
    for (const name of skipped) {
      lines.push(`# 规则集「${comment(name)}」未发布，已跳过`);
    }
  }

  if (providerLines.length) {
    lines.push('');
    lines.push('rule-providers:');
    lines.push(...providerLines);
  }

  lines.push('');
  lines.push('rules:');
  for (const rule of ruleLines) lines.push(`  - ${quote(rule)}`);
  lines.push(`  - ${quote(`MATCH,${AGGREGATE_GROUPS.match}`)}`);
  lines.push('');

  return {
    content: lines.join('\n'),
    stats: {
      proxies: nodes.length,
      providers: providerCount,
      rules: ruleLines.length + 1,
      skipped: skipped.length,
    },
  };
}

export function renderAggregateContent(content, baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return String(content || '').replaceAll('{{BASE}}', () => base);
}

/**
 * 合并多条代理规则资源。
 *
 * 聚合配置自身声明 behavior / format；behavior 不一致的资源会被跳过，
 * 因为 classical、domain、ipcidr 三种规则格式不能混在同一个 rule-provider
 * 里。已停用的资源即使之前勾选过，也不会参与本次输出。
 */
export function buildRulesAggregateContent(aggregate) {
  const config = aggregate.config || {};
  const ruleType = normalizeRuleType(config.ruleType);
  if (isLegadoRuleType(ruleType)) {
    const typeLabel = legadoRuleLabel(ruleType);
    const resources = [];
    for (const id of aggregate.ruleIds || []) {
      const resource = findResourceById(id);
      if (resource && resource.kind === 'rules' && resource.ruleType === ruleType) {
        resources.push(resource);
      }
    }
    const result = mergeLegadoRules(resources, ruleType, {
      label: `${typeLabel}聚合「${aggregate.name || '未命名'}」`,
    });
    const skipped = result.skipped || [];
    return {
      content: result.content,
      contentType: result.contentType,
      lastModified: result.lastModified
        ? new Date(result.lastModified).toISOString()
        : aggregate.updatedAt,
      stats: result.stats,
      skipped,
      warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
    };
  }

  const behavior = BEHAVIORS.includes(config.behavior) ? config.behavior : 'classical';
  const format = FORMATS.includes(config.format) ? config.format : 'text';
  const lines = [];
  const seen = new Set();
  const included = [];
  const skipped = [];
  let duplicates = 0;
  let lastModified = Date.parse(aggregate.updatedAt || '') || 0;

  for (const id of aggregate.ruleIds || []) {
    const resource = findResourceById(id);
    if (
      !resource ||
      resource.kind !== 'rules' ||
      normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY
    ) {
      continue;
    }
    if (!resource.enabled) {
      skipped.push({ name: resource.name, reason: '已停用' });
      continue;
    }
    if (resource.behavior !== behavior) {
      skipped.push({ name: resource.name, reason: `behavior 为 ${resource.behavior}` });
      continue;
    }
    const resourceUpdated = Date.parse(resource.updatedAt || '') || 0;
    if (resourceUpdated > lastModified) lastModified = resourceUpdated;

    // 升级前保存的 YAML rule-provider 可能仍是整段 payload；聚合时先
    // 转成逐行规则，避免把 payload: 和 "- ..." 当成有效规则行。
    const yaml = normalizeRuleProviderYaml(resource.content);
    let added = 0;
    for (const line of splitLines(yaml.converted ? yaml.content : resource.content)) {
      if (!isRuleLine(line)) continue;
      const trimmed = line.trim();
      if (seen.has(trimmed)) {
        duplicates += 1;
        continue;
      }
      seen.add(trimmed);
      lines.push(trimmed);
      added += 1;
    }
    included.push({ name: resource.name, rules: added });
  }

  if (!lines.length) {
    const reason = skipped.length
      ? `没有可用的代理规则：${skipped.map((item) => `${item.name}（${item.reason}）`).join('、')}`
      : '代理规则聚合中没有启用中的规则';
    throw new HttpError(502, reason, { skipped });
  }

  const header = [
    '# Sub-Deck 代理规则聚合',
    `# 规则来源：${included.map((item) => comment(item.name)).join('、')}`,
    `# 规则数量：${lines.length}`,
  ];
  const sourceNote = skipped.map(
    (item) => `# 已跳过「${comment(item.name)}」：${comment(item.reason)}`
  );
  const comments = [...header, ...sourceNote, ''].join('\n');

  let body;
  if (format === 'yaml') {
    body = `${comments}payload:\n${lines.map((line) => `  - ${JSON.stringify(line)}`).join('\n')}\n`;
  } else {
    body = `${comments}${lines.join('\n')}\n`;
  }

  return {
    content: body,
    contentType: format === 'yaml' ? 'text/yaml; charset=utf-8' : 'text/plain; charset=utf-8',
    lastModified: lastModified ? new Date(lastModified).toISOString() : aggregate.updatedAt,
    stats: {
      resources: included.length,
      rules: lines.length,
      duplicates,
      skipped: skipped.length,
      behavior,
      format,
    },
    skipped,
    warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
  };
}

/**
 * 合并勾选的书源资源。
 *
 * 输出必须是纯 JSON 数组，不能带注释；按资源顺序收集书源，重复
 * bookSourceUrl 保留最先出现的书源。停用的资源不参与输出。
 */
function listBookSourceAggregateResources(aggregate) {
  const config = aggregate?.config || {};
  if (config.mode === 'all') {
    // 自动模式按创建顺序读取全部书源合集，保证重复书源始终保留最早创建的那一份。
    return listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  }
  const ids = Array.isArray(config.resourceIds) ? config.resourceIds : [];
  const resources = [];
  for (const id of ids) {
    const resource = findResourceById(id);
    if (resource && resource.kind === LEGADO_BOOK_SOURCE_KIND) resources.push(resource);
  }
  return resources;
}

export function buildBookSourceAggregateContent(aggregate) {
  const resources = listBookSourceAggregateResources(aggregate);

  const result = mergeBookSources(resources, {
    label: `书源订阅「${aggregate.name || '未命名'}」`,
  });
  const skipped = result.skipped || [];
  const healthFilter = aggregate?.config?.healthFilter === 'reachable' ? 'reachable' : 'all';
  if (healthFilter !== 'reachable') {
    return {
      content: result.content,
      contentType: result.contentType,
      lastModified: result.lastModified
        ? new Date(result.lastModified).toISOString()
        : aggregate.updatedAt,
      stats: result.stats,
      skipped,
      warnings: skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
    };
  }

  // reachable：在现有合并/去重之后，仅排除 30 天内明确疑似失效的书源。
  // 未知、未体检、结果过期、已停用条目全部保留；公开请求只读数据库。
  let mergedItems;
  try {
    mergedItems = JSON.parse(result.content);
  } catch {
    throw new HttpError(502, '书源订阅内容生成失败');
  }
  const suspect = getActiveSuspectHashes();
  // 已停用书源条目不参与体检，也没有可信的最新结论，必须原样保留。
  const kept = mergedItems.filter(
    (item) =>
      item?.enabled === false ||
      !suspect.has(sha1(String(item?.bookSourceUrl ?? '').trim()))
  );
  if (!kept.length) {
    throw new HttpError(502, '书源订阅中没有网络可达书源', { excluded: mergedItems.length });
  }
  const excluded = mergedItems.length - kept.length;
  return {
    content: stringifyBookSources(kept),
    contentType: result.contentType,
    lastModified: result.lastModified
      ? new Date(result.lastModified).toISOString()
      : aggregate.updatedAt,
    stats: {
      ...result.stats,
      bookSources: kept.length,
      excluded,
      healthFilter,
    },
    skipped,
    warnings: [
      ...skipped.map((item) => `「${item.name}」${item.reason}，已跳过`),
      ...(excluded ? [`已排除 ${excluded} 条 30 天内疑似失效的书源`] : []),
    ],
  };
}

export async function previewAggregateConfig(input, baseUrl) {
  const { errors, warnings, value } = normalizeAggregateInput(input);
  if (errors.length) throw new HttpError(400, errors[0], { errors });

  if (value.kind === 'rules') {
    const result = buildRulesAggregateContent({
      ...value,
      id: 0,
      updatedAt: new Date().toISOString(),
    });
    return {
      kind: 'rules',
      ruleType: value.config.ruleType,
      content: result.content,
      contentType: result.contentType,
      stats: result.stats,
      skipped: result.skipped,
      warnings: [...warnings, ...result.warnings],
    };
  }

  if (value.kind === 'book_source') {
    let result;
    try {
      result = buildBookSourceAggregateContent({
        ...value,
        id: 0,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      result = {
        content: '[]\n',
        contentType: 'application/json; charset=utf-8',
        stats: { resources: 0, bookSources: 0, duplicates: 0, skipped: 0 },
        skipped: [],
        warnings: [err.message || '当前范围没有可用书源'],
      };
    }
    const health = previewBookSourceHealthAggregate({
      mode: value.config.mode,
      resourceIds: value.config.resourceIds,
      healthFilter: value.config.healthFilter,
    });
    return {
      kind: 'book_source',
      content: result.content,
      contentType: result.contentType,
      stats: { ...result.stats, health },
      skipped: result.skipped,
      warnings: [...warnings, ...result.warnings, ...health.warnings],
    };
  }

  if (value.kind === 'tvbox') {
    const preview = previewTvboxAggregate(value.config, baseUrl);
    return { kind: 'tvbox', ...preview, warnings: [...warnings, ...preview.warnings] };
  }

  if (value.kind === 'ai') {
    const models = [];
    const modelWeights = value.config.modelWeights || {};
    for (const id of value.config.modelIds) {
      const resource = findResourceById(id);
      if (!resource || resource.kind !== 'ai_model') continue;
      models.push({
        id: resource.id,
        name: resource.name,
        model: resource.ai?.model || '',
        protocol: resource.ai?.protocol || 'anthropic',
        endpointTypes: (resource.ai?.endpoints || []).map((item) => item.type),
        enabled: Boolean(resource.enabled),
        hasKey: Boolean(resource.ai?.hasKey),
        auth: resource.ai?.auth || 'auto',
        // 权重不是密钥，可明文展示；缺省按 10，与读接口口径一致。
        weight: modelWeights[String(resource.id)] ?? DEFAULT_AI_MODEL_WEIGHT,
      });
    }
    const gateway = `${String(baseUrl || '').replace(/\/+$/, '')}/cc/${value.slug}`;
    return {
      kind: 'ai',
      content: JSON.stringify(
        {
          gateway,
          strategy: value.config.strategy,
          failover: value.config.failover,
          models,
        },
        null,
        2
      ),
      contentType: 'application/json; charset=utf-8',
      stats: {
        models: models.length,
        enabledModels: models.filter((model) => model.enabled).length,
        readyModels: models.filter(
          (model) => model.enabled && (model.hasKey || model.auth === 'none')
        ).length,
        strategy: value.config.strategy,
        failover: value.config.failover,
      },
      warnings,
    };
  }

  if (value.kind === 'profile') {
    const generated = buildProfileContent(
      { ...value, id: 0, name: value.name },
      { baseUrl, maskTokens: true, createLinks: false }
    );
    return {
      kind: 'profile',
      content: generated.content,
      contentType: 'text/yaml; charset=utf-8',
      stats: generated.stats,
      skipped: generated.skipped,
      warnings: [...warnings, ...generated.warnings],
      tokensMasked: true,
    };
  }

  const generated = await generateAggregateConfig(value);
  return {
    kind: 'substore',
    content: renderAggregateContent(generated.content, baseUrl),
    stats: generated.stats,
    warnings,
  };
}

/**
 * 按订阅格式读取 Sub-Store 的原始输出。
 * Sub-Deck 不注入规则或代理组，所有格式均保持 Sub-Store 原样。
 */
export async function fetchAggregateFormat(
  aggregate,
  format,
  {
    includeUnsupportedProxy = false,
    prettyYaml = false,
    noFlow = false,
  } = {}
) {
  if (aggregate.kind !== 'substore') {
    throw new HttpError(400, '只有订阅聚合支持订阅格式转换');
  }
  if (!format || typeof format !== 'object') {
    throw new HttpError(400, '订阅格式不正确');
  }

  const content = await fetchCollectionContent(
    await resolveAggregateCollection(aggregate),
    format.target,
    {
      includeUnsupportedProxy,
      prettyYaml,
      noFlow,
    }
  );
  if (!content) {
    throw new HttpError(502, `订阅引擎格式「${format.label}」没有返回内容`);
  }
  return {
    content,
    contentType: format.contentType,
    passthrough: true,
  };
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

export function insertAggregate(value) {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    )
    .run(
      value.slug,
      value.name,
      value.kind || 'substore',
      value.collection,
      JSON.stringify(value.ruleIds),
      JSON.stringify(value.rulePolicies),
      JSON.stringify(value.options),
      JSON.stringify(value.config || {}),
      value.accessToken || null,
      value.enabled ? 1 : 0,
      value.hidden ? 1 : 0,
      now,
      now
    );
  return findAggregateById(result.lastInsertRowid);
}

export function updateAggregate(id, value) {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE aggregates SET
      slug = ?, name = ?, kind = ?, collection = ?, rule_ids = ?, rule_policies = ?,
      options = ?, config = ?, access_token = ?, enabled = ?, hidden = ?,
      revision = revision + 1, cached_content = NULL, cached_at = NULL, updated_at = ?
     WHERE id = ?`
  ).run(
    value.slug,
    value.name,
    value.kind || 'substore',
    value.collection,
    JSON.stringify(value.ruleIds),
    JSON.stringify(value.rulePolicies),
    JSON.stringify(value.options),
    JSON.stringify(value.config || {}),
    value.accessToken || null,
    value.enabled ? 1 : 0,
    value.hidden ? 1 : 0,
    now,
    Number(id)
  );
  clearTvboxCache(id);
  return findAggregateById(id);
}

export function deleteAggregate(id) {
  clearTvboxCache(id);
  return db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id)).changes > 0;
}
