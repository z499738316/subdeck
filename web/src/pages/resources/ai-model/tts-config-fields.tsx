import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import {
  TTS_AUTH_MODES,
  TTS_PROTOCOLS,
  TTS_PROVIDER_MAP,
  TTS_PROVIDERS,
  TTS_SAMPLE_RATES,
  type TtsProviderInfo,
} from './constants';
import { readTtsConfig, patchTtsConfig, changeTtsProvider, ttsProvider } from './form-mapping';
import type { AiModelEditor } from './use-ai-model-editor';

function useTtsConfig(editor: AiModelEditor) {
  const text = editor.values.typeConfigText;
  const config = readTtsConfig(text);
  const update = (patch: Record<string, unknown>) => {
    editor.form.setValue('typeConfigText', patchTtsConfig(text, patch), {
      shouldDirty: true,
      shouldValidate: true,
    });
  };
  return { text, config, update };
}

function ttsFormatFields({
  info,
  config,
  update,
}: {
  info: TtsProviderInfo | undefined;
  config: ReturnType<typeof readTtsConfig>;
  update: (patch: Record<string, unknown>) => void;
}) {
  return (
    <>
      <FormField label="音频格式" hint="格式必须受当前供应商支持">
        <NativeSelect
          value={String(config.format ?? info?.formats[0] ?? 'mp3')}
          onChange={(event) => update({ format: event.target.value })}
        >
          {(info?.formats ?? ['mp3']).map((format) => (
            <option key={format} value={format}>
              {format}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label="采样率（Hz）">
        <NativeSelect
          value={String(config.sampleRate ?? 24000)}
          onChange={(event) => update({ sampleRate: Number(event.target.value) })}
        >
          {TTS_SAMPLE_RATES.map((rate) => (
            <option key={rate} value={rate}>
              {rate}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    </>
  );
}

function TtsProviderFields({ editor }: { editor: AiModelEditor }) {
  const { text, config, update } = useTtsConfig(editor);
  const provider = ttsProvider(text);
  const info = TTS_PROVIDER_MAP[provider];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <FormField
        label="TTS 供应商"
        required
        error={editor.form.formState.errors.typeConfigText?.message}
      >
        <NativeSelect
          value={provider}
          onChange={(event) =>
            editor.form.setValue('typeConfigText', changeTtsProvider(text, event.target.value), {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        >
          <option value="">请选择供应商</option>
          {TTS_PROVIDERS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      {ttsFormatFields({ info, config, update })}
      <FormField label="默认音色" hint="写入 typeConfig.defaultVoice，可留空">
        <Input
          value={String(config.defaultVoice ?? '')}
          spellCheck={false}
          placeholder="例如 zh_female_xiaohe_uranus_bigtts"
          onChange={(event) => update({ defaultVoice: event.target.value })}
        />
      </FormField>
    </div>
  );
}

function TtsAdvancedFields({ editor }: { editor: AiModelEditor }) {
  const { config, update } = useTtsConfig(editor);
  const provider = ttsProvider(editor.values.typeConfigText);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {provider === 'volcengine-v1' ? (
        <FormField label="Cluster" hint="火山 v1 集群名">
          <Input
            value={String(config.cluster ?? '')}
            onChange={(event) => update({ cluster: event.target.value })}
          />
        </FormField>
      ) : null}
      {provider === 'azure' ? (
        <FormField label="Azure API 版本">
          <Input
            value={String(config.apiVersion ?? '')}
            onChange={(event) => update({ apiVersion: event.target.value })}
          />
        </FormField>
      ) : null}
      {provider === 'volcengine-v3' ? (
        <>
          <FormField label="鉴权模式">
            <NativeSelect
              value={String(config.authMode ?? 'new-console')}
              onChange={(event) => update({ authMode: event.target.value })}
            >
              {TTS_AUTH_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="Resource ID">
            <Input
              value={String(config.resourceId ?? '')}
              onChange={(event) => update({ resourceId: event.target.value })}
            />
          </FormField>
          <FormField label="请求协议">
            <NativeSelect
              value={String(config.protocol ?? 'http-chunked')}
              onChange={(event) => update({ protocol: event.target.value })}
            >
              {TTS_PROTOCOLS.map((protocol) => (
                <option key={protocol} value={protocol}>
                  {protocol}
                </option>
              ))}
            </NativeSelect>
          </FormField>
        </>
      ) : null}
    </div>
  );
}

export function TtsConfigFields({ editor }: { editor: AiModelEditor }) {
  return (
    <div className="flex flex-col gap-3 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div>
        <div className="text-label font-medium text-text-soft">TTS 供应商专属配置</div>
        <p className="mt-0.5 text-meta text-muted">
          这些字段写入 typeConfig；供应商枚举与格式由后端校验。
        </p>
      </div>
      <TtsProviderFields editor={editor} />
      <TtsAdvancedFields editor={editor} />
    </div>
  );
}
