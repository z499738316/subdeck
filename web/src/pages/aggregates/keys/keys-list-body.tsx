/*
 * 访问密钥列表区（02 §2.3.2/§3.1）：条件提示 + 加载/错误/空/列表。
 * 从 aggregate-keys-panel 拆出以维持单文件规模；操作仍由面板控制器提供。
 */
import type { AggregateKeyView } from '@/lib/contracts/generated';
import type { AggregateKind } from '@/pages/aggregates/aggregate-types';
import { errorMessage } from '@/lib/errors';
import { Alert } from '../ui-bits';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { KEY_MAX_COUNT, firstEnabledKeyId } from './keys-model';
import { KeyRow } from './key-row';
import type { AggregateKeysData } from './use-aggregate-keys';
import type { AggregateKeysPanelController } from './use-aggregate-keys-panel';

export function KeysHints({
  data,
  keys,
  isAi,
  usable,
  limitReached,
}: {
  data: AggregateKeysData | null;
  keys: AggregateKeyView[];
  isAi: boolean;
  usable: boolean;
  limitReached: boolean;
}) {
  const legacyHint = keys.some((item) => item.isLegacy && item.enabled);
  const noEnabled = Boolean(data && data.keyCount > 0 && data.enabledKeyCount === 0);
  return (
    <>
      {legacyHint ? (
        <p data-testid="keys-legacy-hint" className="text-meta text-dim">
          旧链接继续可用；建议新建并切换后再停用。
        </p>
      ) : null}
      {noEnabled && usable ? (
        <div data-testid="keys-none-enabled">
          <Alert tone="warn">
            {isAi
              ? '全部密钥停用，公开请求将按鉴权失败返回 401。'
              : '没有启用的密钥，公开链接不可用。'}
          </Alert>
        </div>
      ) : null}
      {limitReached ? (
        <p id="keys-limit-hint" data-testid="keys-limit" className="text-meta text-dim">
          密钥上限 {KEY_MAX_COUNT} 枚（含停用）；删除不用的密钥后再新建。
        </p>
      ) : null}
    </>
  );
}

function KeysEmpty({ kind }: { kind: AggregateKind }) {
  if (kind === 'ai') {
    return (
      <EmptyState
        compact
        testId="keys-empty"
        title="尚未设置密钥，公开链接不可用"
        description="公开请求返回 404；新建并启用密钥后恢复访问。"
      />
    );
  }
  const forced = kind === 'profile';
  return (
    <EmptyState
      compact
      testId="keys-empty"
      title={forced ? '未配置密钥，公开链接不可用' : '未配置密钥，公开链接匿名可读'}
      description={forced ? '新建密钥后链接恢复。' : '需要保护时新建密钥。'}
    />
  );
}

function KeysList({
  panel,
  isAi,
  usable,
  expired,
}: {
  panel: AggregateKeysPanelController;
  isAi: boolean;
  usable: boolean;
  expired: boolean;
}) {
  const { query, mutations, toggle, copy, rotate, remove, forms } = panel;
  if (query.isLoading) {
    return <LoadingState variant="form" rows={3} label="正在加载密钥" />;
  }
  if (query.isError) {
    return <ErrorState compact message={errorMessage(query.error)} onRetry={query.refetch} />;
  }
  const keys = query.data?.keys ?? [];
  if (!keys.length) return <KeysEmpty kind={panel.aggregate.kind} />;
  const firstEnabled = firstEnabledKeyId(keys);
  return (
    <ul
      aria-label="访问密钥列表"
      aria-busy={mutations.creating || undefined}
      data-testid="keys-list"
      className="flex min-w-0 flex-col gap-2"
    >
      {keys.map((keyView) => (
        <KeyRow
          key={keyView.id}
          keyView={keyView}
          isAi={isAi}
          isCardDefault={keyView.enabled && firstEnabled === keyView.id}
          pending={mutations.isKeyPending(keyView.id)}
          aggregateEnabled={usable}
          aggregateExpired={expired}
          onToggle={(key, enabled) => toggle.requestToggle(key, enabled)}
          onCopyLink={(key) => copy.requestCopy(key)}
          onEdit={(key) => forms.openEdit(key)}
          onRotate={(key) => rotate.requestRotate(key)}
          onDelete={(key) => remove.requestDelete(key)}
        />
      ))}
    </ul>
  );
}

export function KeysListBody({
  panel,
  data,
  isAi,
  usable,
  expired,
  limitReached,
}: {
  panel: AggregateKeysPanelController;
  data: AggregateKeysData | null;
  isAi: boolean;
  usable: boolean;
  expired: boolean;
  limitReached: boolean;
}) {
  const keys = data?.keys ?? [];
  return (
    <>
      <KeysHints data={data} keys={keys} isAi={isAi} usable={usable} limitReached={limitReached} />
      <KeysList panel={panel} isAi={isAi} usable={usable} expired={expired} />
    </>
  );
}
