import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { KeyValueRowEditor } from './key-value-row';

export interface KeyValueRow {
  key: string;
  value: string;
  hasValue?: boolean;
}

export interface KeyValueEditorProps {
  rows: KeyValueRow[];
  onChange: (rows: KeyValueRow[]) => void;
  maxRows?: number;
  keyLabel?: string;
  valueLabel?: string;
  existingMasked?: boolean;
  onReplace?: (key: string) => void;
  onClear?: (key: string) => void;
  disabledReason?: string;
}

export function KeyValueEditor({
  rows,
  onChange,
  maxRows = 20,
  keyLabel = '键名',
  valueLabel = '值',
  existingMasked,
  onReplace,
  onClear,
  disabledReason,
}: KeyValueEditorProps) {
  const update = (index: number, patch: Partial<KeyValueRow>) => {
    onChange(rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };
  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 ? (
        <p className="text-meta text-muted">尚未添加，点击下方按钮新增。</p>
      ) : null}
      {rows.map((row, index) => (
        <KeyValueRowEditor
          key={`${row.key}-${index}`}
          row={row}
          index={index}
          keyLabel={keyLabel}
          valueLabel={valueLabel}
          existingMasked={existingMasked}
          disabledReason={disabledReason}
          onChange={(patch) => update(index, patch)}
          onRemove={() => onChange(rows.filter((_, rowIndex) => rowIndex !== index))}
          onReplace={onReplace}
          onClear={onClear}
        />
      ))}
      <div>
        <Button
          variant="secondary"
          size="sm"
          disabled={rows.length >= maxRows || Boolean(disabledReason)}
          title={rows.length >= maxRows ? `最多 ${maxRows} 行` : disabledReason}
          onClick={() => onChange([...rows, { key: '', value: '' }])}
        >
          <Plus aria-hidden className="size-3.5" />
          添加一行
        </Button>
      </div>
    </div>
  );
}
