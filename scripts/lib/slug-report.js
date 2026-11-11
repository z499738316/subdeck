import { RESERVED_SLUGS } from '../../src/shared/slug.js';

/*
 * 迁移报告构建：把内部计划条目补成 public 链接与客户端动作。
 *
 * 真实 slug/链接只允许写入 0600 报告文件；stdout 只使用 summarize() 的计数。
 * name 永远不进报告，定位只用 table + id。
 */

const RULE_PATHS = {
  proxy: (slug) => `/rules/proxy/${slug}.list`,
  replace: (slug) => `/rules/replacerule/${slug}.json`,
  toc: (slug) => `/rules/tocrule/${slug}.json`,
};

const RESOURCE_PATH_BUILDERS = {
  rules: (entry, slug) => (RULE_PATHS[entry.rule_type] || RULE_PATHS.proxy)(slug),
  tvbox_json: (entry, slug) => `/tvbox/${slug}.json`,
  legado_book_source: (entry, slug) => `/booksource/${slug}.json`,
  opml: (entry, slug) => `/opml/${slug}.xml`,
  raw: (entry, slug) => `/raw/${slug}.txt`,
  ai_model: () => null,
};

const AGGREGATE_PATH_BUILDERS = {
  substore: (entry, slug) => `/sub/${slug}.yaml`,
  rules: (entry, slug) => (RULE_PATHS[entry.rule_type] || RULE_PATHS.proxy)(slug),
  tvbox: (entry, slug) => `/tvbox/${slug}.json`,
  book_source: (entry, slug) => `/booksource/${slug}.json`,
  profile: (entry, slug) => `/profile/${slug}.yaml`,
  ai: (entry, slug) => `/cc/${slug}`,
};

const CLIENT_ACTIONS = {
  rules_proxy: '更新 mihomo/Nikki 规则/订阅地址',
  rules_replace: '更新 Legado 净化规则链接',
  rules_toc: '更新 Legado 目录规则链接',
  tvbox: '更新 TVBox 源地址',
  booksource: '更新 Legado 书源地址',
  opml: '更新订阅清单地址',
  raw: '更新引用地址',
  substore: '更新 mihomo/Nikki 订阅',
  profile: '更新整包订阅',
  cc: '更新 Claude Code/CC Switch 网关地址',
  mcp: '更新 Claude Code/CC Switch MCP 地址并重新拉取工具列表',
  family: '更新浏览器状态页书签',
  none: '无需改动',
};

function pathFor(entry, slug) {
  if (!slug) return null;
  if (entry.table === 'resources') {
    return (RESOURCE_PATH_BUILDERS[entry.kind] || (() => null))(entry, slug);
  }
  if (entry.table === 'aggregates') {
    return (AGGREGATE_PATH_BUILDERS[entry.kind] || (() => null))(entry, slug);
  }
  if (entry.table === 'mcp_servers') return `/mcp/s/${slug}`;
  if (entry.table === 'mcp_aggregations') return `/mcp/g/${slug}`;
  if (entry.table === 'settings') return `/status/${slug}`;
  return null;
}

function actionFor(entry) {
  if (entry.table === 'mcp_aggregation_servers') return CLIENT_ACTIONS.mcp;
  if (entry.table === 'mcp_servers' || entry.table === 'mcp_aggregations')
    return CLIENT_ACTIONS.mcp;
  if (entry.table === 'settings') return CLIENT_ACTIONS.family;
  if (entry.table === 'resources' || entry.table === 'aggregates') {
    if (entry.kind === 'ai_model') return CLIENT_ACTIONS.none;
    if (entry.kind === 'rules') {
      const key =
        entry.rule_type === 'replace' || entry.rule_type === 'toc' ? entry.rule_type : 'proxy';
      return CLIENT_ACTIONS[`rules_${key}`];
    }
    const keys = {
      tvbox_json: 'tvbox',
      legado_book_source: 'booksource',
      opml: 'opml',
      raw: 'raw',
      substore: 'substore',
      tvbox: 'tvbox',
      book_source: 'booksource',
      profile: 'profile',
      ai: 'cc',
    };
    return CLIENT_ACTIONS[keys[entry.kind]] || CLIENT_ACTIONS.none;
  }
  return CLIENT_ACTIONS.none;
}

export function enrichEntries(entries) {
  return entries.map((entry) => ({
    namespace: entry.namespace,
    table: entry.table,
    ...(entry.table === 'settings' ? { key: entry.key } : {}),
    id: entry.id,
    kind: entry.kind,
    ...(entry.rule_type ? { rule_type: entry.rule_type } : {}),
    ...(entry.aggregation_id ? { aggregation_id: entry.aggregation_id } : {}),
    ...(entry.table === 'aggregates' ? { hidden: Boolean(entry.hidden) } : {}),
    old_slug: entry.old_slug,
    new_slug: entry.new_slug,
    action: entry.action,
    reason: entry.reason,
    ...(entry.insert ? { insert: true } : {}),
    old_path: pathFor(entry, entry.old_slug),
    new_path: pathFor(entry, entry.new_slug),
    client_action: entry.action === 'keep' ? CLIENT_ACTIONS.none : actionFor(entry),
  }));
}

export const EMPTY_SUMMARY = {
  objects: 0,
  update: 0,
  keep: 0,
  fallback_prefix_id: 0,
  conflict_suffix: 0,
  resources: 0,
  aggregates: 0,
  mcp_servers: 0,
  mcp_aggregations: 0,
  mcp_members: 0,
  family: 0,
  token_created: 0,
  token_skipped: 0,
  warnings: 0,
};

export function summarize(entries, tokenPlan, warnings) {
  const count = (predicate) => entries.filter(predicate).length;
  return {
    objects: entries.length,
    keep: count((entry) => entry.action === 'keep'),
    update: count((entry) => entry.action === 'update'),
    fallback_prefix_id: count((entry) => entry.reason === 'fallback'),
    conflict_suffix: count((entry) => entry.reason === 'conflict'),
    resources: count((entry) => entry.table === 'resources'),
    aggregates: count((entry) => entry.table === 'aggregates'),
    mcp_servers: count((entry) => entry.table === 'mcp_servers'),
    mcp_aggregations: count((entry) => entry.table === 'mcp_aggregations'),
    mcp_members: count((entry) => entry.table === 'mcp_aggregation_servers'),
    family: count((entry) => entry.table === 'settings'),
    token_created: tokenPlan.created,
    token_skipped: tokenPlan.skipped,
    warnings: warnings.length,
  };
}

export function buildReport({
  mode,
  database,
  entries,
  tokenPlan,
  warnings,
  gitHead,
  generatedAt,
}) {
  const enriched = enrichEntries(entries);
  return {
    schema: 'subdeck.slug-migration',
    version: 1,
    generated_at: generatedAt,
    mode,
    base_commit: gitHead,
    database,
    rules: {
      charset: 'a-z0-9-',
      base_max: 48,
      final_max: 56,
      conflict: '-2..-999',
      reserved: RESERVED_SLUGS,
    },
    summary: summarize(enriched, tokenPlan, warnings),
    namespaces: {
      resource_aggregate: { reserved: RESERVED_SLUGS },
      mcp_servers: {},
      mcp_aggregations: {},
      mcp_members: {},
      family: {},
    },
    entries: enriched,
    mcp_tool_prefix_changes: enriched
      .filter((entry) => entry.table === 'mcp_aggregation_servers' && entry.action === 'update')
      .map((entry) => ({
        aggregation_id: entry.aggregation_id,
        member_id: entry.id,
        old_prefix: `${entry.old_slug}__`,
        new_prefix: `${entry.new_slug}__`,
      })),
    warnings,
    noop: false,
  };
}

function cell(value) {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}

export function renderMarkdown(report) {
  const lines = [
    '# Sub-Deck slug 迁移清单',
    '',
    `- 生成时间：${report.generated_at}`,
    `- 模式：${report.mode}`,
    `- 基线：${report.base_commit || '-'}`,
    `- 对象数：${report.summary.objects}（更新 ${report.summary.update} / 保留 ${report.summary.keep}）`,
    '',
    '| 对象类型 | id | 旧 slug | 新 slug | 旧链接 | 新链接 | 客户端改动 |',
    '|---|---:|---|---|---|---|---|',
  ];
  for (const entry of report.entries) {
    const type = entry.table === 'settings' ? 'family_status_page' : `${entry.table}/${entry.kind}`;
    lines.push(
      `| ${cell(type)} | ${cell(entry.id)} | ${cell(entry.old_slug)} | ${cell(entry.new_slug)} | ${cell(entry.old_path)} | ${cell(entry.new_path)} | ${cell(entry.client_action)} |`,
    );
  }
  if (report.mcp_tool_prefix_changes.length) {
    lines.push('', '## MCP 工具名前缀变化', '');
    lines.push('| 聚合 id | 成员 id | 旧前缀 | 新前缀 |', '|---:|---:|---|---|');
    for (const change of report.mcp_tool_prefix_changes) {
      lines.push(
        `| ${change.aggregation_id} | ${change.member_id} | ${change.old_prefix} | ${change.new_prefix} |`,
      );
    }
  }
  if (report.warnings.length) {
    lines.push('', '## 只读警告', '');
    for (const warning of report.warnings) {
      lines.push(`- ${warning.code}：${warning.table} id=${warning.id}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
