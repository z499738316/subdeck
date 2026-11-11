import {
  BookOpen,
  FileCode2,
  FileText,
  Globe,
  ListTree,
  Sparkles,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import type { ResourceKind } from '@/lib/api-types';
import { RESOURCE_KIND_TILES } from './constants';

const ICONS: Record<string, LucideIcon> = {
  FileCode2,
  Tv,
  BookOpen,
  ListTree,
  Sparkles,
  Globe,
  FileText,
};

export type CreateKind = ResourceKind;

export function NewResourceKindPicker({
  kind,
  onSelect,
  onSubscription,
}: {
  kind: CreateKind;
  onSelect: (kind: CreateKind) => void;
  onSubscription: () => void;
}) {
  return (
    <div data-testid="field-kind">
      <div className="mb-1 text-label font-medium text-text-soft">资源类型</div>
      <div
        role="radiogroup"
        aria-label="资源类型"
        className="grid grid-cols-2 gap-2 sm:grid-cols-3"
      >
        {RESOURCE_KIND_TILES.map((tile) => {
          const Icon = ICONS[tile.icon] || FileText;
          const active = kind === tile.kind;
          return (
            <button
              key={tile.kind}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`field-kind-${tile.kind}`}
              onClick={() =>
                tile.kind === 'subscription' ? onSubscription() : onSelect(tile.kind as CreateKind)
              }
              className={
                active
                  ? 'flex min-h-[64px] flex-col items-start gap-1 rounded-md border border-accent-border bg-accent-soft px-2.5 py-2 text-left'
                  : 'flex min-h-[64px] flex-col items-start gap-1 rounded-md border border-border bg-surface px-2.5 py-2 text-left hover:border-border-control'
              }
            >
              <span className="flex items-center gap-1.5 text-label font-semibold text-text">
                <Icon aria-hidden className="size-3.5 text-accent" />
                {tile.label}
              </span>
              <span className="text-meta text-muted">{tile.description}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function RuleTypePicker({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
}) {
  const options = [
    { key: 'proxy', label: '代理规则', hint: 'mihomo / Clash' },
    { key: 'replace', label: '书源净化', hint: '替换规则 JSON' },
    { key: 'toc', label: '书源目录', hint: '目录规则 JSON' },
  ];
  return (
    <div data-testid="field-ruleType">
      <div className="mb-1 text-label font-medium text-text-soft">规则子类型</div>
      <div role="radiogroup" aria-label="规则子类型" className="grid grid-cols-3 gap-1.5">
        {options.map((item) => (
          <button
            key={item.key}
            type="button"
            role="radio"
            aria-checked={value === item.key}
            data-testid={`field-ruleType-${item.key}`}
            onClick={() => onChange(item.key)}
            className={
              value === item.key
                ? 'flex min-h-10 flex-col items-start rounded-sm border border-accent-border bg-accent-soft px-2 py-1 text-left'
                : 'flex min-h-10 flex-col items-start rounded-sm border border-border bg-surface px-2 py-1 text-left hover:border-border-control'
            }
          >
            <span className="text-label text-text">{item.label}</span>
            <span className="text-meta text-muted">{item.hint}</span>
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
