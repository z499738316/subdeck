import { RESERVED_SLUGS } from '../../src/shared/slug.js';
import { enrichEntries } from './slug-report.js';
import { summarizeRerandom } from './rerandom-plan.js';

/*
 * P8-R3 报告（schema subdeck.slug-rerandom v1）。
 *
 * 真实 slug/链接只允许写入 0600 报告；stdout 只输出计数/哈希/路径。
 * 报告不包含对象名称、Token/密钥/哈希、资源内容或配置原文。
 */

export function summarizeReport({ plan, toolScope, cache, warnings }) {
  const summary = summarizeRerandom(plan.entries);
  summary.warnings = warnings.length;
  summary.tool_scope_tokens = toolScope?.tokens || 0;
  summary.tool_scope_rewritten = toolScope?.rewritten || 0;
  summary.tool_scope_unmatched = toolScope?.unmatched || 0;
  summary.cache_rows = cache?.cache_rows || 0;
  summary.cached_aggregates = cache?.cached_aggregates || 0;
  return summary;
}

function prefixChanges(enriched) {
  return enriched
    .filter((entry) => entry.table === 'mcp_aggregation_servers' && entry.action === 'update')
    .map((entry) => ({
      aggregation_id: entry.aggregation_id,
      member_id: entry.id,
      old_prefix: `${entry.old_slug}__`,
      new_prefix: `${entry.new_slug}__`,
    }));
}

export function buildRerandomReport({
  mode,
  database,
  plan,
  toolScope,
  cache,
  warnings,
  gitHead,
  generatedAt,
  markerBefore,
  markerWritten,
  planInfo,
}) {
  const enriched = enrichEntries(plan.entries);
  const summary = summarizeReport({ plan, toolScope, cache, warnings });
  return {
    schema: 'subdeck.slug-rerandom',
    version: 1,
    generated_at: generatedAt,
    mode,
    base_commit: gitHead,
    database,
    marker: {
      present_before: Boolean(markerBefore?.present),
      valid_before: Boolean(markerBefore?.valid),
      written: Boolean(markerWritten),
      forced: markerWritten?.forced ?? false,
      run_id: markerWritten?.run_id || '',
      applied_at: markerWritten?.applied_at || '',
      report_file: markerWritten?.report_file || '',
      objects: markerWritten?.summary?.objects ?? 0,
    },
    rules: {
      charset: 'a-z0-9-',
      pattern: '<prefix>-<8 位小写 base36>',
      random_source: 'node:crypto randomInt',
      attempts: 8,
      reserved: RESERVED_SLUGS,
    },
    plan: {
      source: planInfo?.source || 'runtime_random',
      reviewed: Boolean(planInfo?.reviewed),
      note: planInfo?.note || '',
    },
    summary,
    entries: enriched,
    mcp_tool_prefix_changes: prefixChanges(enriched),
    mcp_tool_scope_rewrites: toolScope?.entries || [],
    cache_invalidations: {
      aggregate_tvbox_cache_rows: cache?.cache_rows || 0,
      aggregates_cached_content_rows: cache?.cached_aggregates || 0,
    },
    warnings,
    noop: false,
  };
}

function cell(value) {
  if (value === null || value === undefined || value === '') return '-';
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>');
}

function typeOf(entry) {
  if (entry.table === 'settings') return 'family_status_page';
  const suffix = entry.hidden ? '（hidden）' : '';
  return `${entry.table}/${entry.kind}${suffix}`;
}

function renderEntryRows(lines, entries) {
  lines.push(
    '| 对象类型 | id | 旧 slug | 新 slug | 旧链接 | 新链接 | 客户端改动 |',
    '|---|---:|---|---|---|---|---|',
  );
  for (const entry of entries) {
    lines.push(
      `| ${cell(typeOf(entry))} | ${cell(entry.id)} | ${cell(entry.old_slug)} | ${cell(entry.new_slug)} | ${cell(entry.old_path)} | ${cell(entry.new_path)} | ${cell(entry.client_action)} |`,
    );
  }
}

function renderPrefixRows(lines, changes) {
  if (!changes.length) return;
  lines.push('', '## MCP 工具名前缀变化', '');
  lines.push('| 聚合 id | 成员 id | 旧前缀 | 新前缀 |', '|---:|---:|---|---|');
  for (const change of changes) {
    lines.push(
      `| ${change.aggregation_id} | ${change.member_id} | ${change.old_prefix} | ${change.new_prefix} |`,
    );
  }
}

function renderScopeRows(lines, records) {
  if (!records.length) return;
  lines.push('', '## 聚合 Token tool_scope 前缀重写（非轮换）', '');
  lines.push(
    '| token id | 聚合 id | 旧前缀 | 新前缀 | 重写数 | 未匹配数 |',
    '|---:|---:|---|---|---:|---:|',
  );
  for (const record of records) {
    lines.push(
      `| ${record.token_id} | ${record.aggregation_id} | ${cell(record.old_prefix)} | ${cell(record.new_prefix)} | ${record.rewritten} | ${record.unmatched} |`,
    );
  }
}

function renderWarnings(lines, warnings) {
  if (!warnings.length) return;
  lines.push('', '## 警告', '');
  for (const warning of warnings) {
    const message = warning.message ? `：${cell(warning.message)}` : '';
    lines.push(`- ${cell(warning.code)}：${cell(warning.table)} id=${cell(warning.id)}${message}`);
  }
}

export function renderRerandomMarkdown(report) {
  const lines = [
    '# Sub-Deck 既有 slug 全量重随机报告',
    '',
    `- 生成时间：${report.generated_at}`,
    `- 模式：${report.mode}`,
    `- 基线：${report.base_commit || '-'}`,
    `- 数据库：kind=${report.database.kind} sha256_before=${report.database.sha256_before} sha256_after=${cell(report.database.sha256_after)}`,
    `- integrity=${report.database.integrity} foreign_keys=${report.database.foreign_keys} journal=${report.database.journal_mode}`,
    `- marker：present_before=${report.marker.present_before} written=${report.marker.written} run_id=${cell(report.marker.run_id)} forced=${report.marker.forced}`,
    `- 计划来源：${cell(report.plan.source)}（reviewed=${report.plan.reviewed}）${report.plan.note ? `，${cell(report.plan.note)}` : ''}`,
    `- 对象数：${report.summary.objects}（更新 ${report.summary.update} / 保留 ${report.summary.keep}），隐藏聚合 ${report.summary.hidden_aggregates}`,
    `- 缓存失效：aggregate_tvbox_cache ${report.summary.cache_rows} 行，aggregates ${report.summary.cached_aggregates} 行`,
    `- tool_scope：Token ${report.summary.tool_scope_tokens} 个，重写条目 ${report.summary.tool_scope_rewritten}，未匹配 ${report.summary.tool_scope_unmatched}`,
    '',
  ];
  renderEntryRows(lines, report.entries);
  renderPrefixRows(lines, report.mcp_tool_prefix_changes);
  renderScopeRows(lines, report.mcp_tool_scope_rewrites);
  renderWarnings(lines, report.warnings);
  lines.push('', '> 旧链接不做 301/别名兼容；客户端需按上表逐条替换。', '');
  return lines.join('\n');
}
