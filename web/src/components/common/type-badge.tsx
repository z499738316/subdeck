import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const RESOURCE_KIND_LABELS: Record<string, string> = {
  rules: '规则',
  tvbox_json: 'TVBox',
  legado_book_source: '书源',
  opml: 'OPML',
  raw: '通用',
  ai_model: 'AI 模型',
};

const AGGREGATE_KIND_LABELS: Record<string, string> = {
  substore: '代理订阅',
  rules: '规则',
  tvbox: 'TVBox',
  ai: 'AI 聚合',
  book_source: '书源',
  file: '文件',
  profile: '整包配置',
};

/** 纯查找函数：类型代码 → 中文类型名；未知代码显示原值，空值显示「—」。 */
export function typeLabelOf(code?: string): string {
  if (!code) return '—';
  if (Object.hasOwn(RESOURCE_KIND_LABELS, code)) return RESOURCE_KIND_LABELS[code] as string;
  if (Object.hasOwn(AGGREGATE_KIND_LABELS, code)) return AGGREGATE_KIND_LABELS[code] as string;
  return code;
}

export function TypeBadge({
  code,
  label,
  mono,
  className,
  icon: Icon,
  iconLabel,
}: {
  code?: string;
  label?: string;
  /** 兼容保留：2.6.0 类型徽标统一中文，不再用大写 mono 代码。 */
  mono?: boolean;
  className?: string;
  /** 可选 12px 图标（如到期卡上的钥匙），默认不渲染。 */
  icon?: LucideIcon;
  /** 图标含义：读屏文本 + 徽标 title 后缀（`代理订阅 · 受保护`）。 */
  iconLabel?: string;
}) {
  const text = label || typeLabelOf(code);
  const title = iconLabel ? `${text} · ${iconLabel}` : code;
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center rounded-xs border border-border-strong bg-surface-sunken px-2 text-hint text-text-soft',
        Icon && 'gap-1',
        mono && 'font-mono',
        className,
      )}
      title={title}
    >
      {Icon ? <Icon aria-hidden className="size-3" /> : null}
      {text}
      {iconLabel ? <span className="sr-only">{iconLabel}</span> : null}
    </span>
  );
}
