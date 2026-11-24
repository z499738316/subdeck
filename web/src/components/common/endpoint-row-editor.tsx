import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/input';
import { FormField } from './form-field';
import type { EndpointRow } from './endpoint-editor';

interface EndpointRowEditorProps {
  row: EndpointRow;
  index: number;
  locked?: boolean;
  typeOptions: { value: string; label: string }[];
  onChange: (patch: Partial<EndpointRow>) => void;
  onRemove: () => void;
}

function renderEndpointRow({
  row,
  index,
  locked,
  typeOptions,
  onChange,
  onRemove,
}: EndpointRowEditorProps) {
  return (
    <div className="grid grid-cols-1 gap-1.5 rounded-sm border border-border-soft bg-surface-sunken p-2 sm:grid-cols-[140px_1fr_110px_auto]">
      <FormField label="类型" htmlFor={`endpoint-type-${index}`}>
        <NativeSelect
          id={`endpoint-type-${index}`}
          value={row.type}
          disabled={locked}
          onChange={(event) => onChange({ type: event.target.value })}
        >
          {typeOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="路径" htmlFor={`endpoint-path-${index}`}>
        <Input
          id={`endpoint-path-${index}`}
          value={row.path}
          placeholder="/chat/completions"
          spellCheck={false}
          disabled={locked}
          onChange={(event) => onChange({ path: event.target.value })}
          className="font-mono text-meta"
        />
      </FormField>
      <FormField label="方法" htmlFor={`endpoint-method-${index}`}>
        <NativeSelect
          id={`endpoint-method-${index}`}
          value={row.method}
          disabled={locked}
          onChange={(event) => onChange({ method: event.target.value })}
        >
          <option value="POST">POST</option>
          <option value="GET">GET</option>
        </NativeSelect>
      </FormField>
      <div className="flex items-end">
        <Button
          variant="ghost"
          size="icon"
          aria-label="删除端点"
          disabled={locked}
          onClick={onRemove}
        >
          <Trash2 aria-hidden className="size-4 text-danger" />
        </Button>
      </div>
    </div>
  );
}

export function EndpointRowEditor({
  row,
  index,
  locked,
  typeOptions,
  onChange,
  onRemove,
}: EndpointRowEditorProps) {
  return renderEndpointRow({ row, index, locked, typeOptions, onChange, onRemove });
}
