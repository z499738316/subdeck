import {
  Download,
  HeartPulse,
  History,
  KeyRound,
  Pencil,
  RefreshCw,
  Users,
  Wrench,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { CopyButton } from '@/components/common/copy-button';
import { PageHeader } from '@/components/common/page-header';
import { shouldInterceptBackClick } from '@/components/common/page-header-model';
import { useEditorBack } from '@/app/use-editor-back';
import { SectionPanel } from '@/components/common/section-panel';
import { StatStrip } from '@/components/common/page-toolbar';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { formatNumber } from '@/lib/format';
import { warningText } from '@/lib/warning-text';
import type { McpAggregation } from '@/components/mcp/types';
import {
  aggregationError,
  aggregationLink,
  aggregationStatus,
  checkTimeLabel,
  errorText,
  publicEndpoint,
  type AggregationMember,
} from './aggregation-model';

interface HeaderActionsProps {
  aggregation: McpAggregation;
  checking: boolean;
  onTokens: () => void;
  onExport: () => void;
  onEdit: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onCheck: () => void;
  onVersions: () => void;
}

function AggregationHeaderActions({
  aggregation,
  checking,
  onTokens,
  onExport,
  onEdit,
  onToggleEnabled,
  onCheck,
  onVersions,
}: HeaderActionsProps) {
  const link = aggregationLink(aggregation);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <CopyButton
        value={link.display}
        label="复制聚合地址"
        objectLabel={aggregation.name}
        disabled={!link.copyable}
        title={link.copyable ? '复制聚合地址' : link.reason}
      />
      <Button size="sm" variant="secondary" onClick={onTokens}>
        <KeyRound aria-hidden className="size-3.5" />
        Token 管理
      </Button>
      <Button size="sm" variant="secondary" onClick={onExport}>
        <Download aria-hidden className="size-3.5" />
        导出
      </Button>
      <Button size="sm" variant="secondary" onClick={onEdit}>
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
      <Button size="sm" variant="secondary" loading={checking} onClick={onCheck}>
        <RefreshCw aria-hidden className="size-3.5" />
        检查聚合
      </Button>
      <Button size="sm" variant="secondary" onClick={onVersions} data-testid="action-mcp-versions">
        <History aria-hidden className="size-3.5" />
        版本历史
      </Button>
      <label
        htmlFor="aggregation-enabled"
        className="flex h-10 items-center gap-2 rounded-sm border border-border-soft px-2 text-meta text-muted"
      >
        启用
        <Switch
          id="aggregation-enabled"
          checked={aggregation.enabled}
          aria-label="启用该聚合"
          onCheckedChange={onToggleEnabled}
        />
      </label>
    </div>
  );
}

export function AggregationDetailHeader(props: HeaderActionsProps & { backTo: string }) {
  const back = useEditorBack(props.backTo);
  return (
    <PageHeader
      title={
        <span className="flex items-center gap-3">
          <IconPod kind="mcp" size={40} icon={Wrench} />
          <span className="min-w-0 truncate">{props.aggregation.name}</span>
        </span>
      }
      description={props.aggregation.description || '聚合多个自建 MCP，统一暴露一个端点。'}
      back={{
        to: props.backTo,
        label: '返回聚合',
        onClick: (event) => {
          if (!shouldInterceptBackClick(event)) return;
          event.preventDefault();
          back.go();
        },
      }}
      actions={<AggregationHeaderActions {...props} />}
    />
  );
}

export function AggregationEndpointPanel({ aggregation }: { aggregation: McpAggregation }) {
  const status = aggregationStatus(aggregation);
  const error = errorText(aggregationError(aggregation), 400);
  const link = aggregationLink(aggregation);
  const warning = warningText(aggregation.warning);
  return (
    <SectionPanel
      title="端点"
      meta={
        <StatusChip
          tone={
            status.tone === 'ok'
              ? 'success'
              : status.tone === 'error'
                ? 'danger'
                : status.tone === 'warn'
                  ? 'warn'
                  : 'neutral'
          }
        >
          {status.label}
        </StatusChip>
      }
      className="mb-3"
    >
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge tone="neutral" className="font-mono">
            POST
          </Badge>
          <code className="min-w-0 break-all font-mono text-meta text-text">
            {publicEndpoint(aggregation) || '对外地址未配置'}
          </code>
          <CopyButton
            value={link.display}
            label="复制聚合地址"
            size="sm"
            disabled={!link.copyable}
            title={link.copyable ? '复制聚合地址' : link.reason}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
          <span className="font-mono">{aggregation.path}</span>
          <span>最近检查 {checkTimeLabel(aggregation.health?.lastCheckAt)}</span>
          <span className="font-mono">工具名格式 &lt;成员slug&gt;__&lt;工具名&gt;</span>
        </div>
        {warning ? <p className="text-meta text-warn">{warning}</p> : null}
        {error ? (
          <p className="break-all rounded-sm border border-danger/30 bg-danger-soft/50 px-2 py-1.5 text-meta text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </SectionPanel>
  );
}

function statTone(tone: 'ok' | 'warn' | 'error' | 'idle') {
  if (tone === 'ok') return 'success' as const;
  if (tone === 'warn') return 'warn' as const;
  if (tone === 'error') return 'danger' as const;
  return 'default' as const;
}

export function AggregationStatsPanel({
  aggregation,
  members,
}: {
  aggregation: McpAggregation;
  members: AggregationMember[];
}) {
  const toolCount = members.reduce((total, member) => total + Number(member.toolCount || 0), 0);
  const status = aggregationStatus(aggregation);
  return (
    <StatStrip
      className="mb-6"
      ariaLabel="MCP 聚合摘要"
      items={[
        {
          key: 'mcp-members',
          label: 'MCP 成员',
          icon: Users,
          value: formatNumber(members.length),
          hint: `启用 ${formatNumber(aggregation.enabledServerCount)} 个`,
        },
        {
          key: 'mcp-tools',
          label: '工具',
          icon: Wrench,
          value: formatNumber(toolCount),
          hint: '来自成员缓存',
        },
        {
          key: 'mcp-tokens',
          label: 'Token',
          icon: KeyRound,
          value: formatNumber(aggregation.activeTokenCount),
          hint: `总计 ${formatNumber(aggregation.tokenCount)}`,
        },
        {
          key: 'mcp-health',
          label: '健康',
          icon: HeartPulse,
          value: status.label,
          tone: statTone(status.tone),
          hint: checkTimeLabel(aggregation.health?.lastCheckAt),
        },
      ]}
    />
  );
}
