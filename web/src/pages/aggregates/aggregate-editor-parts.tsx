import type { Aggregate, AggregateKind, Resource } from '@/pages/aggregates/aggregate-types';
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { History, Waypoints } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TruncationNote } from '@/components/common/truncation-note';
import { Alert, InlineNote } from './ui-bits';
import type { SubscriptionEngineEnvelope } from '@/lib/api/aggregates';
import type { SubscriptionSummary } from './subscription-model';
import { AggregateKindFields } from './aggregate-kind-fields';
import { AggregateAccessKeySection } from './aggregate-access-key-section';
import { AggregateNodeDropFields } from './aggregate-node-drop-fields';
import { AggregateFullConfigFields } from './full-config-fields';
import { ExpiryField } from './aggregate-expiry-field';
import { FilePublicLinkNote } from './kind-fields-file';
import {
  aggregateDeleteDescription,
  aggregateTypeName,
  type AggregateFormState,
  type AggregateResourcesState,
} from './aggregate-model';
import { aiAggregateSummary, aiHealthText, aiModeLabel } from './ai-aggregate-model';
import { aiEditorResolutions } from './ai-target-resolutions';
import { TypeBadge } from '@/components/common/type-badge';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface EditorBodyProps {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  resources: Resource[];
  subscriptions: SubscriptionSummary[];
  overview?: SubscriptionEngineEnvelope;
  errors: string[];
  /** 聚合保存进行中：完整配置「编辑模板」入口禁用。 */
  saving?: boolean;
  /** 后端 422 的完整配置模板行错误（client → message）。 */
  rowErrors?: Record<string, string>;
  resourcesState?: AggregateResourcesState;
  truncationNotes?: string[];
  onVersions?: (aggregate: Aggregate) => void;
}

function EditorVersionsButton({
  existing,
  onVersions,
}: {
  existing?: Aggregate | null;
  onVersions?: (aggregate: Aggregate) => void;
}) {
  if (!existing) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      className="ml-auto shrink-0"
      aria-label={`版本历史 ${existing.name}`}
      data-testid="action-editor-versions"
      onClick={() => onVersions?.(existing)}
    >
      <History aria-hidden className="size-3.5" />
      版本历史
    </Button>
  );
}

function EditorTypeRow({
  form,
  existing,
  onVersions,
}: {
  form: AggregateFormState;
  existing?: Aggregate | null;
  onVersions?: (aggregate: Aggregate) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-sm border border-border-soft bg-surface px-3 py-2">
      <TypeBadge code={form.kind} label={aggregateTypeName(form.kind)} />
      <span className="min-w-0 text-meta text-muted">
        类型创建后不可更改；如需换类型请取消后重新新建。
      </span>
      <EditorVersionsButton existing={existing} onVersions={onVersions} />
    </div>
  );
}

function EditorVersionsTopRow({
  existing,
  onVersions,
}: {
  existing?: Aggregate | null;
  onVersions?: (aggregate: Aggregate) => void;
}) {
  if (!existing) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <EditorVersionsButton existing={existing} onVersions={onVersions} />
    </div>
  );
}

function EditorTruncationNotes({ notes }: { notes?: string[] }) {
  if (!notes?.length) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="editor-truncation-notes">
      {notes.map((note) => (
        <TruncationNote key={note}>{note}</TruncationNote>
      ))}
    </div>
  );
}

function editorErrorList(errors: string[]) {
  return (
    <Alert tone="danger" title="请修正以下问题">
      <ul className="list-disc pl-4">
        {errors.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </Alert>
  );
}

function editorNameField(form: AggregateFormState, patch: Patch) {
  return (
    <FormField
      label="名称"
      htmlFor="aggregate-name"
      required
      counter={`${Array.from(form.name).length}/80`}
    >
      <Input
        id="aggregate-name"
        value={form.name}
        maxLength={80}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- 有意的初始焦点：聚合编辑器打开即聚焦名称；Radix Dialog 默认聚焦首个可 Tab 元素（聚合类型单选），移除会把焦点移到类型单选并改变原有输入路径。AC-14 已登记。
        autoFocus
        placeholder="例如：家庭聚合"
        onChange={(event) => patch({ name: event.target.value })}
      />
    </FormField>
  );
}

function editorExistingNote(form: AggregateFormState, existing?: Aggregate | null) {
  if (!existing) return null;
  if (form.kind === 'file') return <FilePublicLinkNote existing={existing} form={form} />;
  return (
    <InlineNote>
      公开地址 <code className="break-all">{existing.publicPath}</code>{' '}
      创建后固定，不可修改；重命名和成员调整不会改变。
    </InlineNote>
  );
}

function AiEditorBody({
  form,
  patch,
  existing,
  resources,
  subscriptions,
  overview,
  errors,
  resourcesState,
  truncationNotes,
  onVersions,
}: EditorBodyProps) {
  return (
    <DialogBody className="flex flex-col gap-4 px-6 py-6">
      <EditorTruncationNotes notes={truncationNotes} />
      <EditorVersionsTopRow existing={existing} onVersions={onVersions} />
      <AggregateKindFields
        form={form}
        patch={patch}
        resources={resources}
        subscriptions={subscriptions}
        overview={overview}
        existing={existing}
        resourcesState={resourcesState}
        showErrors={errors.length > 0}
        errors={errors}
      />
    </DialogBody>
  );
}

function substoreFullConfig(options: {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  saving?: boolean;
  rowErrors?: Record<string, string>;
}) {
  if (options.form.kind !== 'substore') return null;
  return (
    <AggregateFullConfigFields
      form={options.form}
      patch={options.patch}
      existing={options.existing}
      saving={options.saving}
      rowErrors={options.rowErrors}
    />
  );
}

function GenericEditorBody({
  form,
  patch,
  existing,
  resources,
  subscriptions,
  overview,
  errors,
  saving,
  rowErrors,
  resourcesState,
  truncationNotes,
  onVersions,
}: EditorBodyProps) {
  return (
    <DialogBody className="flex flex-col gap-4 px-6 py-6">
      <EditorTruncationNotes notes={truncationNotes} />
      <EditorTypeRow form={form} existing={existing} onVersions={onVersions} />
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {errors.length ? editorErrorList(errors) : null}
        {editorNameField(form, patch)}
        {editorExistingNote(form, existing)}
        <AggregateKindFields
          form={form}
          patch={patch}
          resources={resources}
          subscriptions={subscriptions}
          overview={overview}
          existing={existing}
          resourcesState={resourcesState}
          showErrors={errors.length > 0}
        />
        <AggregateAccessKeySection form={form} patch={patch} existing={existing} />
        <ExpiryField
          value={form.expiry}
          onChange={(expiry) => patch({ expiry })}
          showErrors={errors.length > 0}
        />
        {form.kind === 'substore' ? <AggregateNodeDropFields form={form} patch={patch} /> : null}
        {substoreFullConfig({ form, patch, existing, saving, rowErrors })}
        <label className="flex min-h-10 items-center justify-between gap-3 text-body text-text">
          <span>
            发布到公开链接
            <span className="block text-meta text-muted">关闭后链接返回 404，配置与密钥保留。</span>
          </span>
          <input
            type="checkbox"
            className="size-4 accent-[var(--color-accent-fill)]"
            checked={form.enabled}
            onChange={(event) => patch({ enabled: event.target.checked })}
            aria-label="发布到公开链接"
          />
        </label>
      </div>
    </DialogBody>
  );
}

function AiEditorSummary({
  form,
  existing,
  resources,
  resourcesState,
}: {
  form: AggregateFormState;
  existing?: Aggregate | null;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
}) {
  const known = !resourcesState || (!resourcesState.loading && !resourcesState.error);
  const resolutions = aiEditorResolutions(form.aiTargets, resources, known);
  const summary = aiAggregateSummary(resolutions);
  const ratio = summary.targets ? summary.healthy / summary.targets : 0;
  const tone = !summary.targets || ratio === 1 ? 'bg-success' : ratio > 0 ? 'bg-warn' : 'bg-danger';
  return (
    <div
      data-testid="ai-editor-summary"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted"
    >
      <span className="font-medium text-text-soft">{aiModeLabel(form.aiMode)}</span>
      <span aria-hidden>·</span>
      <span className="font-mono num">{summary.targets} 个目标</span>
      <span aria-hidden>·</span>
      <span className="font-mono num">{known ? `${summary.names} 个对外名` : '对外名 —'}</span>
      <span aria-hidden>·</span>
      <span>健康 {known ? aiHealthText(summary) : '—'}</span>
      {known ? (
        <span
          aria-hidden
          className="inline-flex h-1 w-16 overflow-hidden rounded-full bg-surface-active"
        >
          <span
            className={cn('block h-full', tone)}
            style={{ width: `${Math.round(ratio * 100)}%` }}
          />
        </span>
      ) : null}
      {existing ? (
        <span className="min-w-0 truncate font-mono text-meta text-dim" title={existing.publicPath}>
          {existing.publicPath}
        </span>
      ) : null}
    </div>
  );
}

function AiEditorHeader({
  form,
  existing,
  resources,
  resourcesState,
}: {
  form: AggregateFormState;
  existing?: Aggregate | null;
  resources: Resource[];
  resourcesState?: AggregateResourcesState;
}) {
  const title = existing ? existing.name || '编辑 AI 聚合' : '新建 AI 聚合';
  return (
    <DialogHeader className="min-h-[72px] justify-center gap-1 px-6 py-3">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-12 shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft text-accent"
        >
          <Waypoints className="size-6" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <DialogTitle className="truncate text-[24px] leading-tight" title={title}>
            {title}
          </DialogTitle>
          <DialogDescription>一个地址接入多类模型。</DialogDescription>
          <AiEditorSummary
            form={form}
            existing={existing}
            resources={resources}
            resourcesState={resourcesState}
          />
        </div>
      </div>
    </DialogHeader>
  );
}

export interface EditorHeaderProps {
  editing: boolean;
  kind: AggregateKind;
  form?: AggregateFormState;
  existing?: Aggregate | null;
  resources?: Resource[];
  resourcesState?: AggregateResourcesState;
}

export function EditorBody(props: EditorBodyProps) {
  if (props.form.kind === 'ai') return <AiEditorBody {...props} />;
  return <GenericEditorBody {...props} />;
}

export function EditorHeader({
  editing,
  kind,
  form,
  existing,
  resources = [],
  resourcesState,
}: EditorHeaderProps) {
  if (kind === 'ai' && form) {
    return (
      <AiEditorHeader
        form={form}
        existing={existing}
        resources={resources}
        resourcesState={resourcesState}
      />
    );
  }
  const typeName = aggregateTypeName(kind);
  const gap = /^[A-Za-z]/.test(typeName) ? ' ' : '';
  return (
    <DialogHeader className="min-h-[72px] justify-center px-6 py-3">
      <DialogTitle className="text-[24px] leading-tight">{`${editing ? '编辑' : '新建'}${gap}${typeName}`}</DialogTitle>
      <p className="text-meta text-muted">
        {editing
          ? '保存后立即生效，公开链接与客户端无需修改。'
          : '配置来源与访问密钥；保存后自动生成公开地址。'}
      </p>
    </DialogHeader>
  );
}

export function EditorFooter({
  editing,
  publish,
  saving,
  onDelete,
  onCancel,
  onSave,
}: {
  editing: boolean;
  /** 发布开关为开时「保存并发布」；关时「保存」，避免已到期续期时误导（02 §2.3.3）。 */
  publish: boolean;
  saving: boolean;
  onDelete: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <DialogFooter className="sticky bottom-0 min-h-[72px] items-center bg-surface-raised px-6 py-3">
      {editing ? (
        <Button variant="danger-outline" size="lg" onClick={onDelete} className="sm:mr-auto">
          删除
        </Button>
      ) : null}
      <Button variant="secondary" size="lg" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button variant="primary" size="lg" loading={saving} onClick={onSave}>
        {editing ? (publish ? '保存并发布' : '保存') : '创建聚合'}
      </Button>
    </DialogFooter>
  );
}

function deleteAggregateConfirm({
  existing,
  deleteOpen,
  onDeleteOpenChange,
  deleting,
  onDelete,
}: {
  existing?: Aggregate | null;
  deleteOpen: boolean;
  onDeleteOpenChange: (open: boolean) => void;
  deleting: boolean;
  onDelete: () => void;
}) {
  return (
    <ConfirmDialog
      open={deleteOpen}
      onOpenChange={onDeleteOpenChange}
      title={`删除聚合「${existing?.name || ''}」？`}
      description={aggregateDeleteDescription(existing?.kind)}
      tone="danger"
      confirmLabel="删除聚合"
      requireCheckbox="我了解该聚合的公开链接将立即失效且不可恢复"
      loading={deleting}
      onConfirm={onDelete}
    />
  );
}

export function EditorConfirms({
  existing,
  closeOpen,
  onCloseOpenChange,
  conflictOpen,
  onConflictOpenChange,
  deleteOpen,
  onDeleteOpenChange,
  saving,
  deleting,
  onDiscard,
  onForceSave,
  onDelete,
}: {
  existing?: Aggregate | null;
  closeOpen: boolean;
  onCloseOpenChange: (open: boolean) => void;
  conflictOpen: boolean;
  onConflictOpenChange: (open: boolean) => void;
  deleteOpen: boolean;
  onDeleteOpenChange: (open: boolean) => void;
  saving: boolean;
  deleting: boolean;
  onDiscard: () => void;
  onForceSave: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <ConfirmDialog
        open={closeOpen}
        onOpenChange={onCloseOpenChange}
        title="放弃未保存的修改？"
        description="关闭后当前修改会丢失。"
        tone="danger"
        confirmLabel="放弃修改"
        onConfirm={onDiscard}
      />
      <ConfirmDialog
        open={conflictOpen}
        onOpenChange={onConflictOpenChange}
        title="配置已在其他地方被修改"
        description="继续保存会覆盖其他人的修改。确认覆盖？"
        tone="danger"
        confirmLabel="覆盖并保存"
        loading={saving}
        onConfirm={onForceSave}
      />
      {deleteAggregateConfirm({ existing, deleteOpen, onDeleteOpenChange, deleting, onDelete })}
    </>
  );
}
