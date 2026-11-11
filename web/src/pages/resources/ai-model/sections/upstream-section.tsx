import { Controller } from 'react-hook-form';
import { Input, NativeSelect } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { EndpointEditor } from '@/components/common/endpoint-editor';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import {
  AUTH_OPTIONS,
  ENDPOINT_MAX,
  MODEL_NAME_MAX,
  THINKING_OPTIONS,
  endpointTypeOptionsFor,
  modelTypeAllowsMultiple,
} from '../constants';
import { ApiKeyField } from '../api-key-field';
import { CustomEndpointAdder } from '../custom-endpoint-adder';
import { TestResultPanel } from '../test-result-panel';
import { TtsConfigFields } from '../tts-config-fields';
import { TypeConfigEditor } from '../type-config-editor';
import type { AiModelEditor } from '../use-ai-model-editor';

function IdentityFields({ editor }: { editor: AiModelEditor }) {
  const errors = editor.form.formState.errors;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField
        label="模型名称"
        required
        error={errors.model?.message}
        hint={`调用上游时使用的 model；最多 ${MODEL_NAME_MAX} 个字符`}
        counter={`${editor.values.model.length}/${MODEL_NAME_MAX}`}
      >
        <Input
          {...editor.form.register('model')}
          data-testid="field-model"
          spellCheck={false}
          placeholder="例如 claude-sonnet-4-5"
        />
      </FormField>
      <FormField
        label="接口地址（baseUrl）"
        required
        error={errors.baseUrl?.message}
        hint="不带协议时自动补 https://；末尾斜杠会被移除，最多 2048 字符"
      >
        <Input
          {...editor.form.register('baseUrl')}
          data-testid="field-baseUrl"
          spellCheck={false}
          placeholder="https://api.example.com"
          className="font-mono text-meta"
        />
      </FormField>
    </div>
  );
}

function AuthMethodPicker({ editor }: { editor: AiModelEditor }) {
  const { form } = editor;
  return (
    <FormField label="鉴权方式" error={form.formState.errors.auth?.message}>
      <Controller
        control={form.control}
        name="auth"
        render={({ field }) => (
          <RadioGroup
            value={field.value}
            onValueChange={field.onChange}
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
          >
            {AUTH_OPTIONS.map((option) => (
              <label
                key={option.value}
                htmlFor={`auth-${option.value}`}
                className="flex cursor-pointer items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
              >
                <RadioGroupItem
                  id={`auth-${option.value}`}
                  value={option.value}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-label font-medium text-text-soft">
                    {option.label}
                  </span>
                  <span className="block text-meta text-muted">{option.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
      />
    </FormField>
  );
}

function AllowPrivateToggle({ editor }: { editor: AiModelEditor }) {
  const { form } = editor;
  return (
    <div className="flex items-start justify-between gap-3 rounded-sm border border-border-soft bg-surface-sunken p-2.5">
      <div>
        <Label htmlFor="field-allowPrivate" className="text-label font-medium text-text-soft">
          允许访问本机与局域网
        </Label>
        <p className="mt-0.5 text-meta text-muted">
          仅在上游部署于内网时开启。开启后可能请求私网地址，请确认目标可信。
        </p>
      </div>
      <Controller
        control={form.control}
        name="allowPrivate"
        render={({ field }) => (
          <Switch
            id="field-allowPrivate"
            checked={field.value}
            onCheckedChange={field.onChange}
            data-testid="field-allowPrivate"
          />
        )}
      />
    </div>
  );
}

function AuthFields({ editor }: { editor: AiModelEditor }) {
  const { form, values } = editor;
  return (
    <div className="flex flex-col gap-3">
      <AuthMethodPicker editor={editor} />
      <AllowPrivateToggle editor={editor} />
      {values.modelType === 'chat' ? (
        <FormField label="Thinking 策略" hint="仅对话模型生效">
          <Controller
            control={form.control}
            name="thinkingPolicy"
            render={({ field }) => (
              <NativeSelect {...field} data-testid="field-thinkingPolicy">
                {THINKING_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label} · {option.hint}
                  </option>
                ))}
              </NativeSelect>
            )}
          />
        </FormField>
      ) : (
        <p className="text-meta text-muted">
          Thinking 策略仅对话模型可配置；当前类型不提交 thinking 参数。
        </p>
      )}
    </div>
  );
}

function EndpointFields({ editor }: { editor: AiModelEditor }) {
  const { form, values } = editor;
  const locked = !modelTypeAllowsMultiple(values.modelType);
  const endpointError = form.formState.errors.endpoints;
  const errorText = Array.isArray(endpointError)
    ? endpointError.find((item) => item?.message)?.message
    : endpointError?.message;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label font-medium text-text-soft">上游端点</span>
        <span className="font-mono text-meta text-muted">
          {values.endpoints.length}/{ENDPOINT_MAX}
        </span>
      </div>
      <Controller
        control={form.control}
        name="endpoints"
        render={({ field }) => (
          <EndpointEditor
            endpoints={field.value}
            onChange={field.onChange}
            max={ENDPOINT_MAX}
            locked={locked}
            typeOptions={endpointTypeOptionsFor(values.modelType, field.value)}
            error={errorText ?? null}
          />
        )}
      />
      <p className="text-meta text-muted">
        {locked
          ? '非对话类型锁定 1 个端点；切换类型会恢复该类型的默认端点。'
          : `对话可配置多个端点，最多 ${ENDPOINT_MAX} 个；同类型不可重复。`}
      </p>
      <CustomEndpointAdder editor={editor} />
    </div>
  );
}

export function UpstreamSection({ editor }: { editor: AiModelEditor }) {
  const isTts = editor.values.modelType === 'tts';
  return (
    <div className="flex flex-col gap-4">
      <SectionPanel title="上游连接" meta="接口地址、端点与鉴权" data-testid="section-upstream">
        <div className="flex flex-col gap-4">
          <IdentityFields editor={editor} />
          <EndpointFields editor={editor} />
          <AuthFields editor={editor} />
        </div>
      </SectionPanel>
      <SectionPanel title="API Key" meta="保存后不回显">
        <ApiKeyField editor={editor} />
      </SectionPanel>
      <SectionPanel title="测试连接" meta="先校验连接字段，不校验计费">
        <TestResultPanel editor={editor} />
        <ButtonTestHint editor={editor} />
      </SectionPanel>
      {isTts ? (
        <SectionPanel title="TTS 供应商" meta="5 个供应商枚举">
          <TtsConfigFields editor={editor} />
        </SectionPanel>
      ) : null}
      <SectionPanel title="高级配置" meta="JSON">
        <TypeConfigEditor editor={editor} />
      </SectionPanel>
    </div>
  );
}

function ButtonTestHint({ editor }: { editor: AiModelEditor }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
      <span>使用页头「测试连接」向当前端点发起一次最小请求；不会保存配置。</span>
      {editor.values.modelType === 'video' ? (
        <span className="text-warn">视频类型不支持连接测试。</span>
      ) : null}
    </div>
  );
}
