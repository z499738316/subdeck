/**
 * 外部 MCP 工具分组列表（Phase 4 批 7，02-ui §2.4）：服务器分组 fieldset、无缓存提示、
 * 工具行（40×40 复选 label + 纯文本 title/description + 「上游只读」徽标或 9 类原因 +
 * >60 码点折叠展开）与加载更多/行内错误。第三方文本一律 React 文本节点。
 */
import * as React from 'react';
import { InlineError } from '@/components/common/inline-error';
import { TypeBadge } from '@/components/common/type-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { externalReasonLabel } from '@/lib/ai-workbench-external-labels';
import {
  EXTERNAL_MCP_TEXT,
  descriptionNeedsFold,
  itemKey,
  loadFailureMessage,
  type ExternalServerGroup,
  type ExternalToolItem,
} from './external-mcp-model';

const SUPPORTED_TRANSPORTS = new Set(['http', 'sse', 'ws']);

interface ToolRowProps {
  item: ExternalToolItem;
  selected: boolean;
  selectedCount: number;
  saving: boolean;
  agentDisabled: boolean;
  onToggle(item: ExternalToolItem, next: boolean): void;
}

function ToolDescription({
  description,
  title,
}: {
  description: string;
  title: string;
}): React.ReactElement | null {
  const [expanded, setExpanded] = React.useState(false);
  const descId = React.useId();
  if (!description) return null;
  const fold = descriptionNeedsFold(description);
  const collapsed = fold && !expanded;
  return (
    <>
      <p
        id={descId}
        data-testid="external-tool-description"
        className={
          collapsed
            ? 'mt-0.5 line-clamp-2 break-words text-meta text-muted [overflow-wrap:anywhere]'
            : 'mt-0.5 whitespace-pre-wrap break-words text-meta text-muted [overflow-wrap:anywhere]'
        }
      >
        {description}
      </p>
      {fold ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="external-tool-desc-toggle"
          aria-expanded={expanded}
          aria-controls={descId}
          aria-label={`${expanded ? EXTERNAL_MCP_TEXT.collapse : EXTERNAL_MCP_TEXT.expand}「${title}」的说明`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? EXTERNAL_MCP_TEXT.collapse : EXTERNAL_MCP_TEXT.expand}
        </Button>
      ) : null}
    </>
  );
}

function ToolRow({
  item,
  selected,
  selectedCount,
  saving,
  agentDisabled,
  onToggle,
}: ToolRowProps): React.ReactElement {
  const checkboxId = React.useId();
  const reasonId = React.useId();
  const disabled =
    !item.available || saving || agentDisabled || (!selected && selectedCount >= 100);
  const reasonText = externalReasonLabel(item.unavailableReason);
  return (
    <li
      data-testid="external-tool-row"
      data-server-id={item.serverId}
      className="flex items-start gap-2 border-t border-border-soft px-3 py-2 first:border-t-0"
    >
      <label
        htmlFor={checkboxId}
        className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xs"
      >
        <Checkbox
          id={checkboxId}
          data-testid="external-tool-checkbox"
          aria-label={`授权 ${item.title}`}
          checked={selected}
          disabled={disabled}
          aria-describedby={item.available ? undefined : reasonId}
          onCheckedChange={(checked) => {
            if (!disabled) onToggle(item, checked === true);
          }}
        />
      </label>
      <div className="min-w-0 flex-1 py-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            data-testid="external-tool-title"
            className="min-w-0 break-words text-sm text-text [overflow-wrap:anywhere]"
          >
            {item.title}
          </span>
          {item.available ? (
            <Badge tone="success">{EXTERNAL_MCP_TEXT.readonlyBadge}</Badge>
          ) : (
            <span
              id={reasonId}
              data-testid="external-tool-reason"
              className="text-meta text-warn [overflow-wrap:anywhere]"
            >
              {reasonText}
            </span>
          )}
        </div>
        <ToolDescription description={item.description} title={item.title} />
      </div>
    </li>
  );
}

interface ServerGroupProps {
  group: ExternalServerGroup;
  selectedOf(item: ExternalToolItem): boolean;
  selectedCount: number;
  saving: boolean;
  agentDisabled: boolean;
  onToggle(item: ExternalToolItem, next: boolean): void;
}

function ServerGroupView({
  group,
  selectedOf,
  selectedCount,
  saving,
  agentDisabled,
  onToggle,
}: ServerGroupProps): React.ReactElement {
  const { server, tools } = group;
  const supported = SUPPORTED_TRANSPORTS.has(server.transport);
  return (
    <fieldset
      data-testid="external-server-group"
      data-server-id={server.serverId}
      className="min-w-0 rounded-sm border border-border-soft bg-surface"
    >
      <legend className="sr-only">服务器「{server.name}」的外部工具</legend>
      <div className="flex flex-wrap items-center gap-2 bg-surface-sunken px-3 py-2">
        <span className="min-w-0 break-words text-sm font-medium text-text [overflow-wrap:anywhere]">
          {server.name}
        </span>
        <TypeBadge code={server.transport} />
        <span className={server.enabled ? 'text-meta text-muted' : 'text-meta text-warn'}>
          {server.enabled ? EXTERNAL_MCP_TEXT.serverEnabled : EXTERNAL_MCP_TEXT.serverDisabled}
        </span>
        {!supported ? (
          <span className="text-meta text-warn">{EXTERNAL_MCP_TEXT.transportUnsupported}</span>
        ) : null}
      </div>
      {server.cacheState !== 'ready' ? (
        <p data-testid="external-server-cache-note" className="px-3 py-2 text-meta text-muted">
          {EXTERNAL_MCP_TEXT.noCache}
        </p>
      ) : null}
      {tools.length > 0 ? (
        <ul aria-label={`${server.name} 的工具`} className="min-w-0">
          {tools.map((item) => (
            <ToolRow
              key={itemKey(item.serverId, item.toolName)}
              item={item}
              selected={selectedOf(item)}
              selectedCount={selectedCount}
              saving={saving}
              agentDisabled={agentDisabled}
              onToggle={onToggle}
            />
          ))}
        </ul>
      ) : null}
    </fieldset>
  );
}

export interface ExternalMcpGroupsProps {
  groups: ExternalServerGroup[];
  selectedOf(item: ExternalToolItem): boolean;
  selectedCount: number;
  saving: boolean;
  agentDisabled: boolean;
  onToggle(item: ExternalToolItem, next: boolean): void;
  nextCursor: string | null;
  loadMoreLoading: boolean;
  loadMoreError: unknown;
  onLoadMore(): void;
}

export function ExternalMcpGroups({
  groups,
  selectedOf,
  selectedCount,
  saving,
  agentDisabled,
  onToggle,
  nextCursor,
  loadMoreLoading,
  loadMoreError,
  onLoadMore,
}: ExternalMcpGroupsProps): React.ReactElement {
  return (
    <div data-testid="external-mcp-groups" className="mt-3 space-y-3">
      {groups.map((group) => (
        <ServerGroupView
          key={group.server.serverId}
          group={group}
          selectedOf={selectedOf}
          selectedCount={selectedCount}
          saving={saving}
          agentDisabled={agentDisabled}
          onToggle={onToggle}
        />
      ))}
      {nextCursor !== null ? (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            size="sm"
            data-testid="external-mcp-load-more"
            loading={loadMoreLoading}
            loadingLabel={EXTERNAL_MCP_TEXT.loading}
            disabled={loadMoreLoading || saving}
            onClick={onLoadMore}
          >
            {EXTERNAL_MCP_TEXT.loadMore}
          </Button>
        </div>
      ) : null}
      {loadMoreError ? (
        <InlineError
          testId="external-mcp-load-more-error"
          message={loadFailureMessage(loadMoreError)}
          onRetry={onLoadMore}
        />
      ) : null}
    </div>
  );
}
