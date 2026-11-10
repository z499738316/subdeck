import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EndpointRowEditor } from './endpoint-row-editor';

export interface EndpointRow {
  type: string;
  path: string;
  method: string;
}

export function EndpointEditor({
  endpoints,
  onChange,
  max = 8,
  locked,
  typeOptions = [
    { value: 'openai', label: 'OpenAI' },
    { value: 'anthropic', label: 'Anthropic' },
  ],
  error,
}: {
  endpoints: EndpointRow[];
  onChange: (endpoints: EndpointRow[]) => void;
  max?: number;
  locked?: boolean;
  typeOptions?: { value: string; label: string }[];
  error?: string | null;
}) {
  const update = (index: number, patch: Partial<EndpointRow>) => {
    onChange(endpoints.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };
  return (
    <div className="flex flex-col gap-2">
      {endpoints.map((row, index) => (
        <EndpointRowEditor
          key={index}
          row={row}
          index={index}
          locked={locked}
          typeOptions={typeOptions}
          onChange={(patch) => update(index, patch)}
          onRemove={() => onChange(endpoints.filter((_, rowIndex) => rowIndex !== index))}
        />
      ))}
      <div className="flex items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={locked || endpoints.length >= max}
          title={
            locked
              ? '该端点类型固定，不可修改'
              : endpoints.length >= max
                ? `最多 ${max} 个端点`
                : undefined
          }
          onClick={() => onChange([...endpoints, { type: 'openai', path: '', method: 'POST' }])}
        >
          <Plus aria-hidden className="size-3.5" />
          添加端点
        </Button>
        {error ? (
          <span role="alert" className="text-meta text-danger">
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
