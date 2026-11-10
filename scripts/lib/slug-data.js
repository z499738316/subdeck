import {
  RESERVED_SLUGS,
  aggregateSlugPrefix,
  isReservedSlug,
  isValidSlug,
  planSlugAssignments,
  resourceSlugPrefix,
  slugifyName,
} from '../../src/shared/slug.js';

/*
 * slug 迁移的纯数据层：从 SQLite 读取现有行、按命名空间生成目标 slug、
 * 事务内更新与校验。这里不打印任何真实 slug/name；错误只带表名与 id。
 */

const STATUS_PAGE_DEFAULT_SLUG = 'status';
const RESOURCE_KINDS = new Set([
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
]);
const AGGREGATE_KINDS = new Set(['substore', 'rules', 'tvbox', 'ai', 'book_source', 'profile']);

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value || '');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function effectiveResourceKind(kind) {
  // 旧库可能仍是 mihomo_rules；运行时读取时同样归一为 rules。
  return kind === 'mihomo_rules' ? 'rules' : kind;
}

function effectiveAggregateKind(kind) {
  return AGGREGATE_KINDS.has(kind) ? kind : 'substore';
}

function aggregateRuleType(row) {
  const config = parseJson(row.config, {});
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

function readResources(db) {
  return db.prepare('SELECT id, slug, name, kind, rule_type FROM resources ORDER BY id').all();
}

function readAggregates(db) {
  return db.prepare('SELECT id, slug, name, kind, config FROM aggregates ORDER BY id').all();
}

function readMcpServers(db) {
  return db.prepare('SELECT id, slug, name FROM mcp_servers ORDER BY id').all();
}

function readMcpAggregations(db) {
  return db.prepare('SELECT id, slug, name FROM mcp_aggregations ORDER BY id').all();
}

function readMcpMembers(db) {
  return db
    .prepare(
      'SELECT id, aggregation_id, slug, name FROM mcp_aggregation_servers ORDER BY aggregation_id, id',
    )
    .all();
}

function readSettings(db) {
  if (!tableExists(db, 'settings')) return new Map();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return new Map(rows.map((row) => [row.key, row.value]));
}

function tableExists(db, table) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

function withMeta(entries, meta) {
  return entries.map((entry) => ({
    ...meta,
    id: entry.id,
    old_slug: entry.oldSlug,
    new_slug: entry.newSlug,
    action: entry.action,
    reason: entry.reason,
  }));
}

function planFamily(settings) {
  if (!settings.has('family_status_page_slug')) return null;
  const oldSlug = String(settings.get('family_status_page_slug') || '');
  const enabled = String(settings.get('family_status_page_enabled') || '0') === '1';
  const normalized = slugifyName(oldSlug, 56);
  const newSlug =
    normalized && !isReservedSlug(normalized)
      ? normalized
      : enabled
        ? STATUS_PAGE_DEFAULT_SLUG
        : '';
  return {
    namespace: 'family',
    table: 'settings',
    key: 'family_status_page_slug',
    id: null,
    kind: 'family',
    rule_type: '',
    old_slug: oldSlug,
    new_slug: newSlug,
    action: oldSlug === newSlug ? 'keep' : 'update',
    reason: oldSlug === newSlug ? 'keep' : normalized ? 'normalized' : 'fallback',
  };
}

function planMcpMembers(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = Number(row.aggregation_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const entries = [];
  for (const [aggregationId, group] of groups) {
    const planned = planSlugAssignments({
      rows: group.map((row) => ({ ...row, oldSlug: row.slug })),
      prefix: 'mcp',
      used: new Set(),
    });
    entries.push(
      ...withMeta(planned.entries, {
        namespace: 'mcp_members',
        table: 'mcp_aggregation_servers',
        kind: 'mcp_member',
        rule_type: '',
        aggregation_id: aggregationId,
      }),
    );
  }
  return entries;
}

function resourceEntries(rows, planned) {
  return withMeta(planned.entries, {
    namespace: 'resource_aggregate',
    table: 'resources',
    kind: 'resource',
    rule_type: 'resource',
  }).map((entry, index) => ({
    ...entry,
    kind: effectiveResourceKind(rows[index].kind),
    rule_type: rows[index].rule_type || '',
  }));
}

function aggregateEntries(rows, planned) {
  return withMeta(planned.entries, {
    namespace: 'resource_aggregate',
    table: 'aggregates',
    kind: 'aggregate',
    rule_type: '',
  }).map((entry, index) => {
    const kind = effectiveAggregateKind(rows[index].kind);
    return {
      ...entry,
      kind,
      rule_type: kind === 'rules' ? aggregateRuleType(rows[index]) : '',
    };
  });
}

// 资源与聚合共用一个 used 集合，先 resources 再 aggregates。
function planSharedNamespace(db) {
  const resourceRows = readResources(db);
  const aggregateRows = readAggregates(db);
  const used = new Set();
  const resourcePlanned = planSlugAssignments({
    rows: resourceRows.map((row) => ({ ...row, oldSlug: row.slug })),
    prefix: resourcePrefix,
    used,
  });
  const aggregatePlanned = planSlugAssignments({
    rows: aggregateRows.map((row) => ({
      ...row,
      oldSlug: row.slug,
      ruleType: effectiveAggregateKind(row.kind) === 'rules' ? aggregateRuleType(row) : '',
    })),
    prefix: aggregatePrefix,
    used,
  });
  return [
    ...resourceEntries(resourceRows, resourcePlanned),
    ...aggregateEntries(aggregateRows, aggregatePlanned),
  ];
}

// MCP 三个命名空间互相独立，成员按聚合分组独立。
function planMcpEntries(db) {
  const servers = planSlugAssignments({
    rows: readMcpServers(db).map((row) => ({ ...row, oldSlug: row.slug })),
    prefix: 'mcp',
    used: new Set(),
  });
  const aggregations = planSlugAssignments({
    rows: readMcpAggregations(db).map((row) => ({ ...row, oldSlug: row.slug })),
    prefix: 'mcp-agg',
    used: new Set(),
  });
  return [
    ...withMeta(servers.entries, {
      namespace: 'mcp_servers',
      table: 'mcp_servers',
      kind: 'mcp_server',
      rule_type: '',
    }),
    ...withMeta(aggregations.entries, {
      namespace: 'mcp_aggregations',
      table: 'mcp_aggregations',
      kind: 'mcp_aggregation',
      rule_type: '',
    }),
    ...planMcpMembers(readMcpMembers(db)),
  ];
}

/** 生成完整迁移计划；资源/聚合共享命名空间，MCP 与家庭状态页各自独立。 */
export function planSlugMigration(db) {
  const family = planFamily(readSettings(db));
  return {
    entries: [...planSharedNamespace(db), ...planMcpEntries(db), ...(family ? [family] : [])],
    family,
    reserved: RESERVED_SLUGS,
  };
}

const UPDATE_SQL = {
  resources: 'UPDATE resources SET slug = ? WHERE id = ?',
  aggregates: 'UPDATE aggregates SET slug = ? WHERE id = ?',
  mcp_servers: 'UPDATE mcp_servers SET slug = ? WHERE id = ?',
  mcp_aggregations: 'UPDATE mcp_aggregations SET slug = ? WHERE id = ?',
  mcp_aggregation_servers: 'UPDATE mcp_aggregation_servers SET slug = ? WHERE id = ?',
};

/** 按计划顺序更新；onAfterFirstUpdate 供失败注入测试在首条 UPDATE 后抛错。 */
export function applySlugUpdates(db, entries, onAfterFirstUpdate) {
  let updated = 0;
  for (const entry of entries) {
    if (entry.action !== 'update') continue;
    if (entry.table === 'settings') {
      const result = db
        .prepare('UPDATE settings SET value = ? WHERE key = ?')
        .run(entry.new_slug, entry.key);
      // 家庭状态页行在执行窗口内被删除时必须中止，不能把 0 行命中计入 updated。
      if (Number(result.changes) !== 1) {
        throw new Error(`迁移更新未命中：settings key=${entry.key}`);
      }
    } else {
      const sql = UPDATE_SQL[entry.table];
      if (!sql) throw new Error(`未知的迁移表：${entry.table}`);
      const result = db.prepare(sql).run(entry.new_slug, entry.id);
      if (Number(result.changes) !== 1) {
        throw new Error(`迁移更新未命中：${entry.table} id=${entry.id}`);
      }
    }
    updated += 1;
    if (updated === 1 && typeof onAfterFirstUpdate === 'function') onAfterFirstUpdate();
  }
  return updated;
}

function assertSlugRows(rows, label) {
  const seen = new Set();
  for (const row of rows) {
    const slug = String(row.slug || '');
    if (!isValidSlug(slug, 56) || isReservedSlug(slug) || seen.has(slug)) {
      throw new Error(`迁移后 ${label} 存在空值/非法/保留字/重复 slug（id=${row.id}）`);
    }
    seen.add(slug);
  }
}

/** 提交前的事务内校验：每个命名空间独立、资源/聚合跨表共享。 */
export function validateSlugState(db) {
  assertSlugRows(db.prepare('SELECT id, slug FROM resources ORDER BY id').all(), 'resources');
  assertSlugRows(db.prepare('SELECT id, slug FROM aggregates ORDER BY id').all(), 'aggregates');
  const combined = db
    .prepare('SELECT slug FROM resources UNION ALL SELECT slug FROM aggregates ORDER BY slug')
    .all();
  if (combined.length !== new Set(combined.map((row) => row.slug)).size) {
    throw new Error('迁移后资源与聚合存在跨表重复 slug');
  }

  assertSlugRows(db.prepare('SELECT id, slug FROM mcp_servers ORDER BY id').all(), 'mcp_servers');
  assertSlugRows(
    db.prepare('SELECT id, slug FROM mcp_aggregations ORDER BY id').all(),
    'mcp_aggregations',
  );
  const members = db
    .prepare(
      'SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY aggregation_id, id',
    )
    .all();
  const groups = new Map();
  for (const member of members) {
    const key = Number(member.aggregation_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(member);
  }
  for (const group of groups.values()) assertSlugRows(group, 'mcp_aggregation_servers');

  if (tableExists(db, 'settings')) {
    const settings = readSettings(db);
    const familySlug = String(settings.get('family_status_page_slug') || '');
    const enabled = String(settings.get('family_status_page_enabled') || '0') === '1';
    if (familySlug) {
      if (!isValidSlug(familySlug, 56) || isReservedSlug(familySlug)) {
        throw new Error('迁移后家庭状态页 slug 非法或为保留字');
      }
    } else if (enabled) {
      throw new Error('迁移后家庭状态页启用但缺少 slug');
    }
  }
}

/**
 * G05 只读检测：隐藏订阅聚合的镜像 Token 为空、但订阅密钥表存在
 * 对应记录时给出 warning，不修复、不输出密钥或订阅名。
 */
export function detectHiddenMirrorWarnings(db) {
  if (!tableExists(db, 'aggregates') || !tableExists(db, 'subscription_access_tokens')) return [];
  const columns = db.prepare('PRAGMA table_info(aggregates)').all();
  if (!columns.some((column) => column.name === 'hidden')) return [];
  const rows = db
    .prepare(
      'SELECT id, access_token, config, collection FROM aggregates WHERE hidden = 1 ORDER BY id',
    )
    .all();
  const warnings = [];
  for (const row of rows) {
    if (String(row.access_token || '').trim()) continue;
    const names = mirrorNames(row);
    if (!names.length) continue;
    const found = names.some((name) =>
      db.prepare('SELECT 1 AS found FROM subscription_access_tokens WHERE name = ?').get(name),
    );
    if (found) {
      warnings.push({ code: 'HIDDEN_MIRROR_MISSING', table: 'aggregates', id: Number(row.id) });
    }
  }
  return warnings;
}

function mirrorNames(row) {
  const config = parseJson(row.config, {});
  const names = [];
  if (Array.isArray(config.subscriptions)) {
    for (const item of config.subscriptions) {
      const name = String(item && typeof item === 'object' ? item.name : item).trim();
      if (name) names.push(name);
    }
  }
  const collection = String(row.collection || '').trim();
  if (collection) names.push(collection);
  return [...new Set(names)];
}
