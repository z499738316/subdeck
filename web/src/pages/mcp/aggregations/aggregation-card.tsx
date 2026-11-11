import { ExternalLink, KeyRound, MoreHorizontal, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { McpAggregation } from '@/lib/api-types';
import {
  aggregationError,
  aggregationStatus,
  checkTimeLabel,
  errorText,
  healthLamp,
  publicEndpoint,
} from './aggregation-model';

export interface AggregationCallbacks {
  onEdit: (aggregation: McpAggregation) => void;
  onDelete: (aggregation: McpAggregation) => void;
  onCheck: (aggregation: McpAggregation) => void;
  onToggleEnabled: (aggregation: McpAggregation, enabled: boolean) => void;
  onTokens: (aggregation: McpAggregation) => void;
}

function AggregationCardHeader({
  aggregation,
  updating,
  callbacks,
  compact,
}: {
  aggregation: McpAggregation;
  updating: boolean;
  callbacks: AggregationCallbacks;
  compact?: boolean;
}) {
  const status = aggregationStatus(aggregation);
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="accent">MCP</Badge>
          <Badge tone={aggregation.enabled ? 'success' : 'neutral'}>
            {aggregation.enabled ? '已启用' : '已停用'}
          </Badge>
          <Badge
            tone={
              status.tone === 'ok'
                ? 'success'
                : status.tone === 'warn'
                  ? 'warn'
                  : status.tone === 'error'
                    ? 'danger'
                    : 'neutral'
            }
          >
            {status.label}
          </Badge>
        </div>
        <h3
          className={cn(
            'mt-1 break-all text-title-sm font-semibold text-text',
            compact && 'line-clamp-1',
          )}
          title={compact ? aggregation.name : undefined}
        >
          <Link className="hover:text-accent" to={`/aggregates/mcp/${aggregation.id}`}>
            {aggregation.name}
          </Link>
        </h3>
        <div className="break-all font-mono text-meta text-muted">{aggregation.path}</div>
      </div>
      {compact ? null : (
        <Switch
          checked={aggregation.enabled}
          disabled={updating}
          aria-label={`启用聚合 ${aggregation.name}`}
          onCheckedChange={(checked) => callbacks.onToggleEnabled(aggregation, checked)}
        />
      )}
    </div>
  );
}

function AggregationCardEndpoint({ aggregation }: { aggregation: McpAggregation }) {
  const url = publicEndpoint(aggregation);
  return (
    <div className="mt-2 flex min-w-0 items-center gap-1.5">
      <code className="min-w-0 break-all font-mono text-meta text-text-soft">{url || '—'}</code>
      {url ? (
        <CopyButton
          value={url}
          label="复制聚合地址"
          objectLabel={aggregation.name}
          size="icon-sm"
        />
      ) : null}
    </div>
  );
}

function AggregationCardHealth({ aggregation }: { aggregation: McpAggregation }) {
  const error = errorText(aggregationError(aggregation));
  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusLamp
          status={healthLamp(aggregation.health?.status)}
          label={aggregationStatus(aggregation).label}
        />
        <span className="text-meta text-muted">
          最近检查 {checkTimeLabel(aggregation.health?.lastCheckAt)}
        </span>
      </div>
      {error ? (
        <p className="break-all rounded-sm border border-danger/30 bg-danger-soft/50 px-2 py-1.5 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function AggregationCardActions({
  aggregation,
  checking,
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  callbacks: AggregationCallbacks;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-border-soft pt-2">
      <Button size="sm" variant="ghost" onClick={() => callbacks.onTokens(aggregation)}>
        <KeyRound aria-hidden className="size-3.5" />
        Token
      </Button>
      <Button
        size="sm"
        variant="ghost"
        loading={checking}
        onClick={() => callbacks.onCheck(aggregation)}
      >
        <RefreshCw aria-hidden className="size-3.5" />
        检查
      </Button>
      <Button size="sm" variant="ghost" onClick={() => callbacks.onEdit(aggregation)}>
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
      <Link
        to={`/aggregates/mcp/${aggregation.id}`}
        className="inline-flex h-[28px] items-center gap-1 rounded-sm px-2.5 text-label font-semibold text-accent hover:bg-surface-hover max-lg:h-10"
      >
        查看详情
      </Link>
      <Button
        size="sm"
        variant="ghost"
        aria-label={`删除聚合 ${aggregation.name}`}
        onClick={() => callbacks.onDelete(aggregation)}
      >
        <Trash2 aria-hidden className="size-3.5 text-danger" />
      </Button>
    </div>
  );
}

const CARD_SHELL =
  'sd-card-paper flex min-w-0 flex-col rounded-lg border border-border-soft bg-surface p-3 shadow-panel hover:border-border-control';

/** 紧凑卡「更多」菜单：Token/检查/查看详情/删除，菜单项与原操作一致。 */
function AggregationCardMenu({
  aggregation,
  checking,
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  callbacks: AggregationCallbacks;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${aggregation.name}`}
          data-testid={`action-more-aggregation-${aggregation.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => callbacks.onTokens(aggregation)}>
          <KeyRound aria-hidden className="size-3.5" />
          Token
        </DropdownMenuItem>
        <DropdownMenuItem disabled={checking} onSelect={() => callbacks.onCheck(aggregation)}>
          <RefreshCw aria-hidden className="size-3.5" />
          {checking ? '检查中…' : '检查'}
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to={`/aggregates/mcp/${aggregation.id}`}>
            <ExternalLink aria-hidden className="size-3.5" />
            查看详情
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          aria-label={`删除聚合 ${aggregation.name}`}
          onSelect={() => callbacks.onDelete(aggregation)}
        >
          <Trash2 aria-hidden className="size-3.5" />
          删除聚合
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompactAggregationCard({
  aggregation,
  checking,
  updating,
  callbacks,
  className,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  updating: boolean;
  callbacks: AggregationCallbacks;
  className?: string;
}) {
  return (
    <article
      className={cn(CARD_SHELL, className)}
      data-sd-spotlight
      data-compact="true"
      data-testid={`mcp-aggregation-card-${aggregation.id}`}
    >
      <AggregationCardHeader
        aggregation={aggregation}
        updating={updating}
        callbacks={callbacks}
        compact
      />
      {aggregation.description ? (
        <p className="mt-2 line-clamp-1 break-all text-meta text-muted">
          {aggregation.description}
        </p>
      ) : null}
      <div className="mt-auto pt-3">
        <div className="flex items-center gap-1 border-t border-border-soft pt-2">
          <Button size="sm" variant="ghost" onClick={() => callbacks.onEdit(aggregation)}>
            <Pencil aria-hidden className="size-3.5" />
            编辑
          </Button>
          <div className="ml-auto">
            <AggregationCardMenu
              aggregation={aggregation}
              checking={checking}
              callbacks={callbacks}
            />
          </div>
        </div>
      </div>
    </article>
  );
}

export function AggregationCard({
  aggregation,
  checking,
  updating,
  compact,
  className,
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  updating: boolean;
  compact?: boolean;
  className?: string;
  callbacks: AggregationCallbacks;
}) {
  if (compact) {
    return (
      <CompactAggregationCard
        aggregation={aggregation}
        checking={checking}
        updating={updating}
        callbacks={callbacks}
        className={className}
      />
    );
  }
  return (
    <article
      className={cn(CARD_SHELL, className)}
      data-sd-spotlight
      data-testid={`mcp-aggregation-card-${aggregation.id}`}
    >
      <AggregationCardHeader aggregation={aggregation} updating={updating} callbacks={callbacks} />
      <AggregationCardEndpoint aggregation={aggregation} />
      {aggregation.description ? (
        <p className="mt-2 line-clamp-2 break-all text-meta text-muted">
          {aggregation.description}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-meta text-muted">
        <span>
          成员 {formatNumber(aggregation.enabledServerCount)}/
          {formatNumber(aggregation.serverCount)}
        </span>
        <span>工具 {formatNumber(aggregation.toolCount)}</span>
        <span>
          Token {formatNumber(aggregation.activeTokenCount)}/{formatNumber(aggregation.tokenCount)}
        </span>
      </div>
      <AggregationCardHealth aggregation={aggregation} />
      <AggregationCardActions aggregation={aggregation} checking={checking} callbacks={callbacks} />
    </article>
  );
}
