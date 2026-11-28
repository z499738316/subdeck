import { cn } from '@/lib/utils';

const RESOURCE_KIND_LABELS: Record<string, string> = {
  rules: '规则',
  tvbox_json: 'TVBox',
  legado_book_source: '书源',
  opml: 'OPML',
  raw: '通用',
  ai_model: 'AI 模型',
};

export const RULE_TYPE_LABELS: Record<string, string> = {
  proxy: '代理规则',
  replace: '书源净化',
  toc: '书源目录',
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

export function TypeBadge({
  code,
  label,
  mono,
  className,
}: {
  code?: string;
  label?: string;
  /** 兼容保留：2.6.0 类型徽标统一中文，不再用大写 mono 代码。 */
  mono?: boolean;
  className?: string;
}) {
  const text =
    label || (code ? RESOURCE_KIND_LABELS[code] || AGGREGATE_KIND_LABELS[code] || code : '—');
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center rounded-xs border border-border-strong bg-surface-sunken px-2 text-hint text-text-soft',
        mono && 'font-mono',
        className,
      )}
      title={code}
    >
      {text}
    </span>
  );
}
