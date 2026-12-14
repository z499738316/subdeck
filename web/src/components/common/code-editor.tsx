import { useCodeEditorView } from '@/hooks/use-code-editor';
import type { CodeLanguage } from '@/lib/code-editor-setup';
import { cn } from '@/lib/utils';

export type { CodeLanguage } from '@/lib/code-editor-setup';

export interface CodeEditorProps {
  language?: CodeLanguage;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  height?: number | string;
  diff?: string;
  onSave?: () => void;
  ariaLabel?: string;
  className?: string;
}

export function CodeEditor({
  language = 'text',
  value,
  onChange,
  readOnly,
  height = 320,
  diff,
  onSave,
  ariaLabel = '代码编辑器',
  className,
}: CodeEditorProps) {
  const host = useCodeEditorView({
    language,
    value,
    readOnly: Boolean(readOnly),
    diff,
    ariaLabel,
    onChange: (next) => onChange?.(next),
    onSave: () => onSave?.(),
  });
  const style = typeof height === 'number' ? { height: `${height}px` } : { height };

  return (
    <div
      className={cn(
        'sd-code-editor overflow-hidden rounded-sm border border-border-control bg-code-bg',
        readOnly && 'opacity-95',
        className,
      )}
      style={style}
      ref={host}
    />
  );
}
