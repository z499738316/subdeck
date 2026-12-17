import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { FormField } from '@/components/common/form-field';
import { Input, NativeSelect } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  PROFILE_SETTING_FIELDS,
  profileFinalOptions,
  profilePath,
  type ProfileConfig,
} from './profile-model';
import { AggregateKeysPanel } from './keys/aggregate-keys-panel';
import { Alert, InlineNote } from './ui-bits';

function ProfileAccessKeysSection({ aggregate }: { aggregate: Aggregate }) {
  return (
    <section data-testid="profile-access-keys" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label font-semibold text-text">访问密钥</h3>
        <span className="text-meta text-success">整包配置必须启用</span>
      </div>
      <InlineNote>密钥操作立即生效，不随整包保存。</InlineNote>
      <AggregateKeysPanel aggregate={aggregate} mode="inline" />
    </section>
  );
}

function profilePublishToggle({
  enabled,
  onEnabled,
}: {
  enabled: boolean;
  onEnabled: (value: boolean) => void;
}) {
  return (
    <label
      htmlFor="profile-publish-enabled"
      className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
    >
      <span>
        发布到公开链接
        <span className="block text-meta text-muted">关闭后链接返回 404，配置与密钥保留。</span>
      </span>
      <Switch
        id="profile-publish-enabled"
        checked={enabled}
        aria-label="发布整包配置"
        onCheckedChange={(value) => onEnabled(value === true)}
      />
    </label>
  );
}

export function ProfileBaseSection({
  aggregate,
  name,
  enabled,
  onName,
  onEnabled,
}: {
  aggregate: Aggregate;
  name: string;
  enabled: boolean;
  onName: (value: string) => void;
  onEnabled: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          label="名称"
          htmlFor="profile-name"
          required
          counter={`${Array.from(name).length}/80`}
        >
          <Input
            id="profile-name"
            value={name}
            maxLength={80}
            onChange={(event) => onName(event.target.value)}
          />
        </FormField>
        <FormField
          label="公开路径"
          htmlFor="profile-path"
          hint="公开路径创建后固定，不可修改；一次性全量迁移会重新生成，旧链接失效。"
        >
          <Input
            id="profile-path"
            value={profilePath(aggregate)}
            placeholder="暂无公开路径"
            readOnly
            className="font-mono"
          />
        </FormField>
      </div>
      <ProfileAccessKeysSection aggregate={aggregate} />
      {profilePublishToggle({ enabled, onEnabled })}
      <Alert tone="info" title="默认模板">
        PROXY / AUTO / DIRECT / REJECT，最终规则默认 MATCH,PROXY。删除策略组前先处理成员引用。
      </Alert>
    </div>
  );
}

function profileSettingField(
  field: (typeof PROFILE_SETTING_FIELDS)[number],
  config: ProfileConfig,
  patch: (key: string, value: number | boolean | string) => void,
) {
  const value = config.settings[field.key];
  if (field.kind === 'bool') {
    return (
      <label
        key={field.key}
        className="flex min-h-10 items-center justify-between gap-3 rounded-sm border border-border-soft bg-surface px-3 text-body"
      >
        <span>{field.label}</span>
        <Switch
          checked={value === true}
          aria-label={field.label}
          onCheckedChange={(checked) => patch(field.key, checked === true)}
        />
      </label>
    );
  }
  if (field.kind === 'enum') {
    return (
      <FormField key={field.key} label={field.label} htmlFor={`profile-setting-${field.key}`}>
        <NativeSelect
          id={`profile-setting-${field.key}`}
          value={String(value)}
          onChange={(event) => patch(field.key, event.target.value)}
        >
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
    );
  }
  return (
    <FormField
      key={field.key}
      label={field.label}
      htmlFor={`profile-setting-${field.key}`}
      hint={field.hint}
    >
      <Input
        id={`profile-setting-${field.key}`}
        type="number"
        min={1}
        max={65535}
        value={Number(value) || 0}
        onChange={(event) => patch(field.key, Number(event.target.value))}
      />
    </FormField>
  );
}

export function ProfileSettingsSection({
  config,
  onChange,
}: {
  config: ProfileConfig;
  onChange: (settings: ProfileConfig['settings']) => void;
}) {
  const patch = (key: string, value: number | boolean | string) =>
    onChange({ ...config.settings, [key]: value });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {PROFILE_SETTING_FIELDS.map((field) => profileSettingField(field, config, patch))}
    </div>
  );
}

export function ProfileFinalSection({
  config,
  onChange,
}: {
  config: ProfileConfig;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex max-w-[520px] flex-col gap-3">
      <FormField
        label="最终规则"
        htmlFor="profile-final"
        hint="生成 MATCH,<策略>；默认 PROXY，可改为 DIRECT、REJECT 或已存在的策略组。"
      >
        <NativeSelect
          id="profile-final"
          value={config.final}
          onChange={(event) => onChange(event.target.value)}
        >
          {profileFinalOptions(config).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      <InlineNote>
        当前将生成 <code>MATCH,{config.final}</code>。
      </InlineNote>
    </div>
  );
}
