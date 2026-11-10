import { cn } from '@/lib/utils';

export const RESOURCE_KIND_LABELS: Record<string, string> = {
  rules: '规则',
  tvbox_json: 'TVBox',
  legado_book_source: '书源',
  opml: '订阅清单',
  raw: '通用',
  ai_model: 'AI 模型',
};

export const RULE_TYPE_LABELS: Record<string, string> = {
  proxy: '代理规则',
  replace: '书源净化',
  toc: '书源目录',
};

export const AGGREGATE_KIND_LABELS: Record<string, string> = {
  substore: '代理订阅',
  rules: '规则',
  tvbox: 'TVBox',
  ai: 'AI 网关',
  book_source: '书源',
  profile: '整包配置',
};

export function TypeBadge({
  code,
  label,
  mono = true,
  className,
}: {
  code?: string;
  label?: string;
  mono?: boolean;
  className?: string;
}) {
  const text =
    label || (code ? RESOURCE_KIND_LABELS[code] || AGGREGATE_KIND_LABELS[code] || code : '—');
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-xs border border-border-strong bg-surface-sunken px-1.5 py-0.5 text-meta text-text-soft',
        mono && 'font-mono uppercase tracking-label',
        className,
      )}
      title={code}
    >
      {text}
    </span>
  );
}
