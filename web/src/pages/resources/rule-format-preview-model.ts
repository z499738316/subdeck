import { extensionForRuleFormat } from './editor/editor-utils';

export type RuleFormatId = 'mihomo-text' | 'mihomo-yaml' | 'sing-box' | 'adguard' | 'quantumultx';

export const RULE_FORMAT_TABS: ReadonlyArray<{ id: RuleFormatId; label: string }> = [
  { id: 'mihomo-text', label: 'mihomo 文本' },
  { id: 'mihomo-yaml', label: 'mihomo YAML' },
  { id: 'sing-box', label: 'sing-box' },
  { id: 'adguard', label: 'AdGuard' },
  { id: 'quantumultx', label: 'Quantumult X' },
];

export const DEFAULT_ADGUARD_STRATEGY = 'REJECT';
export const MAX_ADGUARD_STRATEGY_LENGTH = 80;
export const MAX_SKIPPED_RENDER = 200;

// eslint-disable-next-line no-control-regex -- 有意剥离策略名与文件名中的控制字符
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** 与后端逐行同序：剥离控制字符、trim、截断 80 后再 trim，空白或 merge/dedupe 旧哨兵回落 REJECT。 */
export function normalizeAdguardStrategy(value: unknown): string {
  const raw = String(value ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .trim();
  if (!raw) return DEFAULT_ADGUARD_STRATEGY;
  const clipped = raw.slice(0, MAX_ADGUARD_STRATEGY_LENGTH).trim();
  if (!clipped) return DEFAULT_ADGUARD_STRATEGY;
  const lowered = clipped.toLowerCase();
  if (lowered === 'merge' || lowered === 'dedupe') return DEFAULT_ADGUARD_STRATEGY;
  return clipped;
}

export function ruleFormatExtension(format: string): string {
  return extensionForRuleFormat(format);
}

export function languageForRuleFormat(format: string): 'json' | 'yaml' | 'text' {
  if (format === 'sing-box') return 'json';
  if (format === 'mihomo-yaml') return 'yaml';
  return 'text';
}

/** 下载基名：去掉控制字符、路径分隔符与 `..`，首尾 trim；不读取公开路径或 token。 */
export function safeDownloadBaseName(input: unknown, fallback: string): string {
  const cleaned = String(input ?? '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/\.\.+/g, '')
    .replace(/[\\/]+/g, '')
    .trim();
  return cleaned || fallback;
}

export function ruleFormatBaseName(slug: unknown, name: unknown, fallback: string): string {
  return safeDownloadBaseName(slug, '') || safeDownloadBaseName(name, '') || fallback;
}

export function ruleFormatFilename(format: string, baseInput: unknown, fallback: string): string {
  const base = safeDownloadBaseName(baseInput, fallback);
  return `${base}.${ruleFormatExtension(format)}`;
}

export function emptyRuleFormatDescription(
  format: string,
  scope: 'aggregate' | 'resource',
): string {
  if (format === 'adguard') return '当前策略下没有可输出的规则。';
  return scope === 'aggregate' ? '当前聚合没有可转换的规则行。' : '当前资源没有可转换的规则行。';
}

export function skippedPanelTitle(total: number): string {
  if (total > MAX_SKIPPED_RENDER) {
    return `跳过项（显示前 ${MAX_SKIPPED_RENDER} / 共 ${total} 条）`;
  }
  return `跳过项（${total} 条）`;
}

export interface SkippedEntryLike {
  line?: number;
  reason?: string;
  source?: string;
}

export function formatSkippedEntry(item: SkippedEntryLike): string {
  const hasLine = typeof item.line === 'number' && Number.isFinite(item.line);
  const location = hasLine ? `第 ${item.line} 行` : '行 —';
  const reason = String(item.reason ?? '').trim() || '无法转换';
  const source = String(item.source ?? '').trim();
  return `${location} · ${reason}${source ? ` · 来源：${source}` : ''}`;
}
