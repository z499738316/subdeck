import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { McpExportDialog } from '@/components/mcp/export-dialog';
import { McpTokenDialog } from '@/components/mcp/token-dialog';
import { McpToolsDialog } from '@/components/mcp/tools-dialog';
import type { McpEndpointRef } from '@/components/mcp/types';
import type { McpAggregation } from '@/components/mcp/types';
import { formatNumber } from '@/lib/format';
import type { AggregationMember } from './aggregation-model';

export type EndpointDialogKind = 'tools' | 'tokens' | 'export';

export function AggregationEndpointDialogs({
  endpoint,
  kind,
  onClose,
}: {
  endpoint: McpEndpointRef;
  kind: EndpointDialogKind;
  onClose: () => void;
}) {
  return (
    <>
      <McpToolsDialog
        open={kind === 'tools'}
        onOpenChange={(next) => !next && onClose()}
        endpoint={endpoint}
      />
      <McpTokenDialog
        open={kind === 'tokens'}
        onOpenChange={(next) => !next && onClose()}
        endpoint={endpoint}
      />
      <McpExportDialog
        open={kind === 'export'}
        onOpenChange={(next) => !next && onClose()}
        endpoint={endpoint}
      />
    </>
  );
}

export function DeleteAggregationConfirm({
  target,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  target: McpAggregation | null;
  pending: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={Boolean(target)}
      onOpenChange={(next) => !next && onClose()}
      title="删除 MCP 聚合？"
      description={`「${target?.name ?? ''}」的公开地址会立即 404，${formatNumber(
        target?.serverCount,
      )} 个成员、${formatNumber(target?.tokenCount)} 个 Token 与全部工具开关一并删除；此操作不可恢复。`}
      tone="danger"
      confirmLabel="删除聚合"
      requireCheckbox="我了解公开地址立即失效且成员与 Token 全部删除"
      loading={pending}
      error={error}
      onConfirm={onConfirm}
    />
  );
}

export function DeleteMemberConfirm({
  target,
  pending,
  error,
  onClose,
  onConfirm,
}: {
  target: AggregationMember | null;
  pending: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      open={Boolean(target)}
      onOpenChange={(next) => !next && onClose()}
      title="删除聚合成员？"
      description={`「${target?.name ?? ''}」的工具缓存与聚合工具开关会被删除，公开工具列表立即变化；此操作不可恢复。`}
      tone="danger"
      confirmLabel="删除成员"
      requireCheckbox="我了解该成员的工具将从聚合中移除"
      loading={pending}
      error={error}
      onConfirm={onConfirm}
    />
  );
}
