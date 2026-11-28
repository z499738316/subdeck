import type { CSSProperties } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 类型识别色（02-ui §2.5）：只用于图标座/小徽标，必须配文字，不单独承载语义。 */
export type IconPodKind =
  'rules' | 'tvbox' | 'book-source' | 'file' | 'generic' | 'ai' | 'mcp' | 'profile' | 'substore';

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

export type IconPodSize = 28 | 32 | 40 | 48 | 56;

const POD_SIZE: Record<IconPodSize, string> = {
  28: 'size-7',
  32: 'size-8',
  40: 'size-10',
  48: 'size-12',
  56: 'size-14',
};

const POD_ICON: Record<IconPodSize, string> = {
  28: 'size-4',
  32: 'size-4',
  40: 'size-5',
  48: 'size-6',
  56: 'size-7',
};

/** 彩色图标座：装饰性，名称由相邻标题承担（aria-hidden）。 */
export function IconPod({
  kind = 'generic',
  size = 40,
  icon: Icon,
  className,
  testId,
  tone,
}: {
  kind?: IconPodKind;
  size?: IconPodSize;
  icon: LucideIcon;
  className?: string;
  testId?: string;
  /** 覆盖类型色（如健康态/自定义语义）。 */
  tone?: string;
}) {
  return (
    <span
      aria-hidden
      data-testid={testId ?? `icon-pod-${kind}`}
      className={cn('sd-icon-pod', POD_SIZE[size], className)}
      style={{ '--pod-tone': tone ?? ICON_POD_TONE[kind] } as CSSProperties}
    >
      <Icon className={POD_ICON[size]} />
    </span>
  );
}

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
