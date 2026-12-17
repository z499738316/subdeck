/*
 * AI 集群编辑器页壳：统一 ResourceEditorShell（页头 + 消息 + 三分区导航）。
 * 保存只在页头；保存错误/冲突在页头下消息区；所有编辑共用同一份 RHF 草稿。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Cpu, Copy, History, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { FormErrorSummary } from '@/components/common/form-error-summary';
import type { LampStatus } from '@/components/common/status-lamp';
import { IconPod } from '@/components/common/icon-pod';
import { StatusChip } from '@/components/common/status-chip';
import { TypeBadge } from '@/components/common/type-badge';
import { Button } from '@/components/ui/button';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { useEditorBack } from '@/app/use-editor-back';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import type { ResourceAi } from '@/lib/contracts/generated';
import { formTypeSummary } from './ai-model/form-models';
import { ttsNeedsProviderReconfig } from './ai-model/tts-reconfig';
import { SaveConflictDialog } from './editor/save-conflict-dialog';
import { BasicTab } from './ai-cluster/basic-tab';
import { MappingTab } from './ai-cluster/mapping-tab';
import { mappingIssues } from './ai-cluster/mapping-actions';
import { ModelCardGrid } from './ai-cluster/model-card-grid';
import { FetchModelsDialog } from './ai-cluster/fetch-models-dialog';
import { ModelTestDialog } from './ai-cluster/model-test-dialog';
import {
  CONNECTION_TONE,
  clusterConnectionView,
  clusterEnabledStats,
  clusterHost,
  clusterKeyLabel,
} from './ai-cluster/connection-status';
import { useClusterEditor, type ClusterEditor } from './ai-cluster/use-cluster-editor';
import {
  ClusterDeleteDialog,
  ClusterLifecycleDialogs,
  ClusterModelDialogs,
} from './ai-cluster/editor-page-dialogs';
import type { ClusterTab } from './ai-cluster/types';
import { ClusterKeyBadge } from './ai-models/ai-cluster-card';
import { ResourceEditorHeader } from './shell/resource-editor-header';
import { ResourceEditorShell, type ResourceEditorSection } from './shell/resource-editor-shell';
import type { ResourceEditorPageProps } from './types';

function basicTabBadge(editor: ClusterEditor) {
  if (!clusterConnectionView(editor).incomplete) return null;
  const needsReconfig = ttsNeedsProviderReconfig(editor.values).needsReconfig;
  return (
    <>
      <span aria-hidden className="size-1.5 rounded-full bg-warn" />
      <span className="sr-only">{needsReconfig ? '需重新配置 provider' : '配置不完整'}</span>
    </>
  );
}
function mappingsTabBadge(editor: ClusterEditor) {
  if (!mappingIssues(editor.values.models ?? []).length) return null;
  return (
    <>
      <span aria-hidden className="size-1.5 rounded-full bg-warn" />
      <span className="sr-only">对外名需要修正</span>
    </>
  );
}
const mappingCount = (editor: ClusterEditor): number =>
  editor.rows.reduce((sum, row) => sum + row.mappingCount, 0);

function saveStateOf(editor: ClusterEditor): { status: LampStatus; label: string } {
  if (editor.saving) return { status: 'busy', label: '正在保存' };
  if (editor.saveError) return { status: 'error', label: '保存失败' };
  if (editor.dirty) return { status: 'warn', label: '有未保存修改' };
  return { status: 'ok', label: '已保存' };
}

function saveButtonTitle(editor: ClusterEditor): string | undefined {
  if (editor.saving) return undefined;
  if (!editor.dirty) return '没有需要保存的修改';
  if (editor.drawer.target) return '请先完成模型编辑';
  if (editor.test.testing) return '测试中，请稍候';
  if (editor.keys.mutating) return '密钥操作进行中，请稍候';
  return undefined;
}

/** 旧页头描述行：host · 模型数（启用数）· 对外名数 · 类型摘要 · 密钥状态。 */
function clusterSummary(editor: ClusterEditor): string {
  const stats = clusterEnabledStats(editor);
  const typeSummary = editor.rows.length ? formTypeSummary(editor.values, 'label') : '未配置类型';
  return [
    clusterHost(editor),
    `${stats.total} 个模型（${stats.enabled} 启用）`,
    `${mappingCount(editor)} 个对外名`,
    typeSummary,
    clusterKeyLabel(editor),
  ].join(' · ');
}

/** 集群名 + 编辑名称铅笔（打开设置 Dialog）。 */
function ClusterTitle({ editor }: { editor: ClusterEditor }) {
  const name = editor.values.name.trim() || '未命名模型';
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 align-middle">
      <span className="truncate" title={name}>
        {name}
      </span>
      <Button
        variant="ghost"
        size="icon-lg"
        aria-label="编辑模型名称与说明"
        data-testid="action-cluster-edit-name"
        onClick={editor.openSettings}
      >
        <Pencil aria-hidden className="size-4" />
      </Button>
    </span>
  );
}

function ClusterMoreMenu({
  onHistory,
  onDuplicate,
  onDelete,
}: {
  onHistory: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label="更多模型操作"
          data-testid="action-cluster-more"
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onHistory}>
          <History aria-hidden className="size-3.5" />
          历史版本
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onDuplicate}>
          <Copy aria-hidden className="size-3.5" />
          创建模型副本
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={onDelete}>
          <Trash2 aria-hidden className="size-3.5" />
          删除模型
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ClusterEnabledSwitch({ editor }: { editor: ClusterEditor }) {
  const savedReconfig = ttsNeedsProviderReconfig(editor.savedResource.ai).needsReconfig;
  const disabled = savedReconfig && !editor.savedResource.enabled;
  return (
    <>
      <span className="text-label text-text-soft max-lg:sr-only">模型启用</span>
      <Switch
        aria-label={disabled ? '模型启用（需先配置 TTS 上游供应商）' : '模型启用'}
        title={disabled ? '需先配置并保存 TTS 上游供应商，再手动启用' : undefined}
        data-testid="cluster-enabled"
        disabled={disabled}
        checked={editor.values.enabled}
        onCheckedChange={(value) => {
          if (disabled) return;
          editor.form.setValue('enabled', value, { shouldDirty: true, shouldValidate: true });
        }}
      />
    </>
  );
}

function ClusterEditorHeader({
  editor,
  onHistory,
  onDuplicate,
  onDelete,
}: {
  editor: ClusterEditor;
  onHistory: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const connection = clusterConnectionView(editor);
  const save = saveStateOf(editor);
  const keyAi = { auth: editor.values.auth, hasKey: editor.hasEnabledKey } as ResourceAi;
  const back = useEditorBack('/ai-models');
  return (
    <ResourceEditorHeader
      backTo="/ai-models"
      backLabel="返回 AI 模型"
      onBack={(event) => {
        if (!shouldInterceptBackClick(event)) return;
        event.preventDefault();
        back.go();
      }}
      title={<ClusterTitle editor={editor} />}
      titleTestId="cluster-name"
      titleIcon={<IconPod kind="ai" size={40} icon={Cpu} />}
      badges={
        <>
          <TypeBadge code="ai_model" label="AI 模型" />
          <ClusterKeyBadge ai={keyAi} />
        </>
      }
      status={<StatusChip tone={CONNECTION_TONE[connection.status]}>{connection.label}</StatusChip>}
      saveState={{
        status: save.status,
        label: save.label,
        title: editor.saveError ?? undefined,
        testId: 'cluster-save-state',
      }}
      dirty={
        <div data-testid="editor-dirty" className="sr-only">
          {editor.dirty ? 'dirty' : 'clean'}
        </div>
      }
      summary={clusterSummary(editor)}
      enabled={<ClusterEnabledSwitch editor={editor} />}
      save={{
        onClick: editor.submit,
        disabled: !editor.canSave,
        loading: editor.saving,
        title: saveButtonTitle(editor),
        label: '保存',
        testId: 'action-save-cluster',
      }}
      more={<ClusterMoreMenu onHistory={onHistory} onDuplicate={onDuplicate} onDelete={onDelete} />}
    />
  );
}

function ClusterBanners({ editor }: { editor: ClusterEditor }) {
  const enabled = editor.rows.filter((row) => row.enabled).length;
  if (!editor.rows.length || enabled > 0) return null;
  return (
    <p
      role="status"
      className="rounded-sm border border-warn/40 bg-warn-soft px-3 py-2 text-meta text-warn"
    >
      所有模型均停用：网关不会转发任何模型；保存后生效。
    </p>
  );
}

function ClusterSaveError({ editor }: { editor: ClusterEditor }) {
  if (!editor.saveError) return null;
  return (
    <div
      role="alert"
      data-testid="cluster-save-error"
      className="flex flex-wrap items-center gap-2 rounded-sm border border-danger/40 bg-danger-soft px-3 py-2"
    >
      <p className="min-w-0 flex-1 text-meta text-danger">保存失败：{editor.saveError}</p>
    </div>
  );
}

function editorSections(
  editor: ClusterEditor,
  onDeleteModel: (index: number) => void,
): ResourceEditorSection[] {
  const body = (content: ReactNode) => (
    <fieldset disabled={editor.saving} className="min-w-0 border-0 p-0">
      {content}
    </fieldset>
  );
  const models = (
    <div className="flex min-w-0 flex-col gap-3">
      <ClusterBanners editor={editor} />
      <ModelCardGrid editor={editor} onDeleteModel={onDeleteModel} />
    </div>
  );
  return [
    {
      id: 'basic',
      label: '基础信息',
      badge: basicTabBadge(editor),
      render: () => body(<BasicTab editor={editor} />),
    },
    { id: 'models', label: `模型 ${editor.rows.length}`, render: () => body(models) },
    {
      id: 'mappings',
      label: `模型映射 ${mappingCount(editor)}`,
      badge: mappingsTabBadge(editor),
      render: () => body(<MappingTab editor={editor} />),
    },
  ];
}

type ClusterDialog = 'history' | 'duplicate' | 'delete' | 'reload';

interface ClusterRedirect {
  path: string;
  state?: { from: unknown };
}

/**
 * 删除/副本成功后的离开导航（R2）：先 resetAll() 清掉本地 dirty，等守卫不再拦截再 REPLACE 跳转，
 * 与资源编辑器 `use-editor-navigation.ts` 同口径；返回按钮不走这里。
 */
function useClusterRedirect(dirty: boolean, resetAll: () => void) {
  const navigate = useNavigate();
  const location = useLocation();
  // 只把列表页写入的 state.from 原样带到副本编辑器（R3：不新增任何来路数据）。
  const originState = useMemo(() => {
    const from = (location.state as { from?: unknown } | null)?.from;
    return from ? { from } : undefined;
  }, [location.state]);
  const [redirect, setRedirect] = useState<ClusterRedirect | null>(null);
  useEffect(() => {
    if (!redirect || dirty) return;
    navigate(redirect.path, {
      replace: true,
      ...(redirect.state ? { state: redirect.state } : {}),
    });
    setRedirect(null);
  }, [dirty, navigate, redirect]);
  const go = (path: string, state?: { from: unknown }) => {
    resetAll();
    setRedirect({ path, state });
  };
  return { go, originState };
}

interface ClusterOverlaysProps {
  editor: ClusterEditor;
  reload: () => Promise<unknown>;
  onDeleted: () => void;
  onDuplicated: (id: number | string) => void;
  dialog: ClusterDialog | null;
  setDialog: (dialog: ClusterDialog | null) => void;
  deleteIndex: number | null;
  setDeleteIndex: (index: number | null) => void;
}

function ClusterSaveConflictDialog({ editor }: { editor: ClusterEditor }) {
  const conflict = editor.conflict;
  return (
    <SaveConflictDialog
      open={Boolean(conflict)}
      onOpenChange={(next) => {
        if (!next) editor.dismissConflict();
      }}
      localRevision={conflict?.localRevision ?? editor.resource.revision}
      serverResource={conflict?.serverResource ?? null}
      serverLoading={conflict?.serverLoading ?? false}
      serverError={conflict?.serverError ?? null}
      serverDeleted={conflict?.serverDeleted ?? false}
      reconflictedFrom={conflict?.reconflictedFrom ?? null}
      reloading={conflict?.reloading ?? false}
      saveError={conflict?.saveError ?? null}
      saving={editor.saving}
      onReload={() => void editor.reloadConflict()}
      onOverwrite={() => void editor.overwrite()}
      onRetryServer={() => void editor.retryConflict()}
    />
  );
}

/** 页面弹窗/抽屉集合：不进入 shell，位置与回调与 1a 一致。 */
function ClusterOverlays({
  editor,
  reload,
  onDeleted,
  onDuplicated,
  dialog,
  setDialog,
  deleteIndex,
  setDeleteIndex,
}: ClusterOverlaysProps) {
  const open = (name: ClusterDialog) => dialog === name;
  const onOpenChange = (name: ClusterDialog) => (value: boolean) => setDialog(value ? name : null);
  return (
    <>
      <ClusterModelDialogs
        editor={editor}
        deleteIndex={deleteIndex}
        setDeleteIndex={setDeleteIndex}
      />
      <FetchModelsDialog editor={editor} />
      <ModelTestDialog editor={editor} />
      <ClusterDeleteDialog
        editor={editor}
        open={open('delete')}
        onOpenChange={onOpenChange('delete')}
        onDeleted={onDeleted}
      />
      <ClusterLifecycleDialogs
        editor={editor}
        reload={reload}
        onDuplicated={onDuplicated}
        historyOpen={open('history')}
        setHistoryOpen={onOpenChange('history')}
        duplicateOpen={open('duplicate')}
        setDuplicateOpen={onOpenChange('duplicate')}
        reloadOpen={open('reload')}
        setReloadOpen={onOpenChange('reload')}
      />
      <ClusterSaveConflictDialog editor={editor} />
      <DirtyGuardDialog
        open={editor.guard.open}
        onStay={editor.guard.stay}
        onDiscard={() => {
          editor.resetAll();
          editor.guard.discard();
        }}
      />
    </>
  );
}

export default function AiClusterEditorPage({ resource, reload }: ResourceEditorPageProps) {
  const editor = useClusterEditor(resource, reload);
  // 必须在 useDirtyGuard 之后声明：同一次提交里守卫先拿到最新 dirty，再执行离开导航（R2）。
  const { go, originState } = useClusterRedirect(editor.dirty, editor.resetAll);
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);
  const [dialog, setDialog] = useState<ClusterDialog | null>(null);
  return (
    <div data-testid="page-ai-cluster-editor" className="w-full">
      <ResourceEditorShell
        testId="cluster-editor-shell"
        header={
          <ClusterEditorHeader
            editor={editor}
            onHistory={() => setDialog('history')}
            onDuplicate={() => setDialog('duplicate')}
            onDelete={() => setDialog('delete')}
          />
        }
        messages={
          <>
            <ClusterSaveError editor={editor} />
            <FormErrorSummary
              errors={editor.summaryErrors}
              onNavigate={editor.goToField}
              focusOnMount={editor.submitAttempted}
            />
          </>
        }
        navLabel="AI 模型分区"
        sections={editorSections(editor, setDeleteIndex)}
        activeSection={editor.tab}
        onSectionChange={(id) => editor.setTab(id as ClusterTab)}
      />
      <ClusterOverlays
        editor={editor}
        reload={reload}
        // 删除后回 AI 模型类型页顶部（REPLACE，编辑页不留在历史里），不被残留 dirty 守卫拦住。
        onDeleted={() => go('/ai-models')}
        // 副本编辑器带原来路，返回可回同一列表（与「创建后将打开副本编辑器」文案一致）。
        onDuplicated={(id) => go(`/r/${id}`, originState)}
        dialog={dialog}
        setDialog={setDialog}
        deleteIndex={deleteIndex}
        setDeleteIndex={setDeleteIndex}
      />
    </div>
  );
}
