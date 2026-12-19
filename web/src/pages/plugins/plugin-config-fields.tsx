import { Trash2 } from 'lucide-react';
import type { PluginHostConfigField } from '@/lib/contracts/generated';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { FormField } from '@/components/common/form-field';
import type { ConfigDraft, ConfigValue, PasswordState } from './plugin-config-model';

export interface SchemaFieldProps {
  field: PluginHostConfigField;
  draft: ConfigDraft;
  error?: string;
  onChange: (draft: ConfigDraft) => void;
}

function PasswordKeepInput({
  field,
  onChange,
}: {
  field: PluginHostConfigField;
  onChange: (next: PasswordState) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="text-body text-text" aria-label={`${field.label} 已设置，已隐藏`}>
          ••••••••
        </span>
        <span className="rounded-xs bg-success-soft px-1.5 py-0.5 text-hint text-success">
          已设置
        </span>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => onChange({ mode: 'edit', value: '' })}>
          更改
        </Button>
        <Button
          size="sm"
          variant="danger-outline"
          data-testid={`plugin-config-clear-${field.key}`}
          onClick={() => onChange({ mode: 'clear', value: '' })}
        >
          清除
        </Button>
      </div>
    </div>
  );
}

function PasswordInput({
  field,
  state,
  onChange,
}: {
  field: PluginHostConfigField;
  state: PasswordState;
  onChange: (next: PasswordState) => void;
}) {
  if (state.mode === 'keep') {
    return <PasswordKeepInput field={field} onChange={onChange} />;
  }
  if (state.mode === 'clear') {
    return (
      <div className="space-y-1.5 rounded-sm border border-danger/40 bg-danger-soft p-2 text-meta">
        <div className="text-danger">保存后将清除该字段</div>
        <Button size="sm" variant="secondary" onClick={() => onChange({ mode: 'keep', value: '' })}>
          撤销
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Input
        type="password"
        autoComplete="new-password"
        data-testid={`plugin-config-${field.key}`}
        value={state.value}
        placeholder="留空保存将保留原值"
        onChange={(event) => onChange({ mode: 'edit', value: event.target.value })}
      />
      <Button size="sm" variant="secondary" onClick={() => onChange({ mode: 'keep', value: '' })}>
        取消更改
      </Button>
    </div>
  );
}

function ListInput({
  field,
  value,
  onChange,
}: {
  field: PluginHostConfigField;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const items = value.length ? value : [''];
  return (
    <div className="space-y-1.5">
      {items.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            aria-label={`${field.label} 第 ${index + 1} 项`}
            value={item}
            onChange={(event) => {
              const next = [...items];
              next[index] = event.target.value;
              onChange(next);
            }}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`删除第 ${index + 1} 项`}
            disabled={items.length <= 1}
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="secondary"
        disabled={items.length >= 100}
        onClick={() => onChange([...items, ''])}
      >
        添加一项
      </Button>
    </div>
  );
}

function setFieldValue(
  draft: ConfigDraft,
  field: PluginHostConfigField,
  value: ConfigValue,
  onChange: (draft: ConfigDraft) => void,
) {
  onChange({ ...draft, values: { ...draft.values, [field.key]: value } });
}

function PasswordField({ field, draft, error, onChange }: SchemaFieldProps) {
  return (
    <FormField label={field.label} required={field.required} hint={field.help} error={error}>
      <PasswordInput
        field={field}
        state={draft.passwords[field.key] || { mode: 'edit', value: '' }}
        onChange={(next) =>
          onChange({ ...draft, passwords: { ...draft.passwords, [field.key]: next } })
        }
      />
    </FormField>
  );
}

function BooleanField({ field, draft, error, onChange }: SchemaFieldProps) {
  const value = draft.values[field.key];
  return (
    <FormField label={field.label} hint={field.help} error={error}>
      <label className="flex items-center gap-2 text-body text-text-soft">
        <Checkbox
          checked={Boolean(value)}
          data-testid={`plugin-config-${field.key}`}
          onCheckedChange={(checked) => setFieldValue(draft, field, checked === true, onChange)}
        />
        {field.label}
      </label>
    </FormField>
  );
}

function SelectField({ field, draft, error, onChange }: SchemaFieldProps) {
  const value = draft.values[field.key];
  return (
    <FormField label={field.label} required={field.required} hint={field.help} error={error}>
      <Select
        value={typeof value === 'string' ? value : ''}
        onValueChange={(next) => setFieldValue(draft, field, next, onChange)}
      >
        <SelectTrigger data-testid={`plugin-config-${field.key}`}>
          <SelectValue placeholder="请选择" />
        </SelectTrigger>
        <SelectContent>
          {(field.options || []).map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );
}

function ListField({ field, draft, error, onChange }: SchemaFieldProps) {
  const value = draft.values[field.key];
  return (
    <FormField
      label={field.label}
      required={field.required}
      hint={field.help}
      error={error}
      className="md:col-span-2"
    >
      <ListInput
        field={field}
        value={(value as string[]) || []}
        onChange={(next) => setFieldValue(draft, field, next, onChange)}
      />
    </FormField>
  );
}

function TextField({ field, draft, error, onChange }: SchemaFieldProps) {
  const value = draft.values[field.key];
  const inputType = field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text';
  return (
    <FormField label={field.label} required={field.required} hint={field.help} error={error}>
      <Input
        type={inputType}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        min={field.min}
        max={field.max}
        placeholder={field.placeholder}
        data-testid={`plugin-config-${field.key}`}
        value={value === undefined || value === null ? '' : String(value)}
        onChange={(event) => {
          if (field.type === 'number') {
            const raw = event.target.value;
            setFieldValue(draft, field, raw === '' ? undefined : Number(raw), onChange);
          } else {
            setFieldValue(draft, field, event.target.value, onChange);
          }
        }}
      />
    </FormField>
  );
}

export function SchemaField(props: SchemaFieldProps) {
  if (props.field.type === 'password') return <PasswordField {...props} />;
  if (props.field.type === 'boolean') return <BooleanField {...props} />;
  if (props.field.type === 'select') return <SelectField {...props} />;
  if (props.field.type === 'list') return <ListField {...props} />;
  return <TextField {...props} />;
}
