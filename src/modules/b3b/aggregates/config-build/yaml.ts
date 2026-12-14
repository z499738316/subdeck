/*
 * 聚合 YAML 生成的基础 helper（S4-10 从 src/aggregates.js 搬移）：策略组常量、
 * 命名清洗、保留名改写、proxy-group 输出与 {{BASE}} 渲染。
 * 常量由 src/aggregates.js 以同名再导出；本目录只允许 src/aggregates.js 引用，
 * 不反向引用门面，也不引用 normalize/ 等其他私有目录。
 */

import { quote, replaceBaseTemplate } from '../../../../shared/string.js';

export { quote };

interface AggregateGroupNames {
  proxy: string;
  auto: string;
  direct: string;
  match: string;
}

export const AGGREGATE_GROUPS: AggregateGroupNames = {
  proxy: '🚀 节点选择',
  auto: '♻️ 自动选择',
  direct: '🎯 全球直连',
  match: '🐟 漏网之鱼',
};

export const AGGREGATE_POLICIES: string[] = [
  AGGREGATE_GROUPS.proxy,
  AGGREGATE_GROUPS.auto,
  AGGREGATE_GROUPS.direct,
  'DIRECT',
  'REJECT',
];

const RESERVED_NODE_NAMES = new Set<string>([
  ...Object.values(AGGREGATE_GROUPS),
  'DIRECT',
  'REJECT',
  'GLOBAL',
  'PASS',
]);

export function comment(value: unknown): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ');
}

export function sanitizeProviderName(value: unknown): string {
  const name = String(value || '')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .replace(/^_+/, '');
  return name || 'rules';
}

export function uniqueNodeName(original: unknown, used: Set<string>): string {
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

export function pushGroup(
  lines: string[],
  name: unknown,
  type: unknown,
  proxies: unknown[],
  extra: string[] = [],
): void {
  lines.push(`  - name: ${quote(name)}`);
  lines.push(`    type: ${type}`);
  for (const line of extra) lines.push(`    ${line}`);
  lines.push('    proxies:');
  for (const proxyName of proxies) lines.push(`      - ${quote(proxyName)}`);
}

export function renderAggregateContent(content: unknown, baseUrl: unknown): string {
  return replaceBaseTemplate(content, baseUrl);
}
