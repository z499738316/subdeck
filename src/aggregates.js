import { db, findResourceById, listResourcesByKind } from './db.js';
import { sha1 } from './infra/crypto.js';
import { HttpError } from './errors.js';
import { LEGADO_BOOK_SOURCE_KIND, mergeBookSources, stringifyBookSources } from './legado.js';
import { getActiveSuspectHashes } from './book-source-checks.js';
import { normalizeRuleType } from './legado-rules.js';
import { clearTvboxCache, getTvboxCacheInfo } from './tvbox-aggregates.js';
import { fetchCollectionContent } from './substore.js';
import {
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_AI_MODEL_WEIGHT,
  DEFAULT_RULES_AGGREGATE_CONFIG,
} from './modules/aggregates/normalize/constants.js';
import {
  normalizeAiModelWeights,
  normalizeAiStrategy,
} from './modules/aggregates/normalize/ai-weights.js';
import { normalizeAggregateInput } from './modules/aggregates/normalize/index.js';
import { resolveAggregateCollection } from './modules/aggregates/config-build/collection.js';
import { buildAggregateConfig } from './modules/aggregates/config-build/generate.js';
import { previewConfigFromInput } from './modules/aggregates/config-build/preview.js';
import { AGGREGATE_FORMATS } from './modules/aggregates/stats/formats.js';
import { mapRowToAggregate } from './modules/aggregates/stats/rows.js';
import { aggregateStats } from './modules/aggregates/stats/stats.js';

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

export {
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  DEFAULT_RULES_AGGREGATE_CONFIG,
  normalizeAggregateInput,
  normalizeAiStrategy,
};

/*
 * 配置生成域与统计/行映射实现在 modules/aggregates/{config-build,stats}/（S4-10），
 * 常量与纯函数以同名再导出；本文件是这两个私有目录的唯一 owner。
 */
export {
  AGGREGATE_GROUPS,
  AGGREGATE_POLICIES,
  renderAggregateContent,
} from './modules/aggregates/config-build/yaml.js';
export { AGGREGATE_FORMATS } from './modules/aggregates/stats/formats.js';
export { buildRulesAggregateContent } from './modules/aggregates/config-build/rules-content.js';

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

/* ------------------------------------------------------------------ */
/* 数据行                                                              */
/* ------------------------------------------------------------------ */

/*
 * rowToAggregate 实现在 modules/aggregates/stats/rows.js（S4-10）。normalize/
 * 私有目录的常量与 AI 策略/权重 helper 由本文件以冻结 deps 注入，新目录不反向
 * 引用本文件（S4-7 先例）。
 */
const ROW_DEPS = Object.freeze({
  AGGREGATE_KINDS,
  DEFAULT_AGGREGATE_OPTIONS,
  normalizeAiStrategy,
  normalizeAiModelWeights,
});

export function rowToAggregate(row) {
  return mapRowToAggregate(row, ROW_DEPS);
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
      item && typeof item === 'object' ? String(item.name ?? '').trim() : String(item ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/*
 * aggregateStats 实现在 modules/aggregates/stats/stats.js（S4-10）。门面侧查询
 * 与私有 helper 以冻结 deps 注入。
 */
const STATS_DEPS = Object.freeze({
  findAggregateById,
  aggregateSubscriptionNames,
  listBookSourceAggregateResources,
  normalizeAiStrategy,
});

export function serializeAggregate(aggregate) {
  const { cachedContent, ...rest } = aggregate;
  const stats = aggregateStats(aggregate, STATS_DEPS);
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
      .get(String(slug), String(kind)),
  );
}

/* ------------------------------------------------------------------ */
/* 配置生成                                                            */
/* ------------------------------------------------------------------ */

/*
 * 配置生成域实现在 modules/aggregates/config-build/（S4-10）。门面能力与
 * normalize/ 私有依赖以冻结 deps 注入（S4-7 先例）；本目录不反向引用本文件。
 */
const CONFIG_BUILD_DEPS = Object.freeze({
  aggregateSubscriptionNames,
  DEFAULT_AGGREGATE_OPTIONS,
  normalizeAggregateInput,
  DEFAULT_AI_MODEL_WEIGHT,
  buildBookSourceAggregateContent,
});

export async function generateAggregateConfig(aggregate) {
  return buildAggregateConfig(aggregate, CONFIG_BUILD_DEPS);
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
      item?.enabled === false || !suspect.has(sha1(String(item?.bookSourceUrl ?? '').trim())),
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
  return previewConfigFromInput(input, baseUrl, CONFIG_BUILD_DEPS);
}

/**
 * 按订阅格式读取 Sub-Store 的原始输出。
 * Sub-Deck 不注入规则或代理组，所有格式均保持 Sub-Store 原样。
 */
export async function fetchAggregateFormat(
  aggregate,
  format,
  { includeUnsupportedProxy = false, prettyYaml = false, noFlow = false } = {},
) {
  if (aggregate.kind !== 'substore') {
    throw new HttpError(400, '只有订阅聚合支持订阅格式转换');
  }
  if (!format || typeof format !== 'object') {
    throw new HttpError(400, '订阅格式不正确');
  }

  const content = await fetchCollectionContent(
    await resolveAggregateCollection(aggregate, CONFIG_BUILD_DEPS),
    format.target,
    {
      includeUnsupportedProxy,
      prettyYaml,
      noFlow,
    },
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
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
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
      now,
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
     WHERE id = ?`,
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
    Number(id),
  );
  clearTvboxCache(id);
  return findAggregateById(id);
}

export function deleteAggregate(id) {
  clearTvboxCache(id);
  return db.prepare('DELETE FROM aggregates WHERE id = ?').run(Number(id)).changes > 0;
}
