import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  ResourceSaveState,
  type ResourceEditorSaveAction,
  type ResourceEditorSaveState,
} from './resource-editor-header';

/**
 * 统一保存条（02-ui §3.1.2）：左侧类型统计，右侧保存状态与保存。
 * 页面编辑器把统计/状态放在页头（单一保存入口，遵循 00-request 最新用户反馈
 * 「删除底部重复保存、底部状态条不再显示」）；Sheet 变体用本组件作为页脚保存条。
 */
export interface ResourceSaveBarProps {
  stats?: ReactNode;
  state?: ResourceEditorSaveState;
  save?: ResourceEditorSaveAction;
  cancel?: { onClick: () => void; label?: string; disabled?: boolean };
  testId?: string;
  className?: string;
}

export function ResourceSaveBar({
  stats,
  state,
  save,
  cancel,
  testId = 'resource-save-bar',
  className,
}: ResourceSaveBarProps) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'sticky bottom-[calc(var(--layout-bottomnav)+env(safe-area-inset-bottom))] z-[var(--z-sticky)] flex min-w-0 flex-wrap items-center gap-2 border-t border-border-soft bg-surface px-4 py-3 lg:bottom-0',
        className,
      )}
    >
      {stats ? (
        <div className="min-w-0 flex-1 truncate font-mono text-meta text-muted">{stats}</div>
      ) : null}
      {state ? <ResourceSaveState state={state} className="ml-auto" /> : null}
      {cancel ? (
        <Button variant="secondary" size="sm" disabled={cancel.disabled} onClick={cancel.onClick}>
          {cancel.label ?? '取消'}
        </Button>
      ) : null}
      {save ? (
        <Button
          variant="primary"
          size="sm"
          loading={save.loading}
          disabled={save.disabled}
          title={save.title}
          onClick={save.onClick}
          data-testid={save.testId ?? 'action-save-resource'}
        >
          {save.label ?? '保存'}
        </Button>
      ) : null}
    </div>
  );
}
