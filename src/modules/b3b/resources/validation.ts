/* B3b 资源校验清单：内容/来源问题聚合与分页（R2）。 */
import { paginationOf, readPagination } from '../service.js';
import { listAllResourceRowsForFilter } from './repository.js';
import type { ResourceRow } from './repository.js';
import type { ResourcesContext } from './service.js';

interface ValidationIssue {
  level: string;
  message: string;
}

export interface ValidationQuery {
  page?: unknown;
  pageSize?: unknown;
  q?: unknown;
  [key: string]: unknown;
}

const CONTENT_MAX_BYTES = 4 * 1024 * 1024;

function issuesOf(row: ResourceRow): ValidationIssue[] {
  const issues = [];
  const content = String(row.content || '');
  if (row.kind !== 'ai_model' && !content.trim())
    issues.push({ level: 'error', message: '内容为空' });
  if (Buffer.byteLength(content, 'utf8') > CONTENT_MAX_BYTES) {
    issues.push({ level: 'error', message: '内容不能超过 4 MB' });
  }
  if (row.source_url) {
    try {
      const url = new URL(row.source_url);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        issues.push({ level: 'error', message: '来源链接不合法' });
      }
    } catch {
      issues.push({ level: 'error', message: '来源链接不是合法的 URL' });
    }
  }
  return issues;
}

function validationItems(rows: ResourceRow[]) {
  const items = [];
  for (const row of rows) {
    const issues = issuesOf(row);
    if (!issues.length) continue;
    const errors = issues.filter((item) => item.level === 'error').length;
    items.push({
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      ruleType: row.kind === 'rules' ? row.rule_type || 'proxy' : '',
      enabled: Boolean(row.enabled),
      errors,
      warnings: issues.length - errors,
      issues,
    });
  }
  return items;
}

export function validation(ctx: ResourcesContext, query: ValidationQuery = {}) {
  const { page, pageSize } = readPagination(query);
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  const rows = listAllResourceRowsForFilter(ctx.db, { q });
  const withIssues = validationItems(rows);
  const summary = {
    resources: rows.length,
    clean: 0,
    withIssues: withIssues.length,
    errors: 0,
    warnings: 0,
  };
  for (const item of withIssues) {
    summary.errors += item.errors;
    summary.warnings += item.warnings;
  }
  summary.clean = summary.resources - summary.withIssues;
  return {
    items: withIssues.slice((page - 1) * pageSize, page * pageSize),
    pagination: paginationOf({ page, pageSize, total: withIssues.length }),
    summary,
  };
}
