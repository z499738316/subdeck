/*
 * 模型抽屉（单实例）：右侧 Sheet（<900 全屏），草稿只写回集群表单。
 * 顺序：基础 → 端点 → 价格 → 预算；不展示/不管理对外名（在模型映射 Tab 维护）。
 */
import { useEffect, useState } from 'react';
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
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import type { AiModelRowValues } from '../ai-model/schema';
import { ModelBasicFields } from './model-basic-fields';
import { ModelBudgetFields } from './model-budget-fields';
import { ModelEndpointList } from './model-endpoint-list';
import { ModelPricingFields } from './model-pricing-fields';
import type { DrawerErrorState, DrawerTarget, EndpointField } from './types';
import type { ClusterEditor } from './use-cluster-editor';

const SHEET_CLASS =
  'lg:left-auto lg:right-0 lg:top-0 lg:h-dvh lg:max-h-dvh lg:w-[560px] lg:max-w-[560px] xl:w-[640px] xl:max-w-[640px] lg:translate-x-0 lg:translate-y-0 lg:rounded-none max-lg:inset-0 max-lg:top-0 max-lg:h-dvh max-lg:max-h-dvh max-lg:w-screen max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:rounded-none';

function focusLater(selector: string, fallback?: string): void {
  window.setTimeout(() => {
    const element =
      document.querySelector<HTMLElement>(selector) ??
      (fallback ? document.querySelector<HTMLElement>(fallback) : null);
    element?.scrollIntoView({ block: 'nearest' });
    element?.focus();
  }, 0);
}

function firstVisible(selector: string): HTMLElement | null {
  const nodes = [...document.querySelectorAll<HTMLElement>(selector)];
  return nodes.find((node) => node.getClientRects().length > 0) ?? nodes[0] ?? null;
}

function focusRowButton(index: number): void {
  const rowButton = firstVisible(`[data-testid="model-edit-${index}"]`);
  (rowButton ?? firstVisible('[data-testid="model-add"]'))?.focus();
}

function endpointSelector(index: number, field: EndpointField | undefined): string {
  const target = field === 'name' ? 'drawer-endpoint-name' : 'drawer-endpoint-json';
  return `[data-testid="${target}-${index}"]`;
}

function focusDrawerTarget(target: DrawerTarget): void {
  if (target.section === 'pricing') {
    if (target.pricingField) {
      focusLater(`[data-testid="drawer-pricing-field-${target.pricingField}"]`);
      return;
    }
    focusLater('[data-testid="drawer-pricing"]');
    return;
  }
  if (target.section === 'budget') {
    if (target.budgetField) {
      focusLater(
        `[data-testid="drawer-budget-field-${target.budgetField}"]`,
        '[data-testid="drawer-budget"]',
      );
      return;
    }
    focusLater('[data-testid="drawer-budget"]');
    return;
  }
  if (target.section === 'endpoints') {
    if (typeof target.endpointIndex === 'number') {
      focusLater(
        endpointSelector(target.endpointIndex, target.endpointField),
        `[data-testid="drawer-endpoint-row-${target.endpointIndex}"]`,
      );
      return;
    }
    focusLater('[data-testid="drawer-endpoint-add"]', '[data-testid="drawer-endpoint-json-0"]');
    return;
  }
  if (target.field === 'type') focusLater('#drawer-type-group');
  else if (target.field === 'enabled') focusLater('[data-testid="model-drawer-enabled"]');
  else focusLater('#model-drawer-name');
}

function focusDrawerIssue(errors: DrawerErrorState): void {
  const first = errors.first;
  if (!first) return;
  if (first.section === 'basic') {
    focusDrawerTarget({
      index: 0,
      mode: 'edit',
      section: 'basic',
      field: first.field === 'type' ? 'type' : first.field === 'enabled' ? 'enabled' : 'model',
    });
    return;
  }
  if (first.section === 'pricing') {
    focusDrawerTarget({
      index: 0,
      mode: 'edit',
      section: 'pricing',
      pricingField: first.pricingField,
    });
    return;
  }
  if (first.section === 'budget') {
    focusDrawerTarget({
      index: 0,
      mode: 'edit',
      section: 'budget',
      budgetField: first.budgetField,
    });
    return;
  }
  if (typeof first.endpointIndex === 'number') {
    focusLater(
      endpointSelector(first.endpointIndex, first.endpointField as EndpointField | undefined),
      `[data-testid="drawer-endpoint-row-${first.endpointIndex}"]`,
    );
    return;
  }
  focusLater('[data-testid="drawer-endpoint-add"]', '[data-testid="drawer-endpoint-json-0"]');
}

function drawerTitle(mode: DrawerTarget['mode'], name: string): string {
  if (mode === 'create') return '新建模型';
  if (mode === 'copy') return '复制模型';
  return `编辑模型 · ${name}`;
}

function DrawerHeaderBlock({
  editor,
  target,
  draft,
}: {
  editor: ClusterEditor;
  target: DrawerTarget;
  draft: AiModelRowValues;
}) {
  const name = draft.model.trim() || '未命名模型';
  const priceLabel = editor.drawer.pricingEnabled ? '已计费' : '未计费';
  const description = `${editor.values.name || '未命名集群'} · ${editor.drawer.typeShort} · 端点 ${
    draft.endpoints.length
  } 条 · ${priceLabel}`;
  return (
    <DialogHeader>
      <DialogTitle>{drawerTitle(target.mode, name)}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  );
}

function endpointFieldErrorCount(errors: DrawerErrorState): number {
  return Object.values(errors.endpointFields).reduce(
    (sum, row) => sum + Object.values(row).filter(Boolean).length,
    0,
  );
}

function DrawerErrorSummary({ errors }: { errors: DrawerErrorState }) {
  const groups = [
    { label: '基础', count: errors.basic.length },
    { label: '端点', count: errors.endpoints.length + endpointFieldErrorCount(errors) },
    { label: '价格', count: errors.pricing.length },
    { label: '预算', count: errors.budget.length },
  ].filter((group) => group.count > 0);
  return (
    <div
      role="alert"
      tabIndex={-1}
      className="rounded-sm border border-danger/40 bg-danger-soft px-2.5 py-2 text-danger"
    >
      <p className="text-label font-medium">请修正 {errors.count} 项</p>
      <p className="text-meta">
        {groups.map((group) => `${group.label} ${group.count}`).join(' · ')}
      </p>
    </div>
  );
}

function DrawerBodyBlock({ editor }: { editor: ClusterEditor }) {
  return (
    <DialogBody>
      <div className="flex min-w-0 flex-col gap-4">
        {editor.drawer.attempted && editor.drawer.errors.count > 0 ? (
          <DrawerErrorSummary errors={editor.drawer.errors} />
        ) : null}
        <ModelBasicFields editor={editor} />
        <ModelEndpointList editor={editor} />
        <ModelPricingFields editor={editor} />
        <ModelBudgetFields editor={editor} />
      </div>
    </DialogBody>
  );
}

function DrawerFooterBar({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  return (
    <DialogFooter className="max-lg:flex-col-reverse max-lg:items-stretch">
      <p className="text-meta text-muted sm:mr-auto">保存集群后生效。</p>
      <Button
        variant="secondary"
        className="max-lg:w-full"
        onClick={onCancel}
        data-testid="model-drawer-cancel"
      >
        取消
      </Button>
      <Button
        variant="primary"
        className="max-lg:w-full"
        onClick={onDone}
        data-testid="model-drawer-done"
      >
        完成
      </Button>
    </DialogFooter>
  );
}

function DrawerConfirms({ editor, onDiscard }: { editor: ClusterEditor; onDiscard: () => void }) {
  return (
    <>
      <ConfirmDialog
        open={editor.drawer.confirmCloseOpen}
        onOpenChange={(open) => {
          if (!open) editor.drawer.stayOpen();
        }}
        title="放弃模型修改？"
        description="本次修改尚未应用到集群，关闭后会丢失。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        onConfirm={onDiscard}
      />
      <ConfirmDialog
        open={Boolean(editor.drawer.pendingType)}
        onOpenChange={(open) => {
          if (!open) editor.drawer.cancelTypeChange();
        }}
        title="切换模型类型？"
        description={editor.drawer.typeChangeMessage}
        confirmLabel="切换类型"
        cancelLabel="取消"
        onConfirm={editor.drawer.confirmTypeChange}
      />
    </>
  );
}

function DrawerSheet({
  editor,
  target,
  draft,
  onDone,
  onCancel,
}: {
  editor: ClusterEditor;
  target: DrawerTarget;
  draft: AiModelRowValues;
  onDone: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        data-testid="model-drawer"
        className={SHEET_CLASS}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DrawerHeaderBlock editor={editor} target={target} draft={draft} />
        <DrawerBodyBlock editor={editor} />
        <DrawerFooterBar onDone={onDone} onCancel={onCancel} />
      </DialogContent>
    </Dialog>
  );
}

interface DrawerEventInput {
  editor: ClusterEditor;
  target: DrawerTarget | null;
  draft: AiModelRowValues | null;
  setAnnouncement: (text: string) => void;
}

function drawerEvents(input: DrawerEventInput) {
  const { editor, target, draft, setAnnouncement } = input;
  const requestClose = () => {
    const index = target?.index;
    const closeNow = !editor.drawer.dirty;
    editor.drawer.requestClose();
    if (closeNow && index !== undefined) window.setTimeout(() => focusRowButton(index), 0);
  };
  const discard = () => {
    const index = target?.index;
    editor.drawer.confirmClose();
    if (index !== undefined) window.setTimeout(() => focusRowButton(index), 0);
  };
  const done = () => {
    if (!target || !draft) return;
    const mode = target.mode;
    const name = draft.model.trim() || '未命名模型';
    const count = draft.endpoints.length;
    if (!editor.drawer.done()) {
      focusDrawerIssue(editor.drawer.errors);
      return;
    }
    setAnnouncement(
      mode === 'edit'
        ? `已更新模型 ${name}，共 ${count} 条端点`
        : mode === 'copy'
          ? `已复制模型，共 ${editor.rows.length + 1} 个`
          : `已添加模型，共 ${editor.rows.length + 1} 个`,
    );
    window.setTimeout(() => focusRowButton(target.index), 0);
  };
  return { requestClose, discard, done };
}

export function ModelRowDrawer({ editor }: { editor: ClusterEditor }) {
  const [announcement, setAnnouncement] = useState('');
  const target = editor.drawer.target;
  const draft = editor.drawer.draft;

  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => focusDrawerTarget(target), 0);
    return () => window.clearTimeout(timer);
  }, [target]);

  const { requestClose, discard, done } = drawerEvents({
    editor,
    target,
    draft,
    setAnnouncement,
  });

  const live = (
    <p role="status" aria-live="polite" className="sr-only">
      {announcement}
    </p>
  );

  if (!target || !draft) return live;

  return (
    <>
      <DrawerSheet
        editor={editor}
        target={target}
        draft={draft}
        onDone={done}
        onCancel={requestClose}
      />
      <DrawerConfirms editor={editor} onDiscard={discard} />
      {live}
    </>
  );
}
