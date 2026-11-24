import type { UseFormReturn } from 'react-hook-form';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, NativeSelect } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FormField } from '@/components/common/form-field';
import { SecretField } from '@/components/common/secret-field';
import {
  AI_MODEL_TYPES,
  AI_MODEL_TYPE_LABELS,
  AI_TTS_PROVIDERS,
  AI_TTS_PROVIDER_LABELS,
  CHAT_ENDPOINT_OPTIONS,
} from './constants';
import type { NewResourceValues } from './new-resource-schema';

function AiModelTypePicker({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const selected = form.watch('modelType');
  return (
    <div data-testid="field-modelType">
      <div className="mb-1 text-label font-medium text-text-soft">模型类型</div>
      <div
        role="radiogroup"
        aria-label="模型类型"
        className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
      >
        {AI_MODEL_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={selected === type}
            data-testid={`field-modelType-${type}`}
            onClick={() => form.setValue('modelType', type, { shouldValidate: true })}
            className={
              selected === type
                ? 'rounded-sm border border-accent-border bg-accent-soft px-2 py-1.5 text-label text-text'
                : 'rounded-sm border border-border bg-surface px-2 py-1.5 text-label text-muted hover:border-border-control hover:text-text'
            }
          >
            {AI_MODEL_TYPE_LABELS[type]?.short || type}
          </button>
        ))}
      </div>
    </div>
  );
}

function AiEndpointFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const type = form.watch('modelType');
  const isChat = type === 'chat';
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="模型名称"
        required
        error={form.formState.errors.model?.message}
        hint="转发给上游时使用的模型 ID。"
      >
        <Input
          {...form.register('model')}
          data-testid="field-model"
          placeholder={isChat ? '例如：claude-sonnet-5' : '例如：text-embedding-3-large'}
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
      <FormField
        label="端点类型"
        hint={
          isChat
            ? '对话最多 16 个端点，创建后可在编辑器继续添加；其余类型固定 1 个。'
            : '非对话类型固定使用唯一端点。'
        }
      >
        {isChat ? (
          <NativeSelect {...form.register('endpointType')} data-testid="field-endpointType">
            {CHAT_ENDPOINT_OPTIONS.map((option) => (
              <option key={option.type} value={option.type}>
                {option.short}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Input readOnly value={AI_MODEL_TYPE_LABELS[type]?.label || type} aria-readonly />
        )}
      </FormField>
    </div>
  );
}

function aiSecurityToggles({
  form,
  noAuth,
  allowPrivate,
}: {
  form: UseFormReturn<NewResourceValues>;
  noAuth: boolean;
  allowPrivate: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-2">
        <Checkbox
          id="new-resource-no-auth"
          checked={noAuth}
          onCheckedChange={(value) =>
            form.setValue('noAuth', value === true, { shouldValidate: true })
          }
          data-testid="field-noAuth"
        />
        <Label htmlFor="new-resource-no-auth" className="text-body text-text-soft">
          上游不需要鉴权（Ollama / LM Studio 等自建模型）
        </Label>
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id="new-resource-allow-private"
          checked={allowPrivate}
          onCheckedChange={(value) => form.setValue('allowPrivate', value === true)}
          data-testid="field-allowPrivate"
        />
        <Label htmlFor="new-resource-allow-private" className="text-body text-text-soft">
          允许访问本机与局域网地址（存在 SSRF 风险，仅自建模型时开启）
        </Label>
      </div>
    </div>
  );
}

function AiSecretFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const type = form.watch('modelType');
  const noAuth = form.watch('noAuth');
  const allowPrivate = form.watch('allowPrivate');
  return (
    <div className="flex flex-col gap-3">
      <FormField
        label="接口地址"
        required={type !== 'tts'}
        error={form.formState.errors.baseUrl?.message}
        hint="填服务根地址即可；TTS 选择供应商后可留空使用默认地址（Azure 必须填写）。"
      >
        <Input
          {...form.register('baseUrl')}
          data-testid="field-baseUrl"
          placeholder="https://api.anthropic.com"
          autoComplete="off"
          spellCheck={false}
        />
      </FormField>
      <div data-testid="field-apiKey">
        <SecretField
          mode="new"
          label="API Key"
          value={form.watch('apiKey')}
          onChange={(value) => form.setValue('apiKey', value, { shouldValidate: true })}
          hint="鉴权头按端点协议自动选择；只保存在服务端加密存储中，页面不会回显。"
        />
      </div>
      {aiSecurityToggles({ form, noAuth, allowPrivate })}
      {type === 'chat' ? (
        <FormField
          label="thinking 策略"
          hint="默认跟随全局阈值；不支持 thinking 的上游可改为「从不注入」。"
        >
          <NativeSelect {...form.register('thinkingPolicy')} data-testid="field-thinkingPolicy">
            <option value="auto">跟随全局阈值</option>
            <option value="always">总是注入 disabled</option>
            <option value="never">从不注入</option>
          </NativeSelect>
        </FormField>
      ) : null}
    </div>
  );
}

function AiTtsFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="field-tts">
      <FormField label="上游供应商" required hint="供应商决定默认地址、格式与鉴权方式。">
        <NativeSelect {...form.register('ttsProvider')} data-testid="field-ttsProvider">
          {AI_TTS_PROVIDERS.map((provider) => (
            <option key={provider} value={provider}>
              {AI_TTS_PROVIDER_LABELS[provider]}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="默认音色" hint="可留空，在编辑器中按上游要求填写。">
        <Input {...form.register('ttsVoice')} data-testid="field-ttsVoice" autoComplete="off" />
      </FormField>
    </div>
  );
}

export function NewResourceAiFields({ form }: { form: UseFormReturn<NewResourceValues> }) {
  const type = form.watch('modelType');
  return (
    <div className="flex flex-col gap-3 rounded-md border border-border-soft bg-surface-sunken p-3">
      <AiModelTypePicker form={form} />
      <AiEndpointFields form={form} />
      <AiSecretFields form={form} />
      {type === 'tts' ? <AiTtsFields form={form} /> : null}
      <p className="text-meta text-muted">
        AI 模型不生成公开文件；保存后请在「聚合配置 → AI 模型」中发布网关地址。
      </p>
    </div>
  );
}
