import type { RefObject } from 'react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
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
import type { PluginDetail } from '@/lib/contracts/generated';
import { PluginBindingsOptions } from './plugin-bindings-options';
import { useBindingsDialogState, useBindingsSave } from './use-plugin-bindings';
import { useBindingAggregates } from './use-plugins';

export interface PluginBindingsDialogProps {
  open: boolean;
  plugin: PluginDetail;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  onNotFound?: () => void;
}

function BindingsErrorBanner({
  error,
  errorRef,
}: {
  error: string | null;
  errorRef: RefObject<HTMLDivElement | null>;
}) {
  if (!error) return null;
  return (
    <div
      ref={errorRef}
      tabIndex={-1}
      role="alert"
      data-testid="plugin-bindings-error"
      className="rounded-sm border border-danger/40 bg-danger-soft px-3 py-2 text-meta text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      {error}
    </div>
  );
}

function BindingsDialogHeader({ enabled }: { enabled: boolean }) {
  return (
    <DialogHeader>
      <DialogTitle>绑定规则聚合</DialogTitle>
      <DialogDescription>仅列出规则聚合；每个聚合只能绑定一个插件，最多 100 个。</DialogDescription>
      {enabled ? (
        <p className="text-meta text-warn">插件启用中，保存绑定会立即影响公开输出。</p>
      ) : null}
    </DialogHeader>
  );
}

function BindingsDialogFooter({
  changed,
  saving,
  onCancel,
  onSave,
}: {
  changed: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" size="lg" disabled={saving} onClick={onCancel}>
        取消
      </Button>
      <Button
        type="button"
        variant="primary"
        size="lg"
        data-testid="action-save-bindings"
        loading={saving}
        loadingLabel="保存中"
        disabled={!changed || saving}
        title={!changed ? '绑定未变化' : undefined}
        onClick={onSave}
      >
        保存绑定
      </Button>
    </DialogFooter>
  );
}

export function PluginBindingsDialog({
  open,
  plugin,
  onOpenChange,
  onSaved,
  onNotFound,
}: PluginBindingsDialogProps) {
  const state = useBindingsDialogState(open, plugin);
  const query = useBindingAggregates(state.q, state.page, open);
  const save = useBindingsSave({
    active: open,
    plugin,
    state,
    onOpenChange,
    onSaved,
    onNotFound,
  });
  return (
    <>
      <Dialog open={open} onOpenChange={save.onDialogOpenChange}>
        <DialogContent size="lg" hideClose={save.saving} data-testid="dialog-plugin-bindings">
          <BindingsDialogHeader enabled={plugin.enabled} />
          <DialogBody className="flex flex-col gap-3">
            <BindingsErrorBanner error={state.error} errorRef={state.errorRef} />
            <PluginBindingsOptions
              query={query}
              q={state.q}
              page={state.page}
              selected={state.selected}
              saving={save.saving}
              onSearchChange={state.onSearchChange}
              onPageChange={state.setPage}
              onToggle={state.onToggle}
              onClear={state.onClear}
            />
          </DialogBody>
          <BindingsDialogFooter
            changed={save.changed}
            saving={save.saving}
            onCancel={() => save.onDialogOpenChange(false)}
            onSave={save.onSaveClick}
          />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={state.confirmOpen}
        onOpenChange={save.onConfirmOpenChange}
        title="保存绑定？"
        description={save.description}
        confirmLabel="保存绑定"
        loading={save.saving}
        onConfirm={save.onConfirm}
      />
    </>
  );
}
