/*
 * 订阅聚合「规则配置 / 完整配置」编辑器分区：摘要、未知键提示、后端 422 行错误与模板编辑入口。
 * 模板行在弹窗内编辑，确定后写回表单；取消丢弃，不在此处发起网络请求。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import type { Aggregate } from './aggregate-types';
import type { AggregateFormState } from './aggregate-model';
import { Alert } from './ui-bits';
import { FullConfigTemplateDialog } from './full-config-template-dialog';
import {
  fullConfigErrorLines,
  fullConfigSummaryText,
  fullConfigUnknownCount,
  type FullConfigTemplateRow,
} from './full-config-model';

type Patch = (next: Partial<AggregateFormState>) => void;

export interface AggregateFullConfigFieldsProps {
  form: AggregateFormState;
  patch: Patch;
  existing?: Aggregate | null;
  saving?: boolean;
  rowErrors?: Record<string, string>;
}

function restoreEditFocus(editButtonRef: React.RefObject<HTMLButtonElement | null>) {
  return (event: Event) => {
    const target = editButtonRef.current;
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
}

function UnknownKeysAlert({ count }: { count: number }) {
  if (!count) return null;
  return (
    <Alert tone="warn" title="有无法识别的客户端模板">
      {`有 ${count} 个模板键无法识别，保存后会移除。`}
    </Alert>
  );
}

function ServerRowErrorsAlert({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <Alert tone="danger" title="完整配置模板有误">
      <ul className="list-disc pl-4">
        {lines.map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </Alert>
  );
}

function writeBackFullConfig(patch: Patch, nextRows: FullConfigTemplateRow[], close: () => void) {
  patch({ fullConfigTemplates: nextRows });
  close();
}

export function AggregateFullConfigFields({
  form,
  patch,
  existing,
  saving,
  rowErrors,
}: AggregateFullConfigFieldsProps) {
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const editButtonRef = React.useRef<HTMLButtonElement>(null);
  const rows = form.fullConfigTemplates;
  const errorLines = fullConfigErrorLines(rowErrors ?? {});
  const closeDialog = () => setDialogOpen(false);
  const handleConfirm = (nextRows: FullConfigTemplateRow[]) =>
    writeBackFullConfig(patch, nextRows, closeDialog);
  return (
    <section
      aria-labelledby="full-config-title"
      aria-describedby="full-config-desc"
      data-testid="full-config-fields"
      className="border-t border-border-soft pt-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="full-config-title" className="text-label font-semibold text-text">
            规则配置 / 完整配置
          </h3>
          <p id="full-config-desc" className="text-hint text-dim">
            按客户端配置通用 raw 模板；未配置的客户端访问完整配置链接返回 404。
          </p>
        </div>
        <Button
          ref={editButtonRef}
          variant="secondary"
          size="sm"
          data-testid="action-full-config-edit"
          disabled={saving}
          onClick={() => setDialogOpen(true)}
        >
          编辑模板
        </Button>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        <p data-testid="full-config-summary" className="break-words text-hint text-dim">
          {fullConfigSummaryText(rows)}
        </p>
        <UnknownKeysAlert count={fullConfigUnknownCount(existing?.config)} />
        <ServerRowErrorsAlert lines={errorLines} />
      </div>
      {dialogOpen ? (
        <FullConfigTemplateDialog
          rows={rows}
          initialErrors={rowErrors}
          onConfirm={handleConfirm}
          onCancel={closeDialog}
          onCloseAutoFocus={restoreEditFocus(editButtonRef)}
        />
      ) : null}
    </section>
  );
}
