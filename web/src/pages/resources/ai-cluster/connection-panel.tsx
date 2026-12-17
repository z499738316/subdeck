/*
 * 基础信息 · 上游连接：一个集群共用一个上游连接（接口地址/鉴权/状态）。
 * 密钥在统一密钥面板；连接测试在模型卡片；协议仅内部推导，不再展示。
 * TTS 资源级配置在下方 TTS 面板；非 TTS 旧 typeConfig 由后端保留，UI 不读不写。
 */
import { Controller } from 'react-hook-form';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { FormField } from '@/components/common/form-field';
import { SectionPanel } from '@/components/common/section-panel';
import { StatusLamp } from '@/components/common/status-lamp';
import { ttsBaseUrlRule } from '../ai-model/tts-config';
import { ThinkingPolicyField } from './thinking-policy-field';
import type { ClusterEditor } from './use-cluster-editor';
import { clusterConnectionView, clusterKeyLabel, clusterMissingReasons } from './connection-status';

const AUTH_OPTIONS = [
  { value: 'auto', label: '自动鉴权', hint: '按端点协议发送鉴权头' },
  { value: 'none', label: '上游不需要鉴权', hint: '不发送任何鉴权头' },
] as const;

function StatusRow({ editor }: { editor: ClusterEditor }) {
  const connection = clusterConnectionView(editor);
  const { baseUrlMissing, keyMissing } = clusterMissingReasons(editor);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StatusLamp status={connection.status} label={connection.label} />
        <span className="text-meta text-muted">{clusterKeyLabel(editor)}</span>
      </div>
      <p className="text-meta text-muted">保存后可在模型卡片上测试连接。</p>
      {connection.incomplete && (baseUrlMissing || keyMissing) ? (
        <p className="text-meta text-warn">请填写接口地址与密钥，或选择「上游不需要鉴权」。</p>
      ) : null}
    </div>
  );
}

function BaseUrlField({ editor }: { editor: ClusterEditor }) {
  const error = editor.form.formState.errors.baseUrl?.message;
  const rule = ttsBaseUrlRule(editor.values);
  return (
    <FormField label="接口地址" required={rule.required} error={error} hint={rule.hint}>
      <Input
        {...editor.form.register('baseUrl')}
        data-connection-field="baseUrl"
        spellCheck={false}
        placeholder={rule.placeholder}
        className="font-mono text-meta"
      />
    </FormField>
  );
}

function AuthPicker({ editor }: { editor: ClusterEditor }) {
  const error = editor.form.formState.errors.auth?.message;
  return (
    <div data-connection-field="auth" tabIndex={-1} className="min-w-0">
      <FormField label="鉴权方式" error={error}>
        <Controller
          control={editor.form.control}
          name="auth"
          render={({ field }) => (
            <RadioGroup
              value={field.value}
              onValueChange={field.onChange}
              className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
              aria-label="鉴权方式"
            >
              {AUTH_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  htmlFor={`connection-auth-${option.value}`}
                  className="flex cursor-pointer items-start gap-2 rounded-sm border border-border-soft bg-surface-sunken p-2.5"
                >
                  <RadioGroupItem
                    id={`connection-auth-${option.value}`}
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
    </div>
  );
}

function ThinkingPolicyColumn({ editor }: { editor: ClusterEditor }) {
  const error = editor.form.formState.errors.thinkingPolicy?.message;
  return (
    <Controller
      control={editor.form.control}
      name="thinkingPolicy"
      render={({ field }) => (
        <ThinkingPolicyField
          id="connection-thinking-policy"
          value={field.value}
          onChange={field.onChange}
          onBlur={field.onBlur}
          error={error}
          testId="connection-thinking-policy"
          dataField="thinkingPolicy"
        />
      )}
    />
  );
}

export function ConnectionPanel({ editor }: { editor: ClusterEditor }) {
  return (
    <SectionPanel
      title="上游连接"
      meta="一个集群共用一个上游连接"
      data-testid="connection-panel"
      className="min-w-0"
    >
      <div className="flex flex-col gap-4">
        <StatusRow editor={editor} />
        <BaseUrlField editor={editor} />
        <AuthPicker editor={editor} />
        <ThinkingPolicyColumn editor={editor} />
      </div>
    </SectionPanel>
  );
}
