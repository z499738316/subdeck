import { allocateSlug, aggregateSlugPrefix, resourceSlugPrefix } from '../../src/shared/slug.js';
import { tableExists } from './migration-util.js';

/*
 * P8-R3 全量重随机计划（只读）。
 *
 * 所有既有对象都分配新值（action=update、keep=0），即使旧值已符合随机格式。
 * 每个命名空间维护两份集合：
 * - old：迁移前该命名空间全部旧 slug；
 * - used：本次已分配的新 slug。
 * allocateSlug 的 exists 同时检查两者，保证 new != old 且新集合与旧集合不相交，
 * 旧链接不会命中另一个对象。随机源固定为 src/shared/slug.js 的默认实现，
 * 测试可注入 randomSuffix 构造碰撞场景。
 */

const RESOURCE_KINDS = new Set([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
]);
const AGGREGATE_KINDS = new Set(['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile']);

function parseConfig(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function effectiveResourceKind(kind) {
  return kind === 'mihomo_rules' ? 'rules' : kind;
}

function effectiveAggregateKind(kind) {
  return AGGREGATE_KINDS.has(kind) ? kind : 'substore';
}

function aggregateRuleType(row) {
  const config = parseConfig(row.config);
  return config.ruleType === 'replace' || config.ruleType === 'toc' ? config.ruleType : 'proxy';
}

function resourcePrefix(row) {
  const kind = effectiveResourceKind(row.kind);
  if (!RESOURCE_KINDS.has(kind)) throw new Error(`未知资源类型：id=${row.id}`);
  return resourceSlugPrefix(kind, row.rule_type);
}

function aggregatePrefix(row) {
  const kind = effectiveAggregateKind(row.kind);
  return aggregateSlugPrefix(kind, kind === 'rules' ? aggregateRuleType(row) : '');
}

function columnNames(db, table) {
  if (!tableExists(db, table)) return [];
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((column) => column.name);
}

function readResources(db) {
  if (!tableExists(db, 'resources')) return [];
  return db.prepare('SELECT id, slug, kind, rule_type FROM resources ORDER BY id').all();
}

function readAggregates(db) {
  if (!tableExists(db, 'aggregates')) return [];
  const hasHidden = columnNames(db, 'aggregates').includes('hidden');
  const sql = `SELECT id, slug, kind, config${hasHidden ? ', hidden' : ''} FROM aggregates ORDER BY id`;
  return db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row, hidden: Number(row.hidden || 0) }));
}

function readMcpRows(db, table) {
  if (!tableExists(db, table)) return [];
  return db.prepare(`SELECT id, slug FROM ${table} ORDER BY id`).all();
}

function readMcpMembers(db) {
  if (!tableExists(db, 'mcp_aggregation_servers')) return [];
  return db
    .prepare(
      'SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY aggregation_id, id',
    )
    .all();
}

function readFamily(db) {
  if (!tableExists(db, 'settings')) return { present: false, oldSlug: '', enabled: false };
  const rows = db
    .prepare(
      `SELECT key, value FROM settings
       WHERE key IN ('family_status_page_slug', 'family_status_page_enabled')`,
    )
    .all();
  const settings = new Map(rows.map((row) => [row.key, String(row.value ?? '')]));
  if (!settings.has('family_status_page_slug')) {
    return {
      present: false,
      oldSlug: '',
      enabled: settings.get('family_status_page_enabled') === '1',
    };
  }
  return {
    present: true,
    oldSlug: settings.get('family_status_page_slug'),
    enabled: settings.get('family_status_page_enabled') === '1',
  };
}

export function readRerandomSource(db) {
  return {
    resources: readResources(db),
    aggregates: readAggregates(db),
    mcpServers: readMcpRows(db, 'mcp_servers'),
    mcpAggregations: readMcpRows(db, 'mcp_aggregations'),
    mcpMembers: readMcpMembers(db),
    family: readFamily(db),
  };
}

function slugSet(values) {
  return new Set(values.filter((value) => typeof value === 'string' && value !== ''));
}

function allocateFor({ prefix, oldSet, usedSet, randomSuffix }) {
  return allocateSlug({
    prefix,
    exists: (candidate) => usedSet.has(candidate) || oldSet.has(candidate),
    randomSuffix,
  });
}

function groupByAggregation(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = Number(row.aggregation_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

function entry({ namespace, table, row, kind, ruleType = '', aggregationId, hidden, key }) {
  return {
    namespace,
    table,
    ...(table === 'settings' ? { key } : {}),
    id: row.id,
    kind,
    rule_type: ruleType,
    ...(aggregationId ? { aggregation_id: aggregationId } : {}),
    ...(table === 'aggregates' ? { hidden: Boolean(hidden) } : {}),
    old_slug: row.slug,
    new_slug: row.newSlug,
    action: 'update',
    reason: 'rerandom',
  };
}

function planSharedNamespace(source, entries, namespaces, randomSuffix) {
  const oldSet = slugSet([
    ...source.resources.map((row) => row.slug),
    ...source.aggregates.map((row) => row.slug),
  ]);
  const usedSet = new Set();
  namespaces.resource_aggregate = { old: oldSet, new: usedSet };
  for (const row of source.resources) {
    const prefix = resourcePrefix(row);
    const newSlug = allocateFor({ prefix, oldSet, usedSet, randomSuffix });
    usedSet.add(newSlug);
    const kind = effectiveResourceKind(row.kind);
    entries.push(
      entry({
        namespace: 'resource_aggregate',
        table: 'resources',
        row: { ...row, newSlug },
        kind,
        ruleType: row.rule_type || '',
      }),
    );
  }
  for (const row of source.aggregates) {
    const prefix = aggregatePrefix(row);
    const newSlug = allocateFor({ prefix, oldSet, usedSet, randomSuffix });
    usedSet.add(newSlug);
    const kind = effectiveAggregateKind(row.kind);
    entries.push(
      entry({
        namespace: 'resource_aggregate',
        table: 'aggregates',
        row: { ...row, newSlug },
        kind,
        ruleType: kind === 'rules' ? aggregateRuleType(row) : '',
        hidden: row.hidden,
      }),
    );
  }
}

function planMcpNamespace({ rows, prefix, namespace, kind, namespaces, entries, randomSuffix }) {
  const oldSet = slugSet(rows.map((row) => row.slug));
  const usedSet = new Set();
  namespaces[namespace] = { old: oldSet, new: usedSet };
  for (const row of rows) {
    const newSlug = allocateFor({ prefix, oldSet, usedSet, randomSuffix });
    usedSet.add(newSlug);
    entries.push(entry({ namespace, table: namespace, row: { ...row, newSlug }, kind }));
  }
}

function planMcpMembers(source, namespaces, entries, randomSuffix) {
  namespaces.mcp_members = {};
  for (const [aggregationId, rows] of groupByAggregation(source.mcpMembers)) {
    const oldSet = slugSet(rows.map((row) => row.slug));
    const usedSet = new Set();
    namespaces.mcp_members[aggregationId] = { old: oldSet, new: usedSet };
    for (const row of rows) {
      const newSlug = allocateFor({ prefix: 'mcp', oldSet, usedSet, randomSuffix });
      usedSet.add(newSlug);
      entries.push(
        entry({
          namespace: 'mcp_members',
          table: 'mcp_aggregation_servers',
          row: { ...row, newSlug },
          kind: 'mcp_member',
          aggregationId,
        }),
      );
    }
  }
}

export const FAMILY_SETTING_KEY = 'family_status_page_slug';

/**
 * 家庭状态页三种状态：
 * - 行存在且非空：更新；
 * - 行存在但为空且已启用：更新为空行补值；
 * - 行缺失且已启用：插入 settings 行（insert=true）；
 * - 行缺失/为空且未启用：不生成条目。
 */
function planFamily(family, namespaces, randomSuffix) {
  const oldSlug = String(family.oldSlug || '');
  const needsSlug = family.enabled || oldSlug !== '';
  namespaces.family = { old: slugSet([oldSlug]), new: new Set() };
  if (!needsSlug) return null;
  const oldSet = slugSet([oldSlug]);
  const usedSet = new Set();
  const newSlug = allocateFor({ prefix: 'status', oldSet, usedSet, randomSuffix });
  usedSet.add(newSlug);
  namespaces.family = { old: oldSet, new: usedSet };
  return {
    namespace: 'family',
    table: 'settings',
    key: FAMILY_SETTING_KEY,
    id: null,
    kind: 'family',
    rule_type: '',
    old_slug: oldSlug,
    new_slug: newSlug,
    action: 'update',
    reason: family.present ? 'rerandom' : 'insert-missing-slug',
    ...(family.present ? {} : { insert: true }),
  };
}

/** 生成完整重随机计划；资源/聚合共享命名空间，MCP 与家庭状态页各自独立。 */
export function planRerandomFromSource(source, { randomSuffix } = {}) {
  const entries = [];
  const namespaces = {};
  planSharedNamespace(source, entries, namespaces, randomSuffix);
  planMcpNamespace({
    rows: source.mcpServers,
    prefix: 'mcp',
    namespace: 'mcp_servers',
    kind: 'mcp_server',
    namespaces,
    entries,
    randomSuffix,
  });
  planMcpNamespace({
    rows: source.mcpAggregations,
    prefix: 'mcp-agg',
    namespace: 'mcp_aggregations',
    kind: 'mcp_aggregation',
    namespaces,
    entries,
    randomSuffix,
  });
  planMcpMembers(source, namespaces, entries, randomSuffix);
  const family = planFamily(source.family, namespaces, randomSuffix);
  if (family) entries.push(family);
  return { entries, namespaces };
}

export function summarizeRerandom(entries) {
  const count = (predicate) => entries.filter(predicate).length;
  return {
    objects: entries.length,
    update: entries.length,
    keep: 0,
    resources: count((item) => item.table === 'resources'),
    aggregates: count((item) => item.table === 'aggregates'),
    hidden_aggregates: count((item) => item.table === 'aggregates' && item.hidden),
    mcp_servers: count((item) => item.table === 'mcp_servers'),
    mcp_aggregations: count((item) => item.table === 'mcp_aggregations'),
    mcp_members: count((item) => item.table === 'mcp_aggregation_servers'),
    family: count((item) => item.table === 'settings'),
    warnings: 0,
  };
}

export function emptyRerandomSummary() {
  return summarizeRerandom([]);
}
