import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { FormField } from '@/components/common/form-field';
import type { McpAggregation } from '@/components/mcp/types';
import { ExpiryField } from '@/pages/aggregates/aggregate-expiry-field';
import { AGG_DESCRIPTION_MAX, AGG_NAME_MAX, AGG_SLUG_MAX } from './aggregation-model';
import { useAggregationEditor } from './use-aggregation-editor';

type Editor = ReturnType<typeof useAggregationEditor>;

function AggregationEnabledToggle({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <div className="rounded-sm border border-border-soft bg-surface-sunken p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-body text-text">启用该聚合</div>
          <p className="mt-0.5 text-meta text-muted">停用后公开地址返回 404，成员与 Token 保留。</p>
        </div>
        <Switch
          checked={enabled}
          aria-label="启用该聚合"
          onCheckedChange={(checked) => onChange(checked)}
        />
      </div>
    </div>
  );
}

function AggregationBasicsFields({ editor, editing }: { editor: Editor; editing: boolean }) {
  const { form, errors, patch, nameInput, onSlugInput } = editor;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField
        label="名称"
        required
        error={errors.name}
        counter={`${form.name.length}/${AGG_NAME_MAX}`}
      >
        <Input
          value={form.name}
          maxLength={AGG_NAME_MAX}
          placeholder="例如：团队工具聚合"
          onChange={(event) => nameInput(event.target.value)}
        />
      </FormField>
      <FormField
        label="slug"
        error={errors.slug}
        hint={editing ? '留空保持当前 slug；修改会改变公开地址' : '留空由后端按名称生成'}
        counter={`${form.slug.length}/${AGG_SLUG_MAX}`}
      >
        <Input
          value={form.slug}
          maxLength={AGG_SLUG_MAX}
          spellCheck={false}
          placeholder="小写字母/数字/连字符"
          className="font-mono"
          onChange={(event) => {
            onSlugInput();
            patch({ slug: event.target.value });
          }}
        />
      </FormField>
    </div>
  );
}

function AggregationEditorFields({ editor, editing }: { editor: Editor; editing: boolean }) {
  const { form, errors, patch } = editor;
  const preview = form.slug.trim() || '（保存后由后端按名称生成）';
  return (
    <DialogBody className="flex flex-col gap-3">
      <AggregationBasicsFields editor={editor} editing={editing} />
      <FormField
        label="说明"
        error={errors.description}
        counter={`${form.description.length}/${AGG_DESCRIPTION_MAX}`}
      >
        <Textarea
          value={form.description}
          rows={3}
          maxLength={AGG_DESCRIPTION_MAX}
          placeholder="可选，说明这个聚合的用途"
          onChange={(event) => patch({ description: event.target.value })}
        />
      </FormField>
      <AggregationEnabledToggle enabled={form.enabled} onChange={(enabled) => patch({ enabled })} />
      <ExpiryField
        value={form.expiry}
        onChange={(expiry) => patch({ expiry })}
        showErrors={Object.keys(errors).length > 0}
        idPrefix="mcp-aggregate-expiry"
      />
      <p className="break-all font-mono text-meta text-muted">
        公开地址预览：<span className="text-text-soft">/mcp/g/{preview}</span>
      </p>
      {editor.actionError ? (
        <p
          role="alert"
          className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-body text-danger"
        >
          {editor.actionError}
        </p>
      ) : null}
    </DialogBody>
  );
}

export function AggregationEditorConfirmations({
  editor,
  aggregation,
}: {
  editor: Editor;
  aggregation: McpAggregation | null;
}) {
  return (
    <>
      <ConfirmDialog
        open={editor.slugConfirmOpen}
        onOpenChange={editor.setSlugConfirmOpen}
        title="修改公开 slug？"
        description={`旧地址 /mcp/g/${aggregation?.slug ?? ''} 会立即失效并返回 404，需要重新分发客户端配置。`}
        tone="danger"
        confirmLabel="确认修改"
        requireCheckbox="我了解旧公开地址会失效"
        onConfirm={() => editor.submit(true)}
      />
      <ConfirmDialog
        open={editor.discardOpen}
        onOpenChange={editor.setDiscardOpen}
        title="放弃未保存的修改？"
        description="关闭后本次编辑内容会丢失。"
        tone="danger"
        confirmLabel="放弃并关闭"
        onConfirm={editor.discard}
      />
    </>
  );
}

export function McpAggregationEditorDialog({
  open,
  onOpenChange,
  aggregation,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aggregation: McpAggregation | null;
  /** 创建成功后切到 kind=mcp（2.4.0 AC-M6）。 */
  onSaved?: (aggregation: McpAggregation | null, created: boolean) => void;
}) {
  const editor = useAggregationEditor(open, aggregation, onOpenChange, onSaved);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : editor.requestClose())}
    >
      <DialogContent size="lg" className="max-w-[840px]" data-testid="dialog-mcp-aggregate-editor">
        <DialogHeader>
          <DialogTitle>
            {aggregation ? `编辑聚合 · ${aggregation.name}` : '新建 MCP 聚合'}
          </DialogTitle>
          <DialogDescription>
            聚合只包含聚合内自建成员，不接受选择已有资源；成员工具名固定为
            <span className="font-mono"> &lt;成员slug&gt;__&lt;工具名&gt;</span>。
          </DialogDescription>
        </DialogHeader>
        <AggregationEditorFields editor={editor} editing={Boolean(aggregation)} />
        <DialogFooter>
          <Button variant="secondary" onClick={editor.requestClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={editor.save.isPending}
            onClick={() => editor.submit(false)}
          >
            {aggregation ? (editor.form.enabled ? '保存并发布' : '保存') : '创建聚合'}
          </Button>
        </DialogFooter>
      </DialogContent>
      <AggregationEditorConfirmations editor={editor} aggregation={aggregation} />
    </Dialog>
  );
}
