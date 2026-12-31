import * as React from 'react';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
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

function ClearButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="清除搜索"
      onClick={onClick}
      className="absolute right-1 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-xs text-dim hover:bg-surface-hover hover:text-text max-lg:size-10"
    >
      <X aria-hidden className="size-4" />
    </button>
  );
}

function useSearchDraft(
  value: string,
  onChange: (value: string) => void,
  debounceMs: number,
  onClear: (() => void) | undefined,
  inputRef: React.RefObject<HTMLInputElement | null>,
) {
  const [draft, setDraft] = React.useState(value);
  const draftRef = React.useRef(value);
  const lastPushed = React.useRef(value);
  const previousValueRef = React.useRef(value);
  const timerRef = React.useRef<number | null>(null);
  const onChangeRef = React.useRef(onChange);
  const cancelPending = React.useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  // 外部 value 变化（清空/受控更新）：同步 draft 并取消 pending debounce，避免旧输入回写。
  // 外部清空（如空态「清除搜索」）后焦点回到输入框。
  React.useLayoutEffect(() => {
    const previous = previousValueRef.current;
    previousValueRef.current = value;
    if (value === lastPushed.current && value === draftRef.current) return;
    cancelPending();
    draftRef.current = value;
    lastPushed.current = value;
    setDraft(value);
    if (value === '' && previous !== '') inputRef.current?.focus();
  }, [value, cancelPending, inputRef]);
  React.useEffect(() => () => cancelPending(), [cancelPending]);
  const handleChange = (next: string) => {
    setDraft(next);
    draftRef.current = next;
    cancelPending();
    if (next === lastPushed.current) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (draftRef.current === lastPushed.current) return;
      lastPushed.current = draftRef.current;
      onChangeRef.current(draftRef.current);
    }, debounceMs);
  };
  const handleClear = () => {
    cancelPending();
    draftRef.current = '';
    lastPushed.current = '';
    setDraft('');
    onChange('');
    // 清除按钮随后卸载；同步把焦点落回输入框，避免焦点掉到 body。
    inputRef.current?.focus();
    onClear?.();
  };
  return { draft, handleChange, handleClear };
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
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const { draft, handleChange, handleClear } = useSearchDraft(
    value,
    onChange,
    debounceMs,
    onClear,
    inputRef,
  );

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
        ref={inputRef}
        id={id}
        type="search"
        role="searchbox"
        value={draft}
        placeholder={placeholder}
        onChange={(event) => handleChange(event.target.value)}
        className="h-10 pl-10 pr-11 max-lg:h-11"
      />
      {draft ? <ClearButton onClick={handleClear} /> : null}
    </div>
  );
}
