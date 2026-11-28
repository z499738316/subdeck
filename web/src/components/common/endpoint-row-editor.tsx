import type { ReactNode } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface EndpointRow {
  type: string;
  path: string;
  method: string;
}

export interface EndpointRowEditorErrors {
  type?: string;
  path?: string;
  method?: string;
}

interface EndpointRowEditorProps {
  row: EndpointRow;
  index: number;
  typeOptions: { value: string; label: string }[];
  onChange: (patch: Partial<EndpointRow>) => void;
  onRemove: () => void;
  idPrefix?: string;
  locked?: boolean;
  typeLocked?: boolean;
  typeLockedHint?: string;
  showLabels?: boolean;
  errors?: EndpointRowEditorErrors;
  labelPrefix?: string;
  removeLabel?: string;
  removeDisabled?: boolean;
  removeDisabledReason?: string;
  /** false 时不渲染删除按钮（非对话锁定用 removeDisabled 保留可见禁用说明）。 */
  removable?: boolean;
  className?: string;
}

interface RowContext {
  row: EndpointRow;
  index: number;
  showLabels: boolean;
  errors?: EndpointRowEditorErrors;
  disabled: boolean;
  typeDisabled: boolean;
  typeLockedHint?: string;
  typeOptions: { value: string; label: string }[];
  labelPrefix: string;
  idPrefix: string;
  onChange: (patch: Partial<EndpointRow>) => void;
}

function Field({
  id,
  label,
  error,
  hint,
  showLabels = true,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  showLabels?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label
        htmlFor={id}
        className={
          showLabels ? 'text-meta text-muted min-[900px]:sr-only' : 'sr-only text-meta text-muted'
        }
      >
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-meta text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string, error?: string, hint?: string): string | undefined {
  const ids = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean);
  return ids.length ? ids.join(' ') : undefined;
}

function TypeField({ context }: { context: RowContext }) {
  const { row, index, showLabels, errors, typeDisabled, typeLockedHint, typeOptions } = context;
  const id = `${context.idPrefix}-type-${index}`;
  const hint = typeLockedHint;
  return (
    <Field id={id} label="类型" showLabels={showLabels} error={errors?.type} hint={hint}>
      <NativeSelect
        id={id}
        value={row.type}
        disabled={typeDisabled}
        aria-label={`${context.labelPrefix}的类型`}
        aria-invalid={Boolean(errors?.type) || undefined}
        aria-describedby={describedBy(id, errors?.type, hint)}
        data-endpoint-field="type"
        onChange={(event) => context.onChange({ type: event.target.value })}
      >
        {typeOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

function PathField({ context }: { context: RowContext }) {
  const { row, index, showLabels, errors, disabled } = context;
  const id = `${context.idPrefix}-path-${index}`;
  return (
    <Field id={id} label="路径" showLabels={showLabels} error={errors?.path}>
      <Input
        id={id}
        value={row.path}
        placeholder="/v1/chat/completions"
        spellCheck={false}
        maxLength={512}
        disabled={disabled}
        aria-label={`${context.labelPrefix}的路径`}
        aria-invalid={Boolean(errors?.path) || undefined}
        aria-describedby={describedBy(id, errors?.path)}
        data-endpoint-field="path"
        onChange={(event) => context.onChange({ path: event.target.value })}
        className="font-mono text-meta"
      />
    </Field>
  );
}

function MethodField({ context }: { context: RowContext }) {
  const { row, index, showLabels, errors, disabled } = context;
  const id = `${context.idPrefix}-method-${index}`;
  return (
    <Field id={id} label="方法" showLabels={showLabels} error={errors?.method}>
      <NativeSelect
        id={id}
        value={row.method}
        disabled={disabled}
        title="按上游实际接口填写"
        aria-label={`${context.labelPrefix}的方法`}
        aria-invalid={Boolean(errors?.method) || undefined}
        aria-describedby={describedBy(id, errors?.method)}
        data-endpoint-field="method"
        onChange={(event) => context.onChange({ method: event.target.value })}
      >
        <option value="POST">POST</option>
        <option value="GET">GET</option>
      </NativeSelect>
    </Field>
  );
}

function DeleteCell({
  onRemove,
  removeLabel,
  removeDisabled,
  removeDisabledReason,
}: {
  onRemove: () => void;
  removeLabel: string;
  removeDisabled: boolean;
  removeDisabledReason?: string;
}) {
  return (
    <div className="flex items-end justify-end">
      <Button
        variant="ghost"
        size="icon"
        aria-label={removeLabel}
        title={removeDisabled ? removeDisabledReason : removeLabel}
        disabled={removeDisabled}
        onClick={onRemove}
        data-endpoint-action="remove"
      >
        <Trash2 aria-hidden className="size-4 text-danger" />
      </Button>
    </div>
  );
}

export function EndpointRowEditor({
  row,
  index,
  typeOptions,
  onChange,
  onRemove,
  idPrefix = 'endpoint',
  locked,
  typeLocked,
  typeLockedHint,
  showLabels = true,
  errors,
  labelPrefix = '端点',
  removeLabel = '删除端点',
  removeDisabled = false,
  removeDisabledReason,
  removable = true,
  className,
}: EndpointRowEditorProps) {
  const disabled = Boolean(locked);
  const context: RowContext = {
    row,
    index,
    showLabels,
    errors,
    disabled,
    typeDisabled: disabled || Boolean(typeLocked),
    typeLockedHint: typeLocked ? typeLockedHint : undefined,
    typeOptions,
    labelPrefix,
    idPrefix,
    onChange,
  };
  return (
    <div
      className={cn(
        'grid min-w-0 grid-cols-1 gap-1.5 min-[900px]:grid-cols-[140px_minmax(0,1fr)_110px_auto]',
        className,
      )}
    >
      <TypeField context={context} />
      <PathField context={context} />
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-1.5 min-[900px]:contents">
        <MethodField context={context} />
        {removable ? (
          <DeleteCell
            onRemove={onRemove}
            removeLabel={removeLabel}
            removeDisabled={removeDisabled || disabled}
            removeDisabledReason={removeDisabledReason}
          />
        ) : null}
      </div>
    </div>
  );
}
