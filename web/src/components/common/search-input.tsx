import * as React from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useDebouncedValue } from '@/hooks/use-ui';
import { cn } from '@/lib/utils';

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  debounceMs?: number;
  onClear?: () => void;
  label?: string;
  className?: string;
  id?: string;
}

function renderClearButton({
  setDraft,
  lastPushed,
  onChange,
  onClear,
}: {
  setDraft: (value: string) => void;
  lastPushed: { current: string };
  onChange: (value: string) => void;
  onClear?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="清除搜索"
      onClick={() => {
        setDraft('');
        lastPushed.current = '';
        onChange('');
        onClear?.();
      }}
      className="absolute right-1 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-xs text-dim hover:bg-surface-hover hover:text-text max-lg:size-10"
    >
      <X aria-hidden className="size-4" />
    </button>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = '搜索',
  debounceMs = 250,
  onClear,
  label,
  className,
  id,
}: SearchInputProps) {
  const [draft, setDraft] = React.useState(value);
  const debounced = useDebouncedValue(draft, debounceMs);
  const lastPushed = React.useRef(value);

  React.useEffect(() => {
    if (value !== lastPushed.current) {
      setDraft(value);
      lastPushed.current = value;
    }
  }, [value]);

  React.useEffect(() => {
    if (debounced !== lastPushed.current) {
      lastPushed.current = debounced;
      onChange(debounced);
    }
  }, [debounced, onChange]);

  return (
    <div className={cn('relative min-w-[180px] flex-1', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 size-[18px] -translate-y-1/2 text-dim"
      />
      <label htmlFor={id} className="sr-only">
        {label || placeholder}
      </label>
      <Input
        id={id}
        type="search"
        role="searchbox"
        value={draft}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        className="h-10 pl-10 pr-11 max-lg:h-11"
      />
      {draft ? renderClearButton({ setDraft, lastPushed, onChange, onClear }) : null}
    </div>
  );
}
