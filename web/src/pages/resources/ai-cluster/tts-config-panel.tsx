/*
 * 基础信息 · TTS 上游配置（资源级）：仅含 TTS 模型行的资源显示。
 * 字段白名单、默认/校验与 provider 切换归一来自 tts-config 纯函数；
 * 切换会清空/改写非空字段时先弹确认，取消保持原值。
 */
import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useController, type FieldPath } from 'react-hook-form';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { Input, NativeSelect } from '@/components/ui/input';
import {
  TTS_AUTH_MODES,
  TTS_FIELD_LABELS,
  TTS_PROTOCOL_HTTP_CHUNKED,
  TTS_PROVIDER_FORMATS,
  TTS_PROVIDER_LABELS,
  TTS_PROVIDER_PLACEHOLDER,
  TTS_PROVIDERS,
  TTS_SAMPLE_RATES,
  TTS_VOICE_MAX_LENGTH,
  planTtsProviderSwitch,
  ttsConfigValuesFromInput,
  ttsFieldVisible,
  ttsProviderOf,
  ttsProviderState,
  ttsProtocolWarning,
  ttsSwitchDescription,
  ttsSwitchStatusText,
  ttsValidationIssues,
  truncateTtsText,
  type TtsConfigValues,
  type TtsFieldKey,
  type TtsProvider,
  type TtsSwitchPlan,
} from '../ai-model/tts-config';
import type { AiModelFormValues } from '../ai-model/schema';
import type { ClusterEditor } from './use-cluster-editor';

interface SelectOption {
  value: string;
  label: string;
}

const PROVIDER_OPTIONS: readonly SelectOption[] = [
  { value: '', label: TTS_PROVIDER_PLACEHOLDER },
  ...TTS_PROVIDERS.map((provider) => ({
    value: provider,
    label: TTS_PROVIDER_LABELS[provider],
  })),
];

const SAMPLE_RATE_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '默认（24000）' },
  ...TTS_SAMPLE_RATES.map((rate) => ({ value: String(rate), label: String(rate) })),
];

const AUTH_MODE_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '默认（new-console）' },
  ...TTS_AUTH_MODES.map((mode) => ({ value: mode, label: mode })),
];

const PROTOCOL_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '默认（http-chunked）' },
  { value: TTS_PROTOCOL_HTTP_CHUNKED, label: TTS_PROTOCOL_HTTP_CHUNKED },
];

function formatOptions(provider: TtsProvider): readonly SelectOption[] {
  return [
    { value: '', label: '默认（mp3）' },
    ...TTS_PROVIDER_FORMATS[provider].map((format) => ({ value: format, label: format })),
  ];
}

function useTtsControl(editor: ClusterEditor, field: TtsFieldKey) {
  const name = `tts.${field}` as FieldPath<AiModelFormValues>;
  const { field: control, fieldState } = useController({
    control: editor.form.control,
    name,
  });
  return {
    value: typeof control.value === 'string' ? control.value : '',
    error: fieldState.error?.message,
    onChange: (value: string) => control.onChange(value),
    onBlur: control.onBlur,
    ref: control.ref,
  };
}

function immediateFieldError(
  editor: ClusterEditor,
  field: TtsFieldKey,
  error: string | undefined,
): string | undefined {
  if (error || field === 'provider') return error;
  return ttsValidationIssues(editor.values).find((issue) => issue.field === field)?.message;
}

function TtsTextField({
  editor,
  field,
  placeholder,
  hint,
}: {
  editor: ClusterEditor;
  field: TtsFieldKey;
  placeholder?: string;
  hint?: string;
}) {
  const control = useTtsControl(editor, field);
  const error = immediateFieldError(editor, field, control.error);
  return (
    <FormField
      label={TTS_FIELD_LABELS[field]}
      htmlFor={`tts-field-${field}`}
      hint={hint}
      error={error}
    >
      <Input
        ref={control.ref}
        value={control.value}
        onBlur={control.onBlur}
        onChange={(event) => control.onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
      />
    </FormField>
  );
}

interface TtsSelectProps {
  editor: ClusterEditor;
  field: TtsFieldKey;
  options: readonly SelectOption[];
  hint?: string;
  required?: boolean;
  value?: string;
  onChange?: (value: string) => void;
}
function TtsSelectField({
  editor,
  field,
  options,
  hint,
  required,
  value,
  onChange,
}: TtsSelectProps) {
  const control = useTtsControl(editor, field);
  const current = value ?? control.value;
  const error = immediateFieldError(editor, field, control.error);
  const handleChange = onChange ?? control.onChange;
  return (
    <FormField
      label={TTS_FIELD_LABELS[field]}
      htmlFor={`tts-field-${field}`}
      required={required}
      hint={hint}
      error={error}
    >
      <NativeSelect
        ref={control.ref}
        value={current}
        onBlur={control.onBlur}
        onChange={(event) => handleChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </FormField>
  );
}

function ProviderResaveAlert({ provider }: { provider: string }) {
  const state = ttsProviderState(provider);
  if (state === 'ok') return null;
  const raw = provider.trim();
  const message =
    state === 'invalid'
      ? `当前上游供应商「${truncateTtsText(raw)}」不受支持，资源停用；重新选择并保存后，请手动启用。`
      : '缺少上游供应商，资源停用；选择供应商并保存后，请手动启用。';
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 items-start gap-2 rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="w-fit rounded-sm border border-warn/40 px-1.5 text-hint font-medium">
          需重新配置 provider
        </span>
        <p className="min-w-0 break-words">{message}</p>
      </div>
    </div>
  );
}
function ProtocolWarning({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 items-start gap-2 rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 break-words">{message}</p>
    </div>
  );
}

function SwitchNotice({ text }: { text: string }) {
  return (
    <p
      role="status"
      aria-live="polite"
      className="min-w-0 break-words rounded-sm border border-border-soft bg-surface-sunken px-3 py-2 text-meta text-text-soft"
    >
      {text}
    </p>
  );
}
function voicePlaceholder(provider: TtsProvider | null): string {
  return provider === 'volcengine-v3'
    ? '默认 zh_female_xiaohe_uranus_bigtts'
    : '留空时需请求带 voice';
}

interface GridProps {
  editor: ClusterEditor;
  tts: TtsConfigValues;
  provider: TtsProvider | null;
  onProviderChange: (value: string) => void;
}

function TtsProviderFields({ editor, tts, provider, onProviderChange }: GridProps) {
  return (
    <>
      <TtsSelectField
        editor={editor}
        field="provider"
        required
        options={PROVIDER_OPTIONS}
        value={provider ?? ''}
        onChange={onProviderChange}
      />
      <TtsTextField
        editor={editor}
        field="defaultVoice"
        placeholder={voicePlaceholder(provider)}
        hint={`≤${TTS_VOICE_MAX_LENGTH} 字符；请求 voice 优先`}
      />
      {provider ? (
        <TtsSelectField
          editor={editor}
          field="format"
          options={formatOptions(provider)}
          hint="请求 response_format 优先"
        />
      ) : null}
      {provider && ttsFieldVisible('sampleRate', provider) ? (
        <TtsSelectField editor={editor} field="sampleRate" options={SAMPLE_RATE_OPTIONS} />
      ) : null}
      {provider === 'volcengine-v3' ? (
        <TtsSelectField
          editor={editor}
          field="authMode"
          options={AUTH_MODE_OPTIONS}
          hint={tts.authMode === 'legacy' ? 'appid|access_token 两段 Key' : undefined}
        />
      ) : null}
    </>
  );
}

function TtsV3AndProviderFields({ editor, provider }: Pick<GridProps, 'editor' | 'provider'>) {
  return (
    <>
      {provider === 'volcengine-v3' ? (
        <>
          <TtsTextField
            editor={editor}
            field="resourceId"
            placeholder="默认 seed-tts-2.0"
            hint="1–64 字符；字母数字 . _ -"
          />
          <TtsSelectField editor={editor} field="protocol" options={PROTOCOL_OPTIONS} />
        </>
      ) : null}
      {provider === 'volcengine-v1' ? (
        <TtsTextField
          editor={editor}
          field="cluster"
          placeholder="默认 volcano_tts"
          hint="1–64 字符；字母数字 . _ -"
        />
      ) : null}
      {provider === 'azure' ? (
        <TtsTextField
          editor={editor}
          field="apiVersion"
          placeholder="默认 2024-02-15-preview"
          hint="格式如 2024-02-15-preview"
        />
      ) : null}
    </>
  );
}

function TtsFieldGrid({ editor, tts, provider, onProviderChange }: GridProps) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      <TtsProviderFields
        editor={editor}
        tts={tts}
        provider={provider}
        onProviderChange={onProviderChange}
      />
      <TtsV3AndProviderFields editor={editor} provider={provider} />
    </div>
  );
}

function useTtsSwitch(editor: ClusterEditor) {
  const [pending, setPending] = useState<TtsSwitchPlan | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const applyPlan = (plan: TtsSwitchPlan) => {
    editor.form.setValue('tts', plan.next, { shouldDirty: true, shouldValidate: true });
    void editor.form.trigger('baseUrl');
    setNotice(ttsSwitchStatusText(plan));
    setPending(null);
  };
  const onProviderChange = (nextProvider: string) => {
    const current = ttsConfigValuesFromInput(editor.form.getValues('tts'));
    if (!nextProvider) {
      editor.form.setValue(
        'tts',
        { ...current, provider: '' },
        { shouldDirty: true, shouldValidate: true },
      );
      void editor.form.trigger('baseUrl');
      return;
    }
    const plan = planTtsProviderSwitch(current, nextProvider);
    if (plan.requiresConfirm) {
      setPending(plan);
      return;
    }
    applyPlan(plan);
  };
  return { pending, setPending, notice, applyPlan, onProviderChange };
}

export function TtsConfigPanel({ editor }: { editor: ClusterEditor }) {
  const tts = ttsConfigValuesFromInput(editor.values.tts);
  const provider = ttsProviderOf(tts.provider);
  const protocolWarning = ttsProtocolWarning(tts);
  const providerValid = provider !== null;
  const switching = useTtsSwitch(editor);
  return (
    <div data-testid="tts-config-panel" className="min-w-0">
      <SectionPanel title="TTS 上游配置" meta="资源级配置" className="min-w-0">
        <div className="flex min-w-0 flex-col gap-3">
          <ProviderResaveAlert provider={tts.provider} />
          {protocolWarning ? <ProtocolWarning message={protocolWarning} /> : null}
          {switching.notice ? <SwitchNotice text={switching.notice} /> : null}
          <TtsFieldGrid
            editor={editor}
            tts={tts}
            provider={provider}
            onProviderChange={switching.onProviderChange}
          />
          {providerValid && !editor.values.enabled ? (
            <SwitchNotice text="资源停用中；在页头打开启用开关并保存后生效。" />
          ) : null}
          <div className="flex flex-col gap-0.5">
            <p className="text-hint text-dim">保存后生效；测试连接在模型卡片</p>
            <p className="text-hint text-dim">保存提交整份配置；留空即清空回默认。</p>
          </div>
        </div>
      </SectionPanel>
      <ConfirmDialog
        open={switching.pending !== null}
        onOpenChange={(open) => {
          if (!open) switching.setPending(null);
        }}
        title="切换 TTS 供应商？"
        description={switching.pending ? ttsSwitchDescription(switching.pending) : ''}
        confirmLabel="切换供应商"
        cancelLabel="取消"
        onConfirm={() => {
          if (switching.pending) switching.applyPlan(switching.pending);
        }}
      />
    </div>
  );
}
