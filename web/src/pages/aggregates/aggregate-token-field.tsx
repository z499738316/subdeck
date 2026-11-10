import type { Aggregate, AggregateKind } from '@/lib/api-types';
import type { AggregateFormState } from './aggregate-model';
import { generateAccessToken } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { SecretField } from '@/components/common/secret-field';
import { CopyButton } from '@/components/common/copy-button';
import { Switch } from '@/components/ui/switch';
import { Alert, InlineNote } from './ui-bits';

const FORCED_KINDS: AggregateKind[] = ['ai', 'profile'];

function TokenSecretArea({
  form,
  patch,
  forced,
  hasStored,
  rotate,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  forced: boolean;
  hasStored: boolean;
  rotate: () => void;
}) {
  if (!forced && !form.tokenEnabled) {
    return <InlineNote>未启用访问密钥，公开链接不鉴权。保存后立即生效。</InlineNote>;
  }
  if (form.tokenKind === 'set') {
    return (
      <div className="flex flex-col gap-2 rounded-sm border border-border bg-surface-sunken p-3">
        <SecretField
          mode="new"
          label="访问密钥（待保存）"
          value={form.tokenValue}
          minLength={6}
          onChange={(value) => patch({ tokenKind: 'set', tokenValue: value })}
          hint="保存后写入服务端；页面不会回显已保存密钥。"
        />
        <div className="flex flex-wrap gap-2">
          <CopyButton
            value={form.tokenValue}
            label="复制新密钥"
            variant="secondary"
            size="sm"
            disabled={!form.tokenValue}
          />
          <button
            type="button"
            className="text-label text-muted underline-offset-4 hover:text-text hover:underline"
            onClick={rotate}
          >
            重新生成
          </button>
        </div>
      </div>
    );
  }
  if (hasStored) {
    return (
      <SecretField
        mode="stored"
        label="已保存的访问密钥"
        hasValue
        onRotate={rotate}
        onClear={
          forced
            ? undefined
            : () => patch({ tokenEnabled: false, tokenKind: 'clear', tokenValue: '' })
        }
      />
    );
  }
  return (
    <SecretField
      mode="new"
      label={forced ? '访问密钥（留空自动生成）' : '访问密钥'}
      value={form.tokenValue}
      minLength={6}
      onChange={(value) => patch({ tokenKind: value ? 'set' : 'keep', tokenValue: value })}
      hint={forced ? '留空时由服务端生成并写入；保存后不再显示。' : undefined}
    />
  );
}

export function AggregateTokenField({
  form,
  patch,
  existing,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  existing?: Aggregate | null;
}) {
  const forced = FORCED_KINDS.includes(form.kind);
  const hasStored = aggregateHasStoredToken(existing);
  const enabled = forced || form.tokenEnabled;
  const rotate = () => {
    patch({ tokenEnabled: true, tokenKind: 'set', tokenValue: generateAccessToken() });
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-10 items-center justify-between gap-3 text-body text-text">
        <span>
          访问密钥
          <span className="block text-meta text-muted">
            {forced
              ? `${form.kind === 'profile' ? '整包配置' : 'AI 网关'}必须启用；保存后可轮换。`
              : '启用后公开链接需要追加 ?token=密钥。'}
          </span>
        </span>
        <Switch
          checked={enabled}
          disabled={forced}
          aria-label="启用访问密钥"
          onCheckedChange={(checked) => {
            if (forced) return;
            patch(
              checked
                ? { tokenEnabled: true, tokenKind: 'keep' }
                : { tokenEnabled: false, tokenKind: 'clear', tokenValue: '' },
            );
          }}
        />
      </label>
      <TokenSecretArea
        form={form}
        patch={patch}
        forced={forced}
        hasStored={hasStored}
        rotate={rotate}
      />
      {form.tokenKind === 'clear' ? (
        <Alert tone="warn" title="保存后清除访问密钥">
          公开链接将不再受密钥保护；
          {forced ? '该类型会自动生成新密钥。' : '客户端需要改用无密钥地址。'}
        </Alert>
      ) : null}
    </div>
  );
}
