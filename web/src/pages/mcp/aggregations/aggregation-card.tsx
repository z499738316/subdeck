import { ExternalLink, History, Pencil, RefreshCw, Server, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { CardFacts } from '@/components/common/card-facts';
import {
  CardActions,
  CardDescLines,
  CardHead,
  CardIdentity,
  CardMeta,
  CardShell,
} from '@/components/common/card-frame';
import { useListBackState } from '@/app/use-list-back-state';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { McpAggregation } from '@/components/mcp/types';
import { ExpiryBadge } from '@/pages/aggregates/aggregate-expiry';
import { effectiveEnabled } from '@/pages/aggregates/aggregate-expiry-model';
import {
  aggregationError,
  aggregationLink,
  aggregationStatus,
  checkTimeLabel,
  errorText,
} from './aggregation-model';

export interface AggregationCallbacks {
  onEdit: (aggregation: McpAggregation) => void;
  onDelete: (aggregation: McpAggregation) => void;
  onCheck: (aggregation: McpAggregation) => void;
  onToggleEnabled: (aggregation: McpAggregation, enabled: boolean) => void;
  onVersions?: (aggregation: McpAggregation) => void;
}

function errorTone(aggregation: McpAggregation): string {
  const status = aggregation.health?.status;
  return status === 'bad' ? 'text-danger' : 'text-warn';
}

function McpManageActions({
  aggregation,
  callbacks,
}: {
  aggregation: McpAggregation;
  callbacks: AggregationCallbacks;
}) {
  return (
    <>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除 MCP 聚合 ${aggregation.name}`}
        title={`删除 MCP 聚合 ${aggregation.name}`}
        onClick={() => callbacks.onDelete(aggregation)}
        data-testid={`action-delete-${aggregation.id}`}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="max-lg:w-10 max-lg:px-0"
        aria-label={`编辑 MCP 聚合 ${aggregation.name}`}
        title={`编辑 MCP 聚合 ${aggregation.name}`}
        onClick={() => callbacks.onEdit(aggregation)}
        data-testid={`action-edit-${aggregation.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className="max-lg:sr-only">编辑</span>
      </Button>
    </>
  );
}

function McpCopyAction({
  aggregation,
  link,
}: {
  aggregation: McpAggregation;
  link: ReturnType<typeof aggregationLink>;
}) {
  return (
    <>
      <CopyButton
        value={link.display}
        label="复制聚合地址"
        objectLabel={aggregation.name}
        variant="ghost"
        size="icon-sm"
        disabled={!link.copyable}
        title={link.copyable ? '复制聚合地址' : link.reason}
        aria-describedby={link.copyable ? undefined : `mcp-url-reason-${aggregation.id}`}
        data-testid={`action-copy-${aggregation.id}`}
      />
      {link.copyable ? null : (
        <span id={`mcp-url-reason-${aggregation.id}`} className="sr-only">
          {link.reason}，无法复制
        </span>
      )}
    </>
  );
}

function McpManageLink({ aggregation }: { aggregation: McpAggregation }) {
  const backState = useListBackState();
  return (
    <Button
      asChild
      variant="ghost"
      size="icon-sm"
      aria-label={`管理 MCP 聚合 ${aggregation.name}`}
      title="管理"
    >
      <Link
        to={`/aggregates/mcp/${aggregation.id}`}
        state={backState}
        data-testid={`action-manage-${aggregation.id}`}
      >
        <ExternalLink aria-hidden className="size-4" />
      </Link>
    </Button>
  );
}

function McpVersionsAction({
  aggregation,
  callbacks,
}: {
  aggregation: McpAggregation;
  callbacks: AggregationCallbacks;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`版本历史 ${aggregation.name}`}
      title="版本历史"
      onClick={() => callbacks.onVersions?.(aggregation)}
      data-testid={`action-versions-${aggregation.id}`}
    >
      <History aria-hidden className="size-4" />
    </Button>
  );
}

function McpCardLeftActions({
  aggregation,
  checking,
  callbacks,
  link,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  callbacks: AggregationCallbacks;
  link: ReturnType<typeof aggregationLink>;
}) {
  return (
    <>
      <McpCopyAction aggregation={aggregation} link={link} />
      <Button
        variant="ghost"
        size="icon-sm"
        loading={checking}
        aria-label={`检查 MCP 聚合 ${aggregation.name}`}
        title="检查"
        onClick={() => callbacks.onCheck(aggregation)}
        data-testid={`action-check-${aggregation.id}`}
      >
        {checking ? undefined : <RefreshCw aria-hidden className="size-4" />}
      </Button>
      <McpManageLink aggregation={aggregation} />
      <McpVersionsAction aggregation={aggregation} callbacks={callbacks} />
    </>
  );
}

function McpCardActions({
  aggregation,
  checking,
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  callbacks: AggregationCallbacks;
}) {
  const link = aggregationLink(aggregation);
  return (
    <CardActions
      testId={`card-actions-${aggregation.id}`}
      left={
        <McpCardLeftActions
          aggregation={aggregation}
          checking={checking}
          callbacks={callbacks}
          link={link}
        />
      }
      right={<McpManageActions aggregation={aggregation} callbacks={callbacks} />}
    />
  );
}

function McpCardHeader({
  aggregation,
  callbacks,
  updating,
  now,
}: {
  aggregation: McpAggregation;
  callbacks: AggregationCallbacks;
  updating: boolean;
  now: number;
}) {
  const displayPath = aggregationLink(aggregation).display || '暂无公开路径';
  const error = errorText(aggregationError(aggregation));
  const secondLine = error || aggregation.description || '';
  const membersLine = `成员 ${formatNumber(aggregation.enabledServerCount)}/${formatNumber(aggregation.serverCount)} · 工具 ${formatNumber(aggregation.toolCount)} · Token ${formatNumber(aggregation.activeTokenCount)}/${formatNumber(aggregation.tokenCount)}`;
  const checked = effectiveEnabled(aggregation.enabled, aggregation.expiresAt, now);
  return (
    <>
      <CardHead
        left={
          <>
            <Badge tone="accent" className="shrink-0">
              MCP 聚合
            </Badge>
            <ExpiryBadge
              id={aggregation.id}
              expiresAt={aggregation.expiresAt}
              enabled={aggregation.enabled}
              now={now}
            />
          </>
        }
        right={
          <Switch
            hitArea="card"
            checked={checked}
            disabled={updating}
            aria-label={`${checked ? '停用' : '启用'} MCP 聚合 ${aggregation.name}`}
            onCheckedChange={(next) => callbacks.onToggleEnabled(aggregation, next === true)}
            data-testid={`action-toggle-${aggregation.id}`}
          />
        }
      />
      <CardIdentity
        icon={<IconPod kind="mcp" size={40} icon={Server} />}
        title={aggregation.name}
        path={displayPath}
        pathTitle={displayPath}
      />
      <CardDescLines title={[membersLine, secondLine].filter(Boolean).join('\n')}>
        <span className="block truncate">{membersLine}</span>
        {secondLine ? (
          <span className={cn('block truncate', error && errorTone(aggregation))}>
            {secondLine}
          </span>
        ) : null}
      </CardDescLines>
    </>
  );
}

function McpCardFacts({ aggregation }: { aggregation: McpAggregation }) {
  return (
    <CardFacts
      items={[
        {
          label: '成员',
          value: `${formatNumber(aggregation.enabledServerCount)}/${formatNumber(aggregation.serverCount)}`,
        },
        { label: '工具', value: formatNumber(aggregation.toolCount) },
        {
          label: 'Token',
          value: `${formatNumber(aggregation.activeTokenCount)}/${formatNumber(aggregation.tokenCount)}`,
        },
      ]}
      testId={`card-facts-${aggregation.id}`}
    />
  );
}

function McpAggregateCardBody({
  aggregation,
  callbacks,
  updating,
  now,
}: {
  aggregation: McpAggregation;
  callbacks: AggregationCallbacks;
  updating: boolean;
  now: number;
}) {
  return (
    <>
      <McpCardHeader
        aggregation={aggregation}
        callbacks={callbacks}
        updating={updating}
        now={now}
      />
      <McpCardFacts aggregation={aggregation} />
    </>
  );
}

/** MCP 聚合卡（2.4.0）：与普通聚合同一外框，内容按 MCP 定制；Token/成员/工具只在详情页。 */
export function AggregationCard({
  aggregation,
  checking,
  updating,
  now = Date.now(),
  callbacks,
}: {
  aggregation: McpAggregation;
  checking: boolean;
  updating: boolean;
  /** 页面统一的到期时钟；缺省取渲染时刻。 */
  now?: number;
  callbacks: AggregationCallbacks;
}) {
  const status = aggregationStatus(aggregation);
  const checked = effectiveEnabled(aggregation.enabled, aggregation.expiresAt, now);
  const checkText = `最近检查 ${checkTimeLabel(aggregation.health?.lastCheckAt)}`;
  return (
    <CardShell
      label={`${aggregation.name} MCP 聚合`}
      testId={`card-mcp-${aggregation.id}`}
      kind="mcp"
    >
      <McpAggregateCardBody
        aggregation={aggregation}
        callbacks={callbacks}
        updating={updating}
        now={now}
      />
      <CardMeta title={`${checked ? status.label : '停用'} · ${checkText}`}>
        <StatusChip
          tone={
            checked
              ? status.tone === 'ok'
                ? 'success'
                : status.tone === 'error'
                  ? 'danger'
                  : 'warn'
              : 'neutral'
          }
        >
          {checked ? status.label : '停用'}
        </StatusChip>
        <span className="truncate">{checkText}</span>
      </CardMeta>
      <McpCardActions aggregation={aggregation} checking={checking} callbacks={callbacks} />
    </CardShell>
  );
}
