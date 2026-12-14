import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, NativeSelect, Textarea } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import type {
  FormErrors,
  FormValue,
  FormValues,
  ParamMode,
  SchemaField,
  SchemaModel,
} from './test-call-model';

interface TestCallFieldsProps {
  model: SchemaModel;
  mode: ParamMode;
  onModeChange: (mode: ParamMode) => void;
  formValues: FormValues;
  errors: FormErrors;
  onFormValue: (key: string, value: FormValue) => void;
  jsonText: string;
  jsonError: string | null;
  onJsonChange: (text: string) => void;
  timeoutSeconds: number;
  timeoutError: string | null;
  onTimeoutChange: (seconds: number) => void;
  disabled: boolean;
  modeError: string | null;
}

function renderEnumControl({
  label,
  enumValues,
  value,
  disabled,
  onChange,
}: {
  label: string;
  enumValues: NonNullable<SchemaField['enumValues']>;
  value: FormValue;
  disabled: boolean;
  onChange: (value: FormValue) => void;
}) {
  return (
    <NativeSelect
      aria-label={label}
      value={typeof value === 'string' ? value : ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">请选择</option>
      {enumValues.map((option) => (
        <option key={String(option)} value={String(option)}>
          {String(option)}
        </option>
      ))}
    </NativeSelect>
  );
}

function renderStructuredControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: SchemaField;
  value: FormValue;
  disabled: boolean;
  onChange: (value: FormValue) => void;
}) {
  return (
    <Textarea
      aria-label={field.label}
      className="min-h-24 font-mono"
      placeholder={field.type === 'array' ? '[]' : '{}'}
      value={typeof value === 'string' ? value : ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function SchemaFieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: SchemaField;
  value: FormValue;
  disabled: boolean;
  onChange: (value: FormValue) => void;
}) {
  if (field.type === 'boolean') {
    return (
      <div className="flex min-h-10 items-center gap-2">
        <Checkbox
          aria-label={field.label}
          checked={value === true}
          disabled={disabled}
          onCheckedChange={(checked) => onChange(checked === true)}
        />
        <span className="text-meta text-muted">勾选表示 true</span>
      </div>
    );
  }
  if (field.enumValues) {
    return renderEnumControl({
      label: field.label,
      enumValues: field.enumValues,
      value,
      disabled,
      onChange,
    });
  }
  if (field.type === 'array' || field.type === 'object') {
    return renderStructuredControl({ field, value, disabled, onChange });
  }
  return (
    <Input
      aria-label={field.label}
      type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
      value={typeof value === 'string' ? value : ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function ParametersPanel(props: TestCallFieldsProps) {
  const { model, mode, disabled } = props;
  return (
    <>
      {mode === 'json' ? (
        <div className="flex flex-col gap-1">
          {model.jsonReason ? <p className="text-meta text-muted">{model.jsonReason}</p> : null}
          <Textarea
            aria-label="参数 JSON"
            className="min-h-40 max-h-64 overflow-auto break-all font-mono"
            value={props.jsonText}
            disabled={disabled}
            onChange={(event) => props.onJsonChange(event.target.value)}
          />
          {props.jsonError ? (
            <p role="alert" className="text-meta text-danger">
              {props.jsonError}
            </p>
          ) : null}
        </div>
      ) : model.fields.length === 0 ? (
        <p className="text-meta text-muted">该工具不需要参数。</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {model.fields.map((field) => (
            <FormField
              key={field.key}
              label={field.label}
              required={field.required}
              error={props.errors[field.key]}
              hint={field.description || undefined}
              className={field.type === 'array' || field.type === 'object' ? 'sm:col-span-2' : ''}
            >
              <SchemaFieldControl
                field={field}
                value={props.formValues[field.key]}
                disabled={disabled}
                onChange={(value) => props.onFormValue(field.key, value)}
              />
            </FormField>
          ))}
        </div>
      )}
      {model.additionalProperties ? (
        <p className="text-meta text-muted">
          schema 允许额外参数；如需传额外参数请切到 JSON 模式。
        </p>
      ) : null}
    </>
  );
}

export function TestCallFields(props: TestCallFieldsProps) {
  const { mode, disabled } = props;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-label font-medium text-text-soft">参数输入</span>
        <Button
          size="sm"
          variant={mode === 'form' ? 'primary' : 'secondary'}
          aria-pressed={mode === 'form'}
          disabled={disabled || !props.model.formSupported}
          onClick={() => props.onModeChange('form')}
        >
          表单
        </Button>
        <Button
          size="sm"
          variant={mode === 'json' ? 'primary' : 'secondary'}
          aria-pressed={mode === 'json'}
          disabled={disabled}
          onClick={() => props.onModeChange('json')}
        >
          JSON
        </Button>
      </div>
      {props.modeError ? (
        <p role="alert" className="text-meta text-danger">
          {props.modeError}
        </p>
      ) : null}
      <ParametersPanel {...props} />
      <FormField label="超时（秒）" error={props.timeoutError} hint="默认 60 秒，最长 300 秒。">
        <Input
          type="number"
          min={1}
          max={300}
          aria-label="调用超时（秒）"
          value={props.timeoutSeconds}
          disabled={disabled}
          onChange={(event) => props.onTimeoutChange(Number(event.target.value))}
        />
      </FormField>
    </div>
  );
}
