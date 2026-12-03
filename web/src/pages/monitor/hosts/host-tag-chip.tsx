import { X } from 'lucide-react';

export function HostTagChip({ tag, index }: { tag: string; index: number }) {
  return (
    <span className="host-tag" title={tag} data-testid={`host-tag-${index}`}>
      {tag}
    </span>
  );
}

export function HostFormTagChip({ tag, onRemove }: { tag: string; onRemove: () => void }) {
  return (
    <span className="host-form-tag" data-testid="host-form-tag">
      <span className="min-w-0 truncate" title={tag}>
        {tag}
      </span>
      <button
        type="button"
        aria-label={`移除标签：${tag}`}
        onClick={onRemove}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-xs text-dim hover:bg-surface-hover hover:text-text max-md:size-10"
      >
        <X aria-hidden className="size-4" />
      </button>
    </span>
  );
}
