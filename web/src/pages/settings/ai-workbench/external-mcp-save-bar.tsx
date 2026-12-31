/**
 * 外部 MCP 工具面板保存区（Phase 4 批 7，02-ui §2.5/§4.2）：全量替换提示 / 100 上限提示、
 * 保存按钮、保存成功状态节点（role="status" tabIndex=-1，可编程聚焦并播报）、失败告警与条件
 * 「刷新」按钮。成功不清空列表/游标/滚动位置。
 */
import * as React from 'react';
import { Button } from '@/components/ui/button';
import { EXTERNAL_MCP_TEXT, GRANTS_MAX, type SaveFailure } from './external-mcp-model';

export interface ExternalMcpSaveBarProps {
  dirty: boolean;
  saving: boolean;
  loadMoreLoading: boolean;
  agentDisabled: boolean;
  selectedCount: number;
  saveStatus: 'idle' | 'success';
  saveError: SaveFailure | null;
  statusRef: React.RefObject<HTMLParagraphElement | null>;
  onSave(): void;
  onRefresh(): void;
}

function SaveStatusNode({
  statusRef,
}: {
  statusRef: React.RefObject<HTMLParagraphElement | null>;
}): React.ReactElement {
  return (
    <p
      ref={statusRef}
      role="status"
      tabIndex={-1}
      data-testid="external-mcp-save-status"
      className="mb-2 text-meta text-success focus-visible:outline-2 focus-visible:outline-focus-ring"
    >
      {EXTERNAL_MCP_TEXT.saveSuccess}
    </p>
  );
}

function SaveErrorAlert({
  saveError,
  onRefresh,
}: {
  saveError: SaveFailure;
  onRefresh(): void;
}): React.ReactElement {
  return (
    <div
      role="alert"
      data-testid="external-mcp-save-error"
      className="mb-2 flex flex-wrap items-center gap-2 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-label text-danger"
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{saveError.message}</span>
      {saveError.canRefresh ? (
        <Button
          variant="secondary"
          size="sm"
          data-testid="external-mcp-save-refresh"
          onClick={onRefresh}
        >
          {EXTERNAL_MCP_TEXT.refresh}
        </Button>
      ) : null}
    </div>
  );
}

function SaveActions({
  disabled,
  saving,
  overLimit,
  onSave,
}: {
  disabled: boolean;
  saving: boolean;
  overLimit: boolean;
  onSave(): void;
}): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span
        data-testid="external-mcp-save-hint"
        className={overLimit ? 'text-meta text-warn' : 'text-hint text-dim'}
      >
        {overLimit ? EXTERNAL_MCP_TEXT.grantsLimit : EXTERNAL_MCP_TEXT.saveReplaces}
      </span>
      <Button
        variant="primary"
        size="md"
        data-testid="external-mcp-save"
        loading={saving}
        loadingLabel={EXTERNAL_MCP_TEXT.saving}
        disabled={disabled}
        onClick={onSave}
      >
        {EXTERNAL_MCP_TEXT.save}
      </Button>
    </div>
  );
}

export function ExternalMcpSaveBar({
  dirty,
  saving,
  loadMoreLoading,
  agentDisabled,
  selectedCount,
  saveStatus,
  saveError,
  statusRef,
  onSave,
  onRefresh,
}: ExternalMcpSaveBarProps): React.ReactElement {
  const overLimit = selectedCount > GRANTS_MAX;
  const disabled = !dirty || saving || loadMoreLoading || agentDisabled || overLimit;
  return (
    <div data-testid="external-mcp-actions" className="mt-3 border-t border-border-soft pt-3">
      {saveStatus === 'success' ? <SaveStatusNode statusRef={statusRef} /> : null}
      {saveError ? <SaveErrorAlert saveError={saveError} onRefresh={onRefresh} /> : null}
      <SaveActions disabled={disabled} saving={saving} overLimit={overLimit} onSave={onSave} />
    </div>
  );
}
