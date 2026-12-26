/**
 * 输入区内部件（批次 4 收尾拆分，02-ui §6.2）：引用标记、发送/停止切换、
 * 错误与余量行。拆分自 composer.tsx（只挪结构，不改文案与 testid）。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { X } from 'lucide-react';

export interface ComposerError {
  message: string;
  action?: 'settings' | 'clear-reference';
}

/** 引用标记：显示引用对象与移除按钮（T17-09：名称只显示不提交）。 */
export function ReferenceChip({
  label,
  id,
  onRemove,
}: {
  label: string;
  id: string;
  onRemove(): void;
}): React.ReactElement {
  return (
    <div
      className="mb-1 inline-flex items-center gap-1 rounded-sm bg-surface-hover px-2 py-0.5 text-meta"
      data-testid="reference-chip"
    >
      <span>
        引用：{label}「{id}」
      </span>
      <button
        type="button"
        aria-label="移除引用"
        onClick={onRemove}
        className="inline-flex size-6 items-center justify-center rounded-sm hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        <X aria-hidden className="size-3" />
      </button>
    </div>
  );
}

/** 发送/停止切换（L6：运行中变停止）。 */
export function SendOrStopButton({
  running,
  sendDisabled,
  onSend,
  onStop,
}: {
  running: boolean;
  sendDisabled: boolean;
  onSend(): void;
  onStop(): void;
}): React.ReactElement {
  if (running) {
    return (
      <Button
        variant="secondary"
        aria-label="停止运行"
        onClick={onStop}
        className="size-11 shrink-0 p-0"
        data-testid="composer-stop"
      >
        <span aria-hidden>■</span>
      </Button>
    );
  }
  return (
    <Button
      aria-label="发送"
      onClick={onSend}
      disabled={sendDisabled}
      className="size-11 shrink-0 p-0"
      data-testid="composer-send"
    >
      <span aria-hidden>➤</span>
    </Button>
  );
}

/** 错误与余量行：错误固定文案 + 「去配置」入口；余量 <1000 时提示。 */
export function ComposerFooter({
  error,
  remaining,
}: {
  error: ComposerError | null;
  remaining: number;
}): React.ReactElement {
  return (
    <div className="mt-0.5 flex items-center justify-between">
      <div className="min-h-[20px]" aria-live="assertive">
        {error !== null ? (
          <p role="alert" className="text-meta text-danger" data-testid="composer-error">
            {error.message}
            {error.action === 'settings' ? (
              <Button
                variant="link"
                size="sm"
                className="ml-1 px-0"
                onClick={() =>
                  window.location.assign('#/settings?section=ai-workbench&panel=model')
                }
                data-testid="composer-go-settings"
              >
                去配置
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>
      {remaining < 1_000 ? (
        <span className="text-meta text-dim">还可输入 {remaining} 字</span>
      ) : null}
    </div>
  );
}
