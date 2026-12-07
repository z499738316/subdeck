import * as React from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import type { Aggregate, AggregateKind } from '@/pages/aggregates/aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { generateSkAccessToken } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { SecretField } from '@/components/common/secret-field';
import { Button } from '@/components/ui/button';
import { ProtectedCopyConfirm } from '@/components/common/copy-button';
import { Switch } from '@/components/ui/switch';
import { useAggregateLinkCopy } from './use-aggregate-link-copy';
import { Alert, InlineNote } from './ui-bits';

const FORCED_KINDS: AggregateKind[] = ['ai', 'profile'];

function rotatePatch(patch: (next: Partial<AggregateFormState>) => void) {
  patch({ tokenEnabled: true, tokenKind: 'set', tokenValue: generateSkAccessToken() });
}

/** 打开访问密钥：保留正在输入的值/已存密钥，否则自动生成一把，避免保存被空密钥校验拦截。 */
function enableTokenPatch(
  form: AggregateFormState,
  hasStored: boolean,
): Partial<AggregateFormState> {
  if (form.tokenKind === 'set' && form.tokenValue.trim()) {
    return { tokenEnabled: true, tokenKind: 'set' };
  }
  if (hasStored) return { tokenEnabled: true, tokenKind: 'keep', tokenValue: '' };
  return { tokenEnabled: true, tokenKind: 'set', tokenValue: generateSkAccessToken() };
}

function StoredTokenArea({
  form,
  patch,
  forced,
  existing,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  forced: boolean;
  existing: Aggregate;
}) {
  const copy = useAggregateLinkCopy(existing, {
    disabledReason: form.tokenKind === 'set' ? '保存后可用' : undefined,
  });
  return (
    <>
      <SecretField
        mode="stored"
        label="已保存的访问密钥"
        hasValue
        onRotate={() => rotatePatch(patch)}
        onClear={
          forced
            ? undefined
            : () => patch({ tokenEnabled: false, tokenKind: 'clear', tokenValue: '' })
        }
        onCopyLink={copy.requestCopy}
        copyDisabledReason={copy.disabledReason}
        onCopyRetry={copy.error ? copy.retry : undefined}
      />
      <ProtectedCopyConfirm
        open={copy.confirmOpen}
        onOpenChange={copy.setConfirmOpen}
        onConfirm={copy.confirmCopy}
      />
    </>
  );
}

function PendingTokenArea({
  form,
  patch,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
}) {
  const reasonId = React.useId();
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border-soft bg-surface-sunken p-3">
      <SecretField
        mode="new"
        label="访问密钥（待保存）"
        value={form.tokenValue}
        minLength={6}
        onChange={(value) => patch({ tokenKind: 'set', tokenValue: value })}
        hint="保存后写入服务端；页面不会回显已保存密钥。"
      />
      <div className="flex flex-col items-start gap-1">
        <Button variant="secondary" size="sm" disabled aria-describedby={reasonId}>
          <Copy aria-hidden className="size-3.5" />
          复制受保护链接
        </Button>
        <p id={reasonId} className="text-meta text-warn">
          保存后可用
        </p>
        <p className="text-meta text-muted">保存后可复制受保护链接</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={() => rotatePatch(patch)}>
          <RefreshCw aria-hidden className="size-3.5" />
          重新生成
        </Button>
      </div>
    </div>
  );
}

function TokenSecretArea({
  form,
  patch,
  forced,
  hasStored,
  existing,
}: {
  form: AggregateFormState;
  patch: (next: Partial<AggregateFormState>) => void;
  forced: boolean;
  hasStored: boolean;
  existing?: Aggregate | null;
}) {
  if (!forced && !form.tokenEnabled) {
    return <InlineNote>未启用访问密钥，公开链接不鉴权。保存后立即生效。</InlineNote>;
  }
  if (form.tokenKind === 'set') {
    return <PendingTokenArea form={form} patch={patch} />;
  }
  if (hasStored && existing) {
    return <StoredTokenArea form={form} patch={patch} forced={forced} existing={existing} />;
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
  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor="aggregate-token-enabled"
        className="flex min-h-10 items-center justify-between gap-3 text-body text-text"
      >
        <span>
          访问密钥
          <span className="block text-meta text-muted">
            {forced
              ? `${form.kind === 'profile' ? '整包配置' : 'AI 聚合'}必须启用；保存后可轮换。`
              : '启用后公开链接需要追加 ?token=密钥。'}
          </span>
        </span>
        <Switch
          id="aggregate-token-enabled"
          checked={enabled}
          disabled={forced}
          aria-label="启用访问密钥"
          onCheckedChange={(checked) => {
            if (forced) return;
            patch(
              checked
                ? enableTokenPatch(form, hasStored)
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
        existing={existing}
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
