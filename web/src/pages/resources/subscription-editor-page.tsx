import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { RadioTower } from 'lucide-react';
import { isSubscriptionEngineUnavailableError } from '@/lib/aggregate-error-copy';
import { ApiError } from '@/lib/errors';
import { Button } from '@/components/ui/button';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { IconPod } from '@/components/common/icon-pod';
import { useDirtyGuard, type DirtyGuard } from '@/hooks/use-dirty-guard';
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
  useSubscriptionErrorFocus,
} from '@/components/subscription-editor/subscription-editor-model';

const SUBSCRIPTION_SECTIONS = ['basic', 'source', 'advanced'] as const;

/** 订阅 ID 是 `sub_` 前缀的不透明标识；非法值直接回列表。 */
function invalidId(id: string): boolean {
  return !id.trim() || id.includes('/') || id.length > 128;
}

function DetailErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const notFound = error instanceof ApiError && error.status === 404;
  const engineUnavailable = isSubscriptionEngineUnavailableError(error);
  return (
    <ResourceEditorErrorState
      title={
        notFound ? '代理订阅不存在' : engineUnavailable ? '订阅引擎不可用' : '代理订阅加载失败'
      }
      message={engineUnavailable ? '暂时无法读取订阅详情；启停与删除仍可在列表操作。' : undefined}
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
      badges={<SubscriptionEditorBadges kind={form.sourceKind} mergeSources={form.mergeSources} />}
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

function LeaveDialogs({ guard }: { guard: DirtyGuard }) {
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

/** 新建保存后记录服务端返回的 ID，供 replace 到编辑地址。 */
function useCreatedSubscriptionNavigation(summary: SubscriptionSummary | null) {
  const [pendingEditId, setPendingEditId] = useState<string | null>(null);
  const onSaved = (saved: SubscriptionSummary) => {
    if (summary || !saved.id) return;
    setPendingEditId(saved.id);
  };
  const clearPendingEdit = useCallback(() => setPendingEditId(null), []);
  return { pendingEditId, onSaved, clearPendingEdit };
}

/** 保存后把 /subscriptions/new 收敛为 /subscriptions/:id（replace），刷新后仍是编辑态。 */
function useCreatedSubscriptionEditPath(
  pendingEditId: string | null,
  clearPendingEdit: () => void,
) {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    if (!pendingEditId) return;
    clearPendingEdit();
    navigate(`/subscriptions/${encodeURIComponent(pendingEditId)}`, {
      replace: true,
      state: location.state,
    });
  }, [pendingEditId, navigate, location.state, clearPendingEdit]);
}

function useSubscriptionScreenGuard(editor: SubscriptionEditorState) {
  return useDirtyGuard(editor.state.dirty);
}

// 保存成功离开：仍用 REPLACE，编辑页不留在历史里。
function SubscriptionEditorScreen({ summary }: { summary: SubscriptionSummary | null }) {
  const [leaveSignal, setLeaveSignal] = useState(false);
  const { pendingEditId, onSaved, clearPendingEdit } = useCreatedSubscriptionNavigation(summary);
  const back = useEditorBack('/subscriptions');
  // 返回/错误态返回：有来路 POP 回来时列表；无来路回订阅列表（返回按钮由 Link 的静态 href 承担）。
  const backToList = back.go;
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
    !isNew,
  );
  const [activeSection, changeSection] = useEditorSection(
    SUBSCRIPTION_SECTIONS,
    'basic',
    editor.state.dirty,
  );
  useSubscriptionErrorFocus(editor, activeSection, changeSection);
  const guard = useSubscriptionScreenGuard(editor);
  useLeaveToListOnSave(leaveSignal, editor.state.dirty, leaveAfterSave);
  useCreatedSubscriptionEditPath(pendingEditId, clearPendingEdit);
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
      <LeaveDialogs guard={guard} />
    </>
  );
}

/**
 * 代理订阅编辑/新建独立页（2026-11-28 用户反馈：与其他资源编辑器一致，不再用 Sheet）。
 * `/subscriptions/new` 为空表单；`/subscriptions/:id` 用路由 ID 加载详情。
 */
export default function SubscriptionEditorPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const valid = id === undefined || !invalidId(id);
  const summary = useMemo<SubscriptionSummary | null>(
    () => (id && valid ? asSubscriptionSummary({ id }) : null),
    [id, valid],
  );
  if (id !== undefined && !valid) {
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
