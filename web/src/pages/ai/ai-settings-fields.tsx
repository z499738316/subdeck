import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import { Input, NativeSelect } from '@/components/ui/input';
import type { AiSettingsForm } from './ai-settings-model';

const THINKING_OVERRIDES = [
  ['none', '不覆盖（按各模型策略）'],
  ['always', '总是注入 disabled'],
  ['never', '从不注入'],
];

const THINKING_MODES = [
  ['', '默认（跟随容器 env）'],
  ['off', '按阈值自动禁用'],
  ['passthrough', '永不注入（原样透传）'],
];

export interface AiSettingsFieldsProps {
  form: AiSettingsForm;
  hasKey: boolean;
  keyValue: string;
  disabled?: boolean;
  onField: (field: keyof AiSettingsForm, value: string) => void;
  onKeyChange: (value: string) => void;
  onClearKey: () => void;
}

function AiConnectionFields({
  form,
  disabled,
  onField,
}: Pick<AiSettingsFieldsProps, 'form' | 'disabled' | 'onField'>) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <FormField
        label="接口地址 baseURL"
        htmlFor="ai-base-url"
        hint={
          <>
            一般以 <code>/v1</code> 结尾，系统会请求 <code>{'{baseURL}'}/chat/completions</code>。
          </>
        }
      >
        <Input
          id="ai-base-url"
          value={form.baseUrl}
          disabled={disabled}
          placeholder="https://api.deepseek.com/v1"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onField('baseUrl', event.target.value)}
        />
      </FormField>
      <FormField label="模型" htmlFor="ai-model" hint="兼容 OpenAI Chat Completions 协议的模型名。">
        <Input
          id="ai-model"
          value={form.model}
          disabled={disabled}
          placeholder="deepseek-chat"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => onField('model', event.target.value)}
        />
      </FormField>
    </div>
  );
}

function AiKeyFields({
  hasKey,
  keyValue,
  disabled,
  onKeyChange,
  onClearKey,
}: Pick<AiSettingsFieldsProps, 'hasKey' | 'keyValue' | 'disabled' | 'onKeyChange' | 'onClearKey'>) {
  return (
    <div className="flex flex-col gap-2">
      <SecretField
        id="ai-key-input"
        mode="new"
        label="API Key"
        value={keyValue}
        onChange={onKeyChange}
        disabledReason={disabled ? '正在保存，请稍候' : undefined}
        hint={
          hasKey
            ? '已设置（不回显）。留空保持原 Key；输入新值将替换，保存后仅显示“已设置”。'
            : '保存后仅显示“已设置”，不提供查看已保存 Key。'
        }
      />
      {hasKey ? (
        <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border-soft bg-surface-sunken px-2.5 py-2">
          <KeyRound aria-hidden className="size-3.5 text-muted" />
          <span className="text-meta text-text-soft">API Key 已设置（不回显）</span>
          <Button
            variant="danger-outline"
            size="sm"
            className="ml-auto"
            disabled={disabled}
            onClick={onClearKey}
          >
            清除 Key
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function aiThinkingSelects({
  form,
  disabled,
  onField,
}: Pick<AiSettingsFieldsProps, 'form' | 'disabled' | 'onField'>) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <FormField
        label="thinking 紧急覆盖"
        htmlFor="ai-thinking-override"
        hint="保底开关，优先级高于单个模型策略与下面的模式/阈值。"
      >
        <NativeSelect
          id="ai-thinking-override"
          value={form.thinkingOverride}
          disabled={disabled}
          onChange={(event) => onField('thinkingOverride', event.target.value)}
        >
          {THINKING_OVERRIDES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField
        label="thinking 模式"
        htmlFor="ai-thinking-mode"
        hint="「按阈值自动禁用」在预算过小或强制工具选择时补 thinking disabled。"
      >
        <NativeSelect
          id="ai-thinking-mode"
          value={form.thinkingMode}
          disabled={disabled}
          onChange={(event) => onField('thinkingMode', event.target.value)}
        >
          {THINKING_MODES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    </div>
  );
}

function AiThinkingFields({
  form,
  disabled,
  onField,
}: Pick<AiSettingsFieldsProps, 'form' | 'disabled' | 'onField'>) {
  return (
    <>
      {aiThinkingSelects({ form, disabled, onField })}
      <FormField
        label="thinking 预算阈值"
        htmlFor="ai-thinking-threshold"
        hint="max_tokens 低于该值时补 thinking disabled；0 表示从不注入，留空跟随 env（默认 1024）。"
      >
        <Input
          id="ai-thinking-threshold"
          type="number"
          min={0}
          step={1}
          value={form.threshold}
          disabled={disabled}
          placeholder="留空=跟随 env"
          autoComplete="off"
          onChange={(event) => onField('threshold', event.target.value)}
        />
      </FormField>
      <p className="text-meta text-muted">
        优先级：紧急覆盖 &gt; 每个模型的 thinking 策略 &gt; 此处模式/阈值 &gt; 容器 env &gt;
        代码默认。保存后立即生效，无需重启容器。
      </p>
    </>
  );
}

export function AiSettingsFields(props: AiSettingsFieldsProps) {
  return (
    <div className="flex flex-col gap-4">
      <AiConnectionFields form={props.form} disabled={props.disabled} onField={props.onField} />
      <AiKeyFields
        hasKey={props.hasKey}
        keyValue={props.keyValue}
        disabled={props.disabled}
        onKeyChange={props.onKeyChange}
        onClearKey={props.onClearKey}
      />
      <AiThinkingFields form={props.form} disabled={props.disabled} onField={props.onField} />
    </div>
  );
}
