import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { RadioTower } from 'lucide-react';
import type { JsonObject } from '@/lib/api-types';
import { ApiError } from '@/lib/errors';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { IconPod } from '@/components/common/icon-pod';
import { useDirtyGuard, type DirtyGuard } from '@/hooks/use-dirty-guard';
import { stashOneTimeLink } from '@/components/subscription-editor/one-time-link-store';
import {
  ResourceEditorHeader,
  type ResourceEditorSaveState,
} from '@/pages/resources/shell/resource-editor-header';
import { ResourceEditorShell } from '@/pages/resources/shell/resource-editor-shell';
import {
  ResourceEditorErrorState,
  EditorErrorBackLink,
} from '@/pages/resources/shell/resource-editor-state';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { useEditorBack } from '@/app/use-editor-back';
import { useEditorSection } from '@/pages/resources/shell/use-editor-section';
import {
  asSubscriptionSummary,
  type SubscriptionSummary,
} from '@/pages/aggregates/subscription-model';
import {
  useSubscriptionEditor,
  type SubscriptionEditorState,
} from '@/components/subscription-editor/use-subscription-editor';
import { SubscriptionEditorDialogs } from '@/components/subscription-editor/subscription-editor-dialogs';
import {
  SubscriptionEditorBadges,
  SubscriptionEditorStatus,
} from '@/components/subscription-editor/subscription-editor-view';
import {
  subscriptionEditorSummary,
  subscriptionMessages,
  subscriptionSaveState,
  subscriptionSections,
} from '@/components/subscription-editor/subscription-editor-model';

const SUBSCRIPTION_SECTIONS = ['basic', 'source', 'advanced'] as const;

function invalidName(name: string): boolean {
  return !name.trim() || name.includes('/') || name.length > 128;
}

function DetailErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const notFound = error instanceof ApiError && error.status === 404;
  return (
    <ResourceEditorErrorState
      title={notFound ? '代理订阅不存在' : '代理订阅加载失败'}
      error={error}
      onRetry={onRetry}
      retryLabel={notFound ? '返回代理订阅' : '重试'}
      back={<EditorErrorBackLink fallback="/subscriptions" label="返回代理订阅" />}
    />
  );
}

function SubscriptionPageHeader({
  editor,
  isNew,
  enabled,
  saveState,
}: {
  editor: ReturnType<typeof useSubscriptionEditor>;
  isNew: boolean;
  enabled: boolean;
  saveState: ResourceEditorSaveState;
}) {
  const { form } = editor.state;
  const back = useEditorBack('/subscriptions');
  return (
    <ResourceEditorHeader
      backTo="/subscriptions"
      backLabel="返回代理订阅"
      onBack={(event) => {
        if (!shouldInterceptBackClick(event)) return;
        event.preventDefault();
        back.go();
      }}
      title={isNew ? '新建代理订阅' : '编辑代理订阅'}
      titleTestId="subscription-editor-title"
      titleIcon={<IconPod kind="substore" size={40} icon={RadioTower} />}
      badges={<SubscriptionEditorBadges source={form.source} />}
      status={<SubscriptionEditorStatus enabled={enabled} />}
      saveState={saveState}
      summary={subscriptionEditorSummary(editor)}
      save={{
        onClick: editor.save,
        disabled: !isNew && !editor.state.dirty,
        loading: editor.saving,
        label: isNew ? '创建订阅' : '保存订阅',
        testId: 'action-save-subscription',
      }}
      more={
        <Button
          variant="secondary"
          size="sm"
          disabled={editor.saving}
          onClick={editor.requestClose}
          data-testid="action-cancel-subscription"
        >
          取消
        </Button>
      }
    />
  );
}

function LeaveDialogs({ guard, oneTimeLink }: { guard: DirtyGuard; oneTimeLink: string }) {
  if (oneTimeLink && guard.open) {
    return (
      <ConfirmDialog
        open
        onOpenChange={(open) => (!open ? guard.stay() : undefined)}
        title="一次性链接尚未复制，确定离开？"
        description="离开后链接会从内存清除，无法再次查看；未保存的修改也会丢失。"
        tone="danger"
        cancelLabel="留下"
        confirmLabel="离开"
        onConfirm={guard.discard}
      />
    );
  }
  return <DirtyGuardDialog open={guard.open} onStay={guard.stay} onDiscard={guard.discard} />;
}

function useLeaveToListOnSave(leaveSignal: boolean, dirty: boolean, backToList: () => void): void {
  useEffect(() => {
    if (!leaveSignal || dirty) return;
    backToList();
  }, [leaveSignal, dirty, backToList]);
}

function subscriptionErrorView(
  editor: ReturnType<typeof useSubscriptionEditor>,
  summary: SubscriptionSummary | null,
  backToList: () => void,
) {
  if (!summary || !editor.error) return null;
  const notFound = editor.error instanceof ApiError && editor.error.status === 404;
  return (
    <DetailErrorState
      error={editor.error}
      onRetry={notFound ? backToList : () => void editor.refetch()}
    />
  );
}

/** 新建返回一次性链接时记录目标编辑名称；保存回调由订阅编辑器调用。 */
function useCreatedSubscriptionNavigation(summary: SubscriptionSummary | null) {
  const [pendingEditName, setPendingEditName] = useState<string | null>(null);
  const onSaved = (detail: JsonObject, oneTimeLink: string) => {
    if (summary || !oneTimeLink) return;
    const name = String(detail.name ?? '').trim();
    if (name) setPendingEditName(name);
  };
  const clearPendingEdit = useCallback(() => setPendingEditName(null), []);
  return { pendingEditName, onSaved, clearPendingEdit };
}

/** 保存后把 /subscriptions/new 收敛为 /subscriptions/:name（replace），刷新后仍是编辑态。 */
function useCreatedSubscriptionEditPath(
  pendingEditName: string | null,
  oneTimeLink: string,
  clearPendingEdit: () => void,
) {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (!pendingEditName || !oneTimeLink) return;
    stashOneTimeLink(pendingEditName, oneTimeLink);
    clearPendingEdit();
    navigate(`/subscriptions/${encodeURIComponent(pendingEditName)}`, {
      replace: true,
      state: location.state,
    });
  }, [pendingEditName, oneTimeLink, navigate, location.state, clearPendingEdit]);
}

/** 守卫：未保存修改，或一次性链接尚未复制（新建页保存前的内部跳转除外）。 */
function useSubscriptionScreenGuard(editor: SubscriptionEditorState, isNew: boolean) {
  return useDirtyGuard(
    editor.state.dirty || (Boolean(editor.oneTimeLink) && !editor.oneTimeCopied && !isNew),
  );
}

function SubscriptionEditorScreen({ summary }: { summary: SubscriptionSummary | null }) {
  const [leaveSignal, setLeaveSignal] = useState(false);
  const { pendingEditName, onSaved, clearPendingEdit } = useCreatedSubscriptionNavigation(summary);
  const back = useEditorBack('/subscriptions');
  // 返回/错误态返回：有来路 POP 回来时列表；无来路回订阅列表（返回按钮由 Link 的静态 href 承担）。
  const backToList = back.go;
  // 保存成功离开：仍用 REPLACE，编辑页不留在历史里。
  const navigate = useNavigate();
  const leaveAfterSave = () => navigate('/subscriptions', { replace: true });
  const isNew = summary === null;
  const editor = useSubscriptionEditor(
    true,
    (open) => {
      if (!open) setLeaveSignal(true);
    },
    summary,
    onSaved,
  );
  const [activeSection, changeSection] = useEditorSection(
    SUBSCRIPTION_SECTIONS,
    'basic',
    editor.state.dirty,
  );
  // 新建一次性链接保存后，先把 URL 收成编辑地址；此时尚未复制，守卫不拦这次内部导航。
  const guard = useSubscriptionScreenGuard(editor, isNew);
  useLeaveToListOnSave(leaveSignal, editor.state.dirty, leaveAfterSave);
  useCreatedSubscriptionEditPath(pendingEditName, editor.oneTimeLink, clearPendingEdit);
  const errorView = subscriptionErrorView(editor, summary, backToList);
  if (errorView) return errorView;

  const enabled = (editor.detail ?? summary)?.enabled ?? true;
  return (
    <>
      <ResourceEditorShell
        variant="page"
        testId="page-subscription"
        header={
          <SubscriptionPageHeader
            editor={editor}
            isNew={isNew}
            enabled={enabled}
            saveState={subscriptionSaveState(editor.saving, editor.state.dirty, isNew)}
          />
        }
        messages={subscriptionMessages(editor)}
        navLabel="订阅编辑分区"
        sections={subscriptionSections(editor, 'page')}
        activeSection={activeSection}
        onSectionChange={changeSection}
      />
      <SubscriptionEditorDialogs
        editor={editor}
        onOpenChange={(open) => {
          if (!open) setLeaveSignal(true);
        }}
      />
      <LeaveDialogs guard={guard} oneTimeLink={editor.oneTimeLink} />
    </>
  );
}

/**
 * 代理订阅编辑/新建独立页（2026-11-28 用户反馈：与其他资源编辑器一致，不再用 Sheet）。
 * `/subscriptions/new` 为空表单；`/subscriptions/:name` 用路由名称加载详情。
 */
export default function SubscriptionEditorPage() {
  const { name } = useParams<{ name?: string }>();
  const navigate = useNavigate();
  const valid = name === undefined || !invalidName(name);
  const summary = useMemo<SubscriptionSummary | null>(
    () => (name && valid ? asSubscriptionSummary({ name } as JsonObject) : null),
    [name, valid],
  );
  if (name !== undefined && !valid) {
    return (
      <ResourceEditorErrorState
        title="订阅链接无效"
        message="请从代理订阅列表重新进入。"
        onRetry={() => navigate('/subscriptions', { replace: true })}
        retryLabel="返回代理订阅"
        back={<EditorErrorBackLink fallback="/subscriptions" label="返回代理订阅" />}
      />
    );
  }
  return <SubscriptionEditorScreen summary={summary} />;
}
