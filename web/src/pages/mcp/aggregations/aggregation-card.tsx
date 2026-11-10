import { KeyRound, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { StatusLamp } from '@/components/common/status-lamp';
import { formatNumber } from '@/lib/format';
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
}: {
  aggregation: McpAggregation;
  updating: boolean;
  callbacks: AggregationCallbacks;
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
        <h3 className="mt-1 break-all text-title-sm font-semibold text-text">
          <Link className="hover:text-accent" to={`/aggregates/mcp/${aggregation.id}`}>
            {aggregation.name}
          </Link>
        </h3>
        <div className="break-all font-mono text-meta text-muted">{aggregation.path}</div>
      </div>
      <Switch
        checked={aggregation.enabled}
        disabled={updating}
        aria-label={`启用聚合 ${aggregation.name}`}
        onCheckedChange={(checked) => callbacks.onToggleEnabled(aggregation, checked)}
      />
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
    <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-border pt-2">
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

export function AggregationCard({
  aggregation,
  checking,
  updating,
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  updating: boolean;
  callbacks: AggregationCallbacks;
}) {
  return (
    <article
      className="flex flex-col rounded-md border border-border bg-surface p-3 shadow-panel hover:border-border-strong"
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
