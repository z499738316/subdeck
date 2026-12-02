import type { IconPodKind } from './icon-pod';

/** 类型识别色（02-ui §2.5）：只用于图标座/小徽标，必须配文字，不单独承载语义。 */
export const ICON_POD_TONE: Record<IconPodKind, string> = {
  rules: 'var(--color-info)',
  tvbox: 'var(--color-warn)',
  'book-source': 'var(--color-success)',
  file: 'var(--color-chart-5)',
  generic: 'var(--color-dim)',
  ai: 'var(--color-accent)',
  mcp: 'var(--color-chart-4)',
  profile: 'var(--color-chart-8)',
  substore: 'var(--color-chart-7)',
};

/** 由资源/聚合类型码映射图标座色调（未知类型用中性色）。 */
export function iconPodKindFor(code: string | null | undefined): IconPodKind {
  if (!code) return 'generic';
  if (code === 'rules') return 'rules';
  if (code.startsWith('tvbox')) return 'tvbox';
  if (code === 'legado_book_source' || code === 'book_source') return 'book-source';
  if (code === 'opml' || code === 'raw' || code === 'file') return 'file';
  if (code === 'ai' || code === 'ai_model' || code === 'ai_aggregate') return 'ai';
  if (code === 'mcp' || code === 'mcp_aggregation') return 'mcp';
  if (code === 'profile') return 'profile';
  if (code === 'substore') return 'substore';
  return 'generic';
}
