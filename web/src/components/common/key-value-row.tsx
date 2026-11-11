import { Copy, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { copyText } from '@/lib/copy';
import { toast } from '@/lib/toast';
import type { KeyValueRow } from './key-value-editor';

export interface KeyValueRowEditorProps {
  row: KeyValueRow;
  index: number;
  keyLabel: string;
  valueLabel: string;
  existingMasked?: boolean;
  disabledReason?: string;
  onChange: (patch: Partial<KeyValueRow>) => void;
  onRemove: () => void;
  onReplace?: (key: string) => void;
  onClear?: (key: string) => void;
}

export function KeyValueRowEditor({
  row,
  index,
  keyLabel,
  valueLabel,
  existingMasked,
  disabledReason,
  onChange,
  onRemove,
  onReplace,
  onClear,
}: KeyValueRowEditorProps) {
  const masked = Boolean(row.hasValue && existingMasked);
  return (
    <div className="grid grid-cols-1 gap-1.5 rounded-sm border border-border-soft bg-surface-sunken p-2 sm:grid-cols-[1fr_1.4fr_auto]">
      <div>
        <Label className="mb-1 block text-meta" htmlFor={`kv-key-${index}`}>
          {keyLabel}
        </Label>
        <Input
          id={`kv-key-${index}`}
          value={row.key}
          placeholder="HEADER_NAME"
          spellCheck={false}
          disabled={Boolean(disabledReason) || masked}
          onChange={(event) => onChange({ key: event.target.value })}
          className="font-mono text-meta"
        />
      </div>
      <div>
        <Label className="mb-1 block text-meta" htmlFor={`kv-value-${index}`}>
          {valueLabel}
        </Label>
        {masked ? (
          <MaskedValueCell row={row} onReplace={onReplace} onClear={onClear} />
        ) : (
          <ValueInput row={row} index={index} disabledReason={disabledReason} onChange={onChange} />
        )}
      </div>
      <div className="flex items-end">
        <Button
          variant="ghost"
          size="icon"
          aria-label="删除该行"
          disabled={Boolean(disabledReason)}
          onClick={onRemove}
        >
          <Trash2 aria-hidden className="size-4 text-danger" />
        </Button>
      </div>
    </div>
  );
}

function MaskedValueCell({
  row,
  onReplace,
  onClear,
}: {
  row: KeyValueRow;
  onReplace?: (key: string) => void;
  onClear?: (key: string) => void;
}) {
  return (
    <div className="flex h-[34px] items-center justify-between gap-2 rounded-sm border border-border-soft bg-surface px-2.5 text-meta text-muted max-lg:h-11">
      <span>已设置（不显示）</span>
      <div className="flex gap-1">
        {onReplace ? (
          <Button variant="ghost" size="sm" onClick={() => onReplace(row.key)}>
            替换
          </Button>
        ) : null}
        {onClear ? (
          <Button variant="danger-outline" size="sm" onClick={() => onClear(row.key)}>
            清除
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ValueInput({
  row,
  index,
  disabledReason,
  onChange,
}: {
  row: KeyValueRow;
  index: number;
  disabledReason?: string;
  onChange: (patch: Partial<KeyValueRow>) => void;
}) {
  return (
    <div className="flex gap-1">
      <Input
        id={`kv-value-${index}`}
        type="password"
        value={row.value}
        autoComplete="new-password"
        spellCheck={false}
        disabled={Boolean(disabledReason)}
        onChange={(event) => onChange({ value: event.target.value })}
        className="font-mono text-meta"
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`复制${row.key || '该值'}`}
        onClick={async () => {
          const result = await copyText(row.value);
          if (result.ok) toast.success('已复制');
          else toast.error(result.reason);
        }}
      >
        <Copy aria-hidden className="size-3.5" />
      </Button>
    </div>
  );
}
