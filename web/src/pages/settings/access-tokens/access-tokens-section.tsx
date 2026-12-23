import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import { SectionPanel } from '@/components/common/section-panel';
import { Button } from '@/components/ui/button';
import type { PatTokenView } from '@/lib/contracts/generated';
import { toast } from '@/lib/toast';
import { errorMessage } from '@/lib/errors';
import { AccessTokenCreateDialog } from './access-token-create-dialog';
import { AccessTokenList } from './access-token-list';
import { AccessTokenSecretDialog } from './access-token-secret-dialog';
import {
  ACCESS_TOKEN_MAX,
  ACCESS_TOKEN_LIMIT_TEXT,
  activeCountOf,
  purgeDescription,
  purgeErrorMessage,
  revokeDescription,
  revokeErrorMessage,
} from './access-token-model';
import {
  useAccessTokens,
  usePurgeAccessToken,
  useRevokeAccessToken,
  type AccessTokenSecretState,
} from './use-access-tokens';

const PANEL_INTRO = [
  '脚本、CLI、CI 用请求头 Authorization: Bearer pat_… 调用管理 API。',
  '只读仅查询；读写可改配置；令牌与账号安全只能用浏览器登录。',
  '完整令牌只显示一次；浏览器登录不受影响。',
];

function LimitNotice({ reached }: { reached: boolean }) {
  if (!reached) return null;
  return <p className="text-meta text-warn">{ACCESS_TOKEN_LIMIT_TEXT}</p>;
}

function PanelIntro() {
  return (
    <div className="flex flex-col gap-1 text-meta text-muted">
      {PANEL_INTRO.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

function AccessTokenPanelBody({
  query,
  onRetry,
  revokingId,
  onRevoke,
  purgingId,
  onPurge,
}: {
  query: ReturnType<typeof useAccessTokens>;
  onRetry: () => void;
  revokingId: number | null;
  onRevoke: (item: PatTokenView) => void;
  purgingId: number | null;
  onPurge: (item: PatTokenView) => void;
}) {
  if (query.isPending) return <LoadingState variant="table" rows={4} label="正在读取访问令牌" />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        compact
        title="访问令牌读取失败"
        message={errorMessage(query.error)}
        onRetry={onRetry}
      />
    );
  }
  const items = query.data?.data ?? [];
  if (items.length === 0) {
    return (
      <EmptyState
        compact
        icon={<KeyRound aria-hidden />}
        title="没有访问令牌"
        description="脚本、CLI、CI 用令牌调用管理 API。用「创建令牌」新建第一枚。"
      />
    );
  }
  return (
    <AccessTokenList
      items={items}
      revokingId={revokingId}
      onRevoke={onRevoke}
      purgingId={purgingId}
      onPurge={onPurge}
    />
  );
}

function useFocusAfterRevoke(
  items: PatTokenView[] | undefined,
  createRef: React.RefObject<HTMLButtonElement | null>,
) {
  const [pendingFocus, setPendingFocus] = useState<number | null>(null);
  useEffect(() => {
    if (pendingFocus === null) return;
    const element = document.getElementById(`access-token-row-${pendingFocus}`);
    if (element) {
      element.focus();
      setPendingFocus(null);
    } else if (items) {
      // 行已不存在（如删除最后一枚）：焦点兜底到「创建令牌」按钮，避免丢失。
      createRef.current?.focus();
      setPendingFocus(null);
    }
  }, [pendingFocus, items, createRef]);
  return setPendingFocus;
}

/** 删除后焦点落到相邻行：优先下一行，其次上一行；无剩余行返回 null。 */
function adjacentIdOf(items: PatTokenView[] | undefined, id: number): number | null {
  if (!items) return null;
  const index = items.findIndex((row) => row.id === id);
  if (index < 0) return null;
  return items[index + 1]?.id ?? items[index - 1]?.id ?? null;
}

/** 吊销流程：确认后成功提示、关弹窗、焦点回原行；404 时刷新列表。 */
function useRevokeFlow(query: ReturnType<typeof useAccessTokens>, focusRow: (id: number) => void) {
  const [revokeTarget, setRevokeTarget] = useState<PatTokenView | null>(null);
  const revoke = useRevokeAccessToken();
  const openRevoke = (item: PatTokenView) => {
    revoke.reset();
    setRevokeTarget(item);
  };
  const confirmRevoke = () => {
    if (!revokeTarget) return;
    const id = revokeTarget.id;
    revoke.mutate(id, {
      onSuccess: () => {
        toast.success('吊销成功');
        setRevokeTarget(null);
        focusRow(id);
      },
      onError: () => {
        if ((revoke.error as { status?: number } | null)?.status === 404) void query.refetch();
      },
    });
  };
  return {
    revokeTarget,
    setRevokeTarget,
    revoke,
    revokingId: revoke.isPending ? Number(revoke.variables) : null,
    openRevoke,
    confirmRevoke,
  };
}

/** 删除流程：确认后成功提示、关弹窗、焦点落相邻行；404/409 时刷新列表（弹窗保留可重试）。 */
function usePurgeFlow(
  query: ReturnType<typeof useAccessTokens>,
  items: PatTokenView[] | undefined,
  focusRow: (id: number) => void,
) {
  const [purgeTarget, setPurgeTarget] = useState<PatTokenView | null>(null);
  const purge = usePurgeAccessToken();
  const openPurge = (item: PatTokenView) => {
    purge.reset();
    setPurgeTarget(item);
  };
  const confirmPurge = () => {
    if (!purgeTarget) return;
    const id = purgeTarget.id;
    purge.mutate(id, {
      onSuccess: () => {
        toast.success('删除成功');
        setPurgeTarget(null);
        focusRow(adjacentIdOf(items, id) ?? id);
      },
      onError: (error) => {
        const status = (error as { status?: number } | null)?.status;
        if (status === 404 || status === 409) void query.refetch();
      },
    });
  };
  return {
    purgeTarget,
    setPurgeTarget,
    purge,
    purgingId: purge.isPending ? Number(purge.variables) : null,
    openPurge,
    confirmPurge,
  };
}

function useAccessTokenPanel() {
  const query = useAccessTokens();
  const items = query.data?.data;
  const activeCount = items ? activeCountOf(items) : 0;
  const reachedLimit = Boolean(items) && activeCount >= ACCESS_TOKEN_MAX;
  const [createOpen, setCreateOpen] = useState(false);
  const [secret, setSecret] = useState<AccessTokenSecretState | null>(null);
  const createRef = useRef<HTMLButtonElement | null>(null);
  const focusRow = useFocusAfterRevoke(items, createRef);
  const closeSecret = () => {
    setSecret(null);
    createRef.current?.focus();
  };
  const revokeFlow = useRevokeFlow(query, focusRow);
  const purgeFlow = usePurgeFlow(query, items, focusRow);
  return {
    query,
    activeCount,
    reachedLimit,
    createOpen,
    setCreateOpen,
    secret,
    setSecret,
    createRef,
    closeSecret,
    ...revokeFlow,
    ...purgeFlow,
  };
}

type PanelState = ReturnType<typeof useAccessTokenPanel>;

function AccessTokenDialogs({ state }: { state: PanelState }) {
  const {
    secret,
    setSecret,
    createOpen,
    setCreateOpen,
    revokeTarget,
    setRevokeTarget,
    purgeTarget,
    setPurgeTarget,
  } = state;
  return (
    <>
      <AccessTokenCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={setSecret}
      />
      <AccessTokenSecretDialog
        secret={
          secret
            ? { token: secret.token, name: secret.item.name, permission: secret.item.permission }
            : null
        }
        onClose={state.closeSecret}
      />
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !state.revoke.isPending) setRevokeTarget(null);
        }}
        title="吊销访问令牌？"
        description={revokeTarget ? revokeDescription(revokeTarget) : ''}
        cancelLabel="取消"
        confirmLabel="吊销令牌"
        tone="danger"
        loading={state.revoke.isPending}
        error={state.revoke.error ? revokeErrorMessage(state.revoke.error) : null}
        onConfirm={state.confirmRevoke}
      />
      <ConfirmDialog
        open={purgeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !state.purge.isPending) setPurgeTarget(null);
        }}
        title="删除访问令牌？"
        description={purgeTarget ? purgeDescription(purgeTarget) : ''}
        cancelLabel="取消"
        confirmLabel="删除令牌"
        tone="danger"
        loading={state.purge.isPending}
        error={state.purge.error ? purgeErrorMessage(state.purge.error) : null}
        onConfirm={state.confirmPurge}
      />
    </>
  );
}

export function AccessTokensSection() {
  const state = useAccessTokenPanel();
  const { query, activeCount, reachedLimit, createRef, setCreateOpen, revokingId, purgingId } =
    state;
  return (
    <div data-testid="section-access-tokens" className="flex flex-col gap-4">
      <SectionPanel
        title="访问令牌"
        meta={`未吊销 ${activeCount}/${ACCESS_TOKEN_MAX}`}
        actions={
          <Button
            ref={createRef}
            type="button"
            variant="primary"
            size="sm"
            disabled={reachedLimit}
            onClick={() => setCreateOpen(true)}
            data-testid="action-create-access-token"
          >
            创建令牌
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <PanelIntro />
          <LimitNotice reached={reachedLimit} />
          <AccessTokenPanelBody
            query={query}
            onRetry={() => void query.refetch()}
            revokingId={revokingId}
            onRevoke={state.openRevoke}
            purgingId={purgingId}
            onPurge={state.openPurge}
          />
        </div>
      </SectionPanel>
      <AccessTokenDialogs state={state} />
    </div>
  );
}
