/*
 * 密钥列表容器：加载 2 行骨架、错误重试、空态、有序行。
 * 行顺序与最后启用保护来自 key-actions；操作回调由 key-panel 提供。
 */
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/common/empty-state';
import { ErrorState } from '@/components/common/error-state';
import { LoadingState } from '@/components/common/loading-state';
import type { UpstreamKeyItem } from '../ai-model/types';
import type { ClusterEditor } from './use-cluster-editor';
import { isLastEnabledKey, type KeyTestRowState } from './key-actions';
import { KeyRow } from './key-row';

export function EmptyKeys({ disabled, onAdd }: { disabled: boolean; onAdd: () => void }) {
  return (
    <EmptyState
      compact
      testId="key-empty"
      title="还没有密钥"
      primary={
        <Button variant="secondary" size="sm" disabled={disabled} onClick={onAdd}>
          <Plus aria-hidden className="size-3.5" />
          新增密钥
        </Button>
      }
    />
  );
}

export interface KeyListActions {
  onAdd: () => void;
  onToggle: (item: UpstreamKeyItem) => void;
  onEdit: (item: UpstreamKeyItem) => void;
  onDelete: (item: UpstreamKeyItem) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onTest: (item: UpstreamKeyItem) => void;
}

export function KeyList({
  editor,
  items,
  disabled,
  canTest,
  testStates,
  actions,
}: {
  editor: ClusterEditor;
  items: UpstreamKeyItem[];
  disabled: boolean;
  canTest: boolean;
  testStates: Record<string, KeyTestRowState>;
  actions: KeyListActions;
}) {
  const keys = editor.keys;
  if (keys.isLoading) return <LoadingState variant="form" rows={2} label="正在加载密钥" />;
  if (keys.queryError) {
    return (
      <ErrorState compact message={keys.queryError} onRetry={keys.refetch} retryLabel="重试" />
    );
  }
  if (!items.length) return <EmptyKeys disabled={disabled} onAdd={actions.onAdd} />;
  const busy = keys.mutating || editor.saving;
  return (
    <ul
      aria-label="密钥列表"
      aria-busy={busy || undefined}
      data-testid="key-list"
      className="flex min-w-0 flex-col gap-2"
    >
      {items.map((item, index) => (
        <KeyRow
          key={item.id}
          item={item}
          index={index}
          total={items.length}
          disabled={disabled}
          lastEnabled={isLastEnabledKey(items, item)}
          busy={busy}
          canTest={canTest}
          testState={testStates[String(item.id)]}
          onToggle={actions.onToggle}
          onEdit={actions.onEdit}
          onDelete={actions.onDelete}
          onMove={actions.onMove}
          onTest={actions.onTest}
        />
      ))}
    </ul>
  );
}
