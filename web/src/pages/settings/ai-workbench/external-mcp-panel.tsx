/**
 * 设置页「外部 MCP 工具」面板（Phase 4 批 7，02-ui §1/§2）：独立面板
 * data-panel="external-mcp"（roles 之后），角色下拉仅启用角色、四态、分组列表、
 * 保存区与 DirtyGuardDialog；深链聚焦由设置分区统一处理（h3 tabIndex=-1）。
 */
import * as React from 'react';
import { DirtyGuardDialog } from '@/components/common/dirty-guard-dialog';
import { EmptyState } from '@/components/common/empty-state';
import { InlineError } from '@/components/common/inline-error';
import { TruncationNote } from '@/components/common/truncation-note';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { EXTERNAL_MCP_TEXT, groupExternalServers, loadFailureMessage } from './external-mcp-model';
import { ExternalMcpGroups } from './external-mcp-groups';
import { ExternalMcpSaveBar } from './external-mcp-save-bar';
import { useExternalMcp } from './use-external-mcp';

function PanelLoading(): React.ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      data-testid="external-mcp-loading"
      className="mt-3 space-y-2"
    >
      <span className="sr-only">{EXTERNAL_MCP_TEXT.loading}</span>
      <div className="sd-skeleton h-9 w-full" />
      <div className="sd-skeleton h-9 w-full" />
      <div className="sd-skeleton h-9 w-full" />
    </div>
  );
}

function ExternalMcpHeader({ titleRef }: { titleRef: React.RefObject<HTMLHeadingElement | null> }) {
  return (
    <>
      <h3
        id="external-mcp-title"
        ref={titleRef}
        tabIndex={-1}
        className="text-base font-semibold focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        {EXTERNAL_MCP_TEXT.title}
      </h3>
      <p className="mt-0.5 text-meta text-muted">{EXTERNAL_MCP_TEXT.description}</p>
    </>
  );
}

function RoleRow({ model }: { model: ReturnType<typeof useExternalMcp> }): React.ReactElement {
  if (model.enabledRoles.length === 0) {
    return (
      <p data-testid="external-mcp-no-roles" className="mt-3 text-hint text-dim">
        {EXTERNAL_MCP_TEXT.roleDisabledHint}
      </p>
    );
  }
  const showHint = model.hasDisabledRoles || model.agentDisabled;
  return (
    <div className="mt-3 flex flex-col gap-1 md:flex-row md:flex-wrap md:items-end md:gap-3">
      <label htmlFor="external-mcp-role" className="text-label text-text-soft">
        {EXTERNAL_MCP_TEXT.roleLabel}
      </label>
      <NativeSelect
        id="external-mcp-role"
        data-testid="external-mcp-role"
        ref={model.selectRef}
        className="w-full md:w-72"
        value={model.selectedAgentId === undefined ? '' : String(model.selectedAgentId)}
        disabled={model.saving}
        aria-describedby={showHint ? 'external-mcp-role-hint' : undefined}
        onChange={(event) => model.requestSwitchRole(Number(event.target.value))}
      >
        {model.enabledRoles.map((role) => (
          <option key={role.id} value={String(role.id)}>
            {role.name}
          </option>
        ))}
      </NativeSelect>
      {showHint ? (
        <p
          id="external-mcp-role-hint"
          data-testid="external-mcp-role-hint"
          className="text-hint text-dim"
        >
          {EXTERNAL_MCP_TEXT.roleDisabledHint}
        </p>
      ) : null}
    </div>
  );
}

function PanelRoleSection({
  model,
}: {
  model: ReturnType<typeof useExternalMcp>;
}): React.ReactElement {
  if (model.rolesQuery.isLoading) return <PanelLoading />;
  if (model.rolesQuery.isError) {
    return (
      <div className="mt-3">
        <InlineError
          testId="external-mcp-load-error"
          message={loadFailureMessage(model.rolesQuery.error)}
          onRetry={() => void model.rolesQuery.refetch()}
        />
      </div>
    );
  }
  return <RoleRow model={model} />;
}

function PanelListNotices({
  model,
}: {
  model: ReturnType<typeof useExternalMcp>;
}): React.ReactElement {
  return (
    <>
      {model.skippedFirstPage?.truncatedServers ? (
        <div className="mt-2">
          <TruncationNote testId="external-mcp-truncated">
            {EXTERNAL_MCP_TEXT.truncatedServers}
          </TruncationNote>
        </div>
      ) : null}
      {model.skippedFirstPage !== null && model.servers.length > 0 ? (
        <p data-testid="external-mcp-third-party" className="mt-2 text-hint text-dim">
          {EXTERNAL_MCP_TEXT.thirdParty}
        </p>
      ) : null}
    </>
  );
}

function PanelEmpty({ isEmpty }: { isEmpty: boolean }): React.ReactElement | null {
  if (!isEmpty) return null;
  return (
    <div className="mt-3">
      <EmptyState
        compact
        testId="external-mcp-empty"
        title={EXTERNAL_MCP_TEXT.emptyTitle}
        primary={
          <Button asChild variant="secondary" size="sm">
            <a href="#/mcp" data-testid="external-mcp-go-mcp">
              {EXTERNAL_MCP_TEXT.goMcp}
            </a>
          </Button>
        }
      />
    </div>
  );
}

function PanelListError({
  model,
  listError,
}: {
  model: ReturnType<typeof useExternalMcp>;
  listError: boolean;
}): React.ReactElement | null {
  if (!listError) return null;
  return (
    <div className="mt-3">
      <InlineError
        testId="external-mcp-load-error"
        message={loadFailureMessage(model.firstQuery.error)}
        onRetry={() => void model.firstQuery.refetch()}
      />
    </div>
  );
}

function PanelGroupsAndSave({
  model,
}: {
  model: ReturnType<typeof useExternalMcp>;
}): React.ReactElement {
  const groups = groupExternalServers(model.servers, model.items, model.nextCursor);
  return (
    <>
      <ExternalMcpGroups
        groups={groups}
        selectedOf={model.selectedOf}
        selectedCount={model.selectedCount}
        saving={model.saving}
        agentDisabled={model.agentDisabled}
        onToggle={model.selectTool}
        nextCursor={model.nextCursor}
        loadMoreLoading={model.loadMoreLoading}
        loadMoreError={model.loadMoreError}
        onLoadMore={() => void model.loadMore()}
      />
      <ExternalMcpSaveBar
        dirty={model.dirty}
        saving={model.saving}
        loadMoreLoading={model.loadMoreLoading}
        agentDisabled={model.agentDisabled}
        selectedCount={model.selectedCount}
        saveStatus={model.saveStatus}
        saveError={model.saveError}
        statusRef={model.statusRef}
        onSave={() => void model.save()}
        onRefresh={model.refresh}
      />
    </>
  );
}

export function ExternalMcpPanel(): React.ReactElement {
  const model = useExternalMcp();
  React.useEffect(() => {
    if (model.pendingFocus === 'status' && model.saveStatus === 'success') {
      model.statusRef.current?.focus({ preventScroll: true });
      model.finishFocus();
    } else if (model.pendingFocus === 'role') {
      const target = model.selectRef.current ?? model.titleRef.current;
      target?.focus({ preventScroll: true });
      model.finishFocus();
    }
  }, [model]);
  const rolesLoading = model.rolesQuery.isLoading;
  const rolesError = model.rolesQuery.isError;
  const noEnabledRoles = model.rolesQuery.isSuccess && model.enabledRoles.length === 0;
  const listLoadingProfile = !rolesLoading && !rolesError && !noEnabledRoles;
  const listLoading = listLoadingProfile && (model.firstQuery.isLoading || !model.skippedFirstPage);
  const listError =
    listLoadingProfile && model.firstQuery.isError && model.skippedFirstPage === null;
  const hasServers = model.skippedFirstPage !== null && model.servers.length > 0;
  const isEmpty =
    listLoadingProfile &&
    model.skippedFirstPage !== null &&
    model.servers.length === 0 &&
    !model.firstQuery.isError;
  return (
    <section
      data-panel="external-mcp"
      data-testid="external-mcp-panel"
      aria-labelledby="external-mcp-title"
      className="rounded-md border border-border bg-surface-raised p-4"
    >
      <ExternalMcpHeader titleRef={model.titleRef} />
      <PanelRoleSection model={model} />
      <PanelListNotices model={model} />
      {listLoading ? <PanelLoading /> : null}
      <PanelListError model={model} listError={listError} />
      <PanelEmpty isEmpty={isEmpty} />
      {hasServers && !listLoading && !listError ? <PanelGroupsAndSave model={model} /> : null}
      <DirtyGuardDialog
        open={model.guardOpen}
        onStay={model.stayGuard}
        onDiscard={model.discardGuard}
      />
    </section>
  );
}
