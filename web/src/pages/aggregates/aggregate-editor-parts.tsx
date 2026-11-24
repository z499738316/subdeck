import type {
  Aggregate,
  AggregateKind,
  JsonObject,
  Resource,
  SubStoreOverview,
} from '@/lib/api-types';
import { DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/common/form-field';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Alert, InlineNote } from './ui-bits';
import { AggregateKindPicker } from './aggregate-kind-picker';
import { AggregateKindFields } from './aggregate-kind-fields';
import { AggregateTokenField } from './aggregate-token-field';
import { createAggregateForm, type AggregateFormState } from './aggregate-model';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface EditorBodyProps {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  resources: Resource[];
  subscriptions: JsonObject[];
  overview?: SubStoreOverview;
  errors: string[];
  onKindChange: (kind: AggregateKind) => void;
  onMcp: () => void;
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

export function EditorBody({
  form,
  patch,
  existing,
  resources,
  subscriptions,
  overview,
  errors,
  onKindChange,
  onMcp,
}: EditorBodyProps) {
  return (
    <DialogBody className="flex flex-col gap-4 lg:flex-row">
      <AggregateKindPicker
        kind={form.kind}
        locked={Boolean(existing)}
        onChange={onKindChange}
        onMcp={onMcp}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {errors.length ? editorErrorList(errors) : null}
        {editorNameField(form, patch)}
        {existing ? (
          <InlineNote>
            公开地址 <code className="break-all">{existing.publicPath}</code>{' '}
            创建后固定，重命名和成员调整不会改变。
          </InlineNote>
        ) : null}
        <AggregateKindFields
          form={form}
          patch={patch}
          resources={resources}
          subscriptions={subscriptions}
          overview={overview}
          existing={existing}
        />
        <AggregateTokenField form={form} patch={patch} existing={existing} />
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

export function EditorHeader({ editing }: { editing: boolean }) {
  return (
    <DialogHeader>
      <DialogTitle>{editing ? '编辑聚合配置' : '新建聚合配置'}</DialogTitle>
      <p className="text-meta text-muted">
        {editing
          ? '保存后立即生效，公开链接与客户端无需修改。'
          : '选择聚合类型并配置来源；保存后自动生成公开地址。'}
      </p>
    </DialogHeader>
  );
}

export function EditorFooter({
  editing,
  saving,
  onDelete,
  onCancel,
  onSave,
}: {
  editing: boolean;
  saving: boolean;
  onDelete: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <DialogFooter>
      {editing ? (
        <Button variant="danger-outline" onClick={onDelete} className="sm:mr-auto">
          删除
        </Button>
      ) : null}
      <Button variant="secondary" onClick={onCancel} disabled={saving}>
        取消
      </Button>
      <Button variant="primary" loading={saving} onClick={onSave}>
        {editing ? '保存并发布' : '创建聚合'}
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
      description="公开链接会立即失效，配置、缓存和隐藏订阅链接都会被删除且不可恢复。"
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

export function newFormForKind(
  previous: AggregateFormState,
  kind: AggregateKind,
): AggregateFormState {
  return {
    ...createAggregateForm(null),
    kind,
    name: previous.name,
    enabled: previous.enabled,
    tokenEnabled: previous.tokenEnabled,
    tokenKind: previous.tokenKind,
    tokenValue: previous.tokenValue,
  };
}
