/**
 * 模型配置面板（批次 4，02-ui §8.3）：接口地址/模型/API Key；密钥永不回显；
 * 改地址须重填密钥（前后端都强制，裁决 1）；测试连接三态。
 * 表单状态在 use-config-form.ts，部件在 config-fields.tsx / config-result-row.tsx
 * （批次 4 收尾，只挪结构）。
 */
import * as React from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useConfigForm } from './use-config-form';
import { ConfigActionsRow, ConfigKeySection, ConfigUrlModelFields } from './config-fields';
import { ConfigResultRow } from './config-result-row';

/** 加载骨架（静态）。 */
function ConfigLoadingState(): React.ReactElement {
  return (
    <div role="status" aria-busy="true" className="mt-3 space-y-2">
      <div className="sd-skeleton h-9 w-full" />
      <div className="sd-skeleton h-9 w-full" />
    </div>
  );
}

/** 清除密钥警告框（勾选确认语义简化为按钮二次点击，保留警告框阻断）。 */
function ConfirmClearDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onConfirm(): void;
}): React.ReactElement {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="config-clear-dialog">
        <AlertDialogTitle>清除 API Key？</AlertDialogTitle>
        <AlertDialogDescription>
          我确认上游不需要鉴权，清除后工作台无法发起运行
        </AlertDialogDescription>
        <AlertDialogCancel>取消</AlertDialogCancel>
        <AlertDialogAction
          onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
            event.preventDefault();
            onOpenChange(false);
            onConfirm();
          }}
        >
          确认清除
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ModelConfigPanel(): React.ReactElement {
  const form = useConfigForm();
  return (
    <section
      className="rounded-md border border-border bg-surface-raised p-4"
      data-panel="model"
      data-testid="model-config-panel"
    >
      <h3
        tabIndex={-1}
        className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        模型配置
      </h3>
      <p className="mt-0.5 text-meta text-muted">工作台发起运行时使用的模型</p>
      {form.query.isLoading ? (
        <ConfigLoadingState />
      ) : (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <ConfigUrlModelFields
            baseUrl={form.baseUrl}
            model={form.model}
            onBaseUrlChange={form.setBaseUrl}
            onModelChange={form.setModel}
          />
          <ConfigKeySection
            saved={form.saved}
            apiKey={form.apiKey}
            onApiKeyChange={form.setApiKey}
            clearArmed={form.clearArmed}
            onRotate={() => form.setApiKey(' ')}
            onClearOpen={() => form.setConfirmClearOpen(true)}
            fieldError={form.fieldError}
          />
          <ConfigActionsRow
            dirty={form.dirty}
            savePending={form.savePending}
            onSave={form.onSave}
            onUndo={form.undo}
          />
          <ConfigResultRow result={form.result} />
        </div>
      )}
      <ConfirmClearDialog
        open={form.confirmClearOpen}
        onOpenChange={form.setConfirmClearOpen}
        onConfirm={() => form.setClearArmed(true)}
      />
    </section>
  );
}
