import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import type { McpProfile } from '@/lib/api-types';
import { isBuiltinEndpoint } from './endpoint';
import { TokenScopeField } from './token-scope-field';
import type { ToolEntry } from './tools-model';
import {
  TOKEN_EXPIRY_OPTIONS,
  TOKEN_RATE_MAX,
  TOKEN_RATE_MIN,
  type ExpiryMode,
  type TokenCreateValues,
} from './token-model';
import type { McpEndpointRef } from './types';

interface TokenFieldsProps {
  values: TokenCreateValues;
  errors: Record<string, string>;
  profiles: McpProfile[];
  endpoint: McpEndpointRef;
  tools: ToolEntry[];
  toolsLoading: boolean;
  toolsError: unknown;
  onRetryTools: () => void;
  patch: (next: Partial<TokenCreateValues>) => void;
}

function ProfileOptions({
  builtin,
  profiles,
  value,
  onChange,
}: {
  builtin: boolean;
  profiles: McpProfile[];
  value: string;
  onChange: (value: string) => void;
}) {
  if (!builtin) {
    return (
      <NativeSelect
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Token Profile"
      >
        {profiles.map((profile) => (
          <option key={profile.key} value={profile.key}>
            {profile.name} · {profile.toolCount} 个工具
          </option>
        ))}
      </NativeSelect>
    );
  }
  return (
    <div role="radiogroup" aria-label="Token Profile" className="grid gap-2 sm:grid-cols-2">
      {profiles.map((profile) => (
        <label
          key={profile.key}
          className="flex cursor-pointer items-start gap-2 rounded-sm border border-border bg-surface-sunken p-2.5 has-[:checked]:border-accent has-[:checked]:bg-accent-soft"
        >
          <input
            type="radio"
            name="mcp-token-profile"
            aria-labelledby={`mcp-token-profile-label-${profile.key}`}
            className="mt-1"
            value={profile.key}
            checked={value === profile.key}
            onChange={() => onChange(profile.key)}
          />
          <span className="min-w-0" id={`mcp-token-profile-label-${profile.key}`}>
            <span className="block text-label font-medium text-text">{profile.name}</span>
            <span className="block text-meta text-muted">{profile.description}</span>
            <span className="block text-meta text-dim">{profile.toolCount} 个工具</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function TokenNameField(props: TokenFieldsProps) {
  return (
    <FormField
      label="名称"
      required
      error={props.errors.name}
      counter={`${props.values.name.length}/64`}
    >
      <Input
        value={props.values.name}
        maxLength={64}
        placeholder="例如：Claude Code"
        onChange={(event) => props.patch({ name: event.target.value })}
      />
    </FormField>
  );
}

function TokenRateField(props: TokenFieldsProps) {
  return (
    <FormField
      label="每分钟限流"
      required
      error={props.errors.rateLimit}
      hint={`${TOKEN_RATE_MIN}–${TOKEN_RATE_MAX}，默认 60`}
    >
      <Input
        type="number"
        min={TOKEN_RATE_MIN}
        max={TOKEN_RATE_MAX}
        value={props.values.rateLimit}
        onChange={(event) => props.patch({ rateLimit: Number(event.target.value) })}
      />
    </FormField>
  );
}

function TokenBasicFields(props: TokenFieldsProps) {
  const builtin = isBuiltinEndpoint(props.endpoint);
  return (
    <>
      <TokenNameField {...props} />
      {builtin ? (
        <>
          <FormField label="Profile" error={props.errors.profile}>
            <ProfileOptions
              builtin
              profiles={props.profiles}
              value={props.values.profile}
              onChange={(profile) => props.patch({ profile })}
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Scope" hint="当前版本只读，固定为 read；写操作仍走网页确认。">
              <Input value="read" readOnly aria-readonly disabled />
            </FormField>
            <TokenRateField {...props} />
          </div>
        </>
      ) : (
        <>
          <TokenScopeField
            values={props.values}
            errors={props.errors}
            tools={props.tools}
            loading={props.toolsLoading}
            error={props.toolsError}
            onRetry={props.onRetryTools}
            patch={props.patch}
          />
          <TokenRateField {...props} />
        </>
      )}
    </>
  );
}

function TokenExpiryField(props: TokenFieldsProps) {
  return (
    <FormField label="有效期" error={props.errors.customDays}>
      <div role="radiogroup" aria-label="有效期" className="flex flex-wrap gap-1.5">
        {TOKEN_EXPIRY_OPTIONS.map((option) => (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant={props.values.expiryMode === option.value ? 'primary' : 'secondary'}
            aria-pressed={props.values.expiryMode === option.value}
            onClick={() => props.patch({ expiryMode: option.value as ExpiryMode })}
          >
            {option.label}
          </Button>
        ))}
      </div>
      {props.values.expiryMode === 'custom' ? (
        <Input
          className="mt-2"
          type="number"
          min={1}
          max={3650}
          value={props.values.customDays}
          aria-label="自定义有效期天数"
          onChange={(event) => props.patch({ customDays: Number(event.target.value) })}
        />
      ) : null}
      {props.values.expiryMode === 'permanent' ? (
        <p className="mt-1 text-meta text-warn">
          永久 Token 不会自动过期；泄露后必须手动轮换或撤销。
        </p>
      ) : null}
    </FormField>
  );
}

export function TokenCreateFields(props: TokenFieldsProps) {
  return (
    <>
      <TokenBasicFields {...props} />
      <TokenExpiryField {...props} />
    </>
  );
}
