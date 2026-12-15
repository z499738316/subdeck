/*
 * 访问密钥面板（02 §2.3）：卡片弹窗与编辑器内联共用。工具行、条件提示、
 * 加载/错误/空/列表五态，新建/编辑/一次性结果/危险确认子对话框。
 */
import { Plus, RefreshCw } from 'lucide-react';
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import { Alert } from '../ui-bits';
import { Button } from '@/components/ui/button';
import { isExpired } from '../aggregate-expiry-model';
import { KEY_MAX_COUNT } from './keys-model';
import {
  useAggregateKeysPanel,
  type AggregateKeysPanelController,
} from './use-aggregate-keys-panel';
import { KeysListBody } from './keys-list-body';
import { KeyCreateDialog } from './key-create-dialog';
import { KeyEditDialog } from './key-edit-dialog';
import { KeySecretResultDialog } from './key-secret-result';
import { KeyActionConfirmDialog } from './key-action-confirms';
import { KeyLinkDialog } from './key-link-dialog';

type Panel = AggregateKeysPanelController;

function KeysPanelAlert({ aggregate }: { aggregate: Aggregate }) {
  if (!aggregate.enabled) {
    return <Alert tone="warn">聚合停用，公开链接返回 404。</Alert>;
  }
  if (!isExpired(aggregate.expiresAt, Date.now())) return null;
  if (aggregate.kind === 'substore') {
    return <Alert tone="warn">订阅到期，公开链接返回「当前订阅已到期停止」占位节点。</Alert>;
  }
  return <Alert tone="warn">聚合到期，公开链接返回 404。</Alert>;
}

function CreateKeyButton({ panel, limitReached }: { panel: Panel; limitReached: boolean }) {
  const { query, mutations, state } = panel;
  const disabled = query.isLoading || query.isError || limitReached || mutations.creating;
  const reason =
    query.isLoading || query.isError
      ? '加载密钥后可新建'
      : limitReached
        ? `密钥上限 ${KEY_MAX_COUNT} 枚，请先删除不用的密钥`
        : undefined;
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      title={reason}
      aria-describedby={limitReached ? 'keys-limit-hint' : undefined}
      onClick={() => state.setDialog({ mode: 'create' })}
      data-testid="keys-create"
    >
      <Plus aria-hidden className="size-3.5" />
      新建密钥
    </Button>
  );
}

function KeysToolbar({ panel, limitReached }: { panel: Panel; limitReached: boolean }) {
  const query = panel.query;
  const data = query.data;
  const meta = data
    ? `${data.keyCount} 枚 · 启用 ${data.enabledKeyCount} 枚 · 上限 ${data.max}`
    : `上限 ${KEY_MAX_COUNT}`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p data-testid="keys-meta" className="text-meta text-muted">
        {meta}
      </p>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新密钥列表"
          title="刷新"
          loading={query.isFetching}
          disabled={query.isFetching}
          onClick={() => query.refetch()}
          data-testid="keys-refresh"
        >
          <RefreshCw aria-hidden className="size-4" />
        </Button>
        <CreateKeyButton panel={panel} limitReached={limitReached} />
      </div>
    </div>
  );
}

function KeyLinkLayer({ panel }: { panel: Panel }) {
  const { aggregate, mutations, state } = panel;
  return (
    <KeyLinkDialog
      open={Boolean(state.linkTarget)}
      onOpenChange={(open) => (!open ? state.setLinkTarget(null) : undefined)}
      aggregate={aggregate}
      keyView={state.linkTarget}
      onCopy={(input) =>
        state.linkTarget ? mutations.copyKeyLink(state.linkTarget.id, input) : Promise.resolve('')
      }
    />
  );
}

function KeySecretDialog({ panel }: { panel: Panel }) {
  const { aggregate, mutations, state } = panel;
  return (
    <KeySecretResultDialog
      open={Boolean(state.secret)}
      onOpenChange={(open) => (!open ? state.setSecret(null) : undefined)}
      mode={state.secret?.mode ?? 'create'}
      keyId={state.secret?.keyId ?? 0}
      keyName={state.secret?.keyName ?? ''}
      secret={state.secret?.secret ?? ''}
      onCopyLink={mutations.copyKeyLink}
      onRequestLink={
        aggregate.kind === 'substore'
          ? (keyId, keyName) => state.setLinkTarget({ id: keyId, name: keyName })
          : undefined
      }
    />
  );
}

function KeysDialogs({ panel }: { panel: Panel }) {
  const { aggregate, query, mutations, state, toggle, copy, rotate, remove, forms } = panel;
  const keys = query.data?.keys ?? [];
  const editing = state.dialog?.mode === 'edit' ? state.dialog.keyView : null;
  const confirmKey = state.confirm?.keyView ?? null;
  const enabledCount = keys.filter((item) => item.enabled).length;
  const confirmHandler = () => {
    if (state.confirm?.kind === 'copy') void copy.confirmCopy();
    else if (state.confirm?.kind === 'rotate') void rotate.confirmRotate();
    else if (state.confirm?.kind === 'disable') void toggle.confirmDisable();
    else if (state.confirm?.kind === 'delete') void remove.confirmDelete();
  };
  return (
    <>
      <KeyCreateDialog
        open={state.dialog?.mode === 'create'}
        onOpenChange={(open) => (!open ? state.setDialog(null) : undefined)}
        aggregateName={aggregate.name}
        isAi={aggregate.kind === 'ai'}
        names={keys.map((item) => item.name)}
        pending={mutations.creating}
        onCreate={forms.create}
      />
      <KeyEditDialog
        open={Boolean(editing)}
        onOpenChange={(open) => (!open ? state.setDialog(null) : undefined)}
        keyView={editing}
        aggregateName={aggregate.name}
        isAi={aggregate.kind === 'ai'}
        names={keys.map((item) => item.name)}
        pending={mutations.isKeyPending(editing?.id ?? -1)}
        onSave={(input) => (editing ? forms.save(editing, input) : Promise.resolve())}
        onRotate={(key) => rotate.requestRotate(key)}
      />
      <KeySecretDialog panel={panel} />
      <KeyActionConfirmDialog
        action={state.confirm?.kind ?? null}
        keyView={confirmKey}
        kind={aggregate.kind}
        isLastKey={(query.data?.keyCount ?? 0) <= 1}
        isLastEnabled={enabledCount === 1}
        loading={state.confirmPending}
        error={state.confirmError || null}
        onOpenChange={(open) => (!open ? state.setConfirm(null) : undefined)}
        onConfirm={confirmHandler}
      />
      <KeyLinkLayer panel={panel} />
    </>
  );
}

export interface AggregateKeysPanelProps {
  aggregate: Aggregate;
  mode?: 'dialog' | 'inline';
}

export function AggregateKeysPanel({ aggregate, mode = 'dialog' }: AggregateKeysPanelProps) {
  const panel = useAggregateKeysPanel(aggregate);
  const data = panel.query.data;
  const max = data?.max ?? KEY_MAX_COUNT;
  const expired = isExpired(aggregate.expiresAt, Date.now());
  const usable = aggregate.enabled && !expired;
  const limitReached = (data?.keyCount ?? 0) >= max;
  return (
    <div
      data-testid="aggregate-keys-panel"
      data-mode={mode}
      className="flex min-w-0 flex-col gap-3"
    >
      <KeysPanelAlert aggregate={aggregate} />
      <KeysToolbar panel={panel} limitReached={limitReached} />
      <KeysListBody
        panel={panel}
        data={data}
        isAi={aggregate.kind === 'ai'}
        usable={usable}
        expired={expired}
        limitReached={limitReached}
      />
      <KeysDialogs panel={panel} />
    </div>
  );
}
