/*
 * AI 集群卡（列表页一张卡 = 一个上游连接）：复用 CardShell 固定槽位。
 * 信息层级：Key/启用 → 集群名 → base host → 类型分布 + 模型预览 → 模型数/端点/更新 → 操作。
 */
import { memo, type CSSProperties } from 'react';
import { BarChart3, Cpu, MoreHorizontal, Plus, Trash2, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { CardFacts } from '@/components/common/card-facts';
import { TypeBadge } from '@/components/common/type-badge';
import {
  CardActions,
  CardDescLines,
  CardHead,
  CardIconAction,
  CardIdentity,
  CardMeta,
  CardShell,
} from '@/components/common/card-frame';
import { useListBackState, type ListBackState } from '@/app/use-list-back-state';
import { ResourceCardGrid, ResourceCardSkeletons } from '@/components/common/resource-card-grid';
import { cardEntryStyle } from '@/components/common/card-entry';
import { LoadingState } from '@/components/common/loading-state';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ResourceSummary } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import { clusterBaseHost, clusterKeyStatus, clusterModelStats } from '@/lib/ai-cluster';
import { ttsNeedsProviderReconfig } from '../ai-model/tts-reconfig';
import { endpointUnionOfAi } from '@/lib/ai-models';
import { cn } from '@/lib/utils';
import type { ResourceCardHandlers } from '../list/resource-card';
import type { ResourceView } from '../list/constants';
import {
  CLUSTER_KEY_TONE,
  clusterKeyText,
  clusterMetaLine,
  clusterModelLine,
  clusterTypeChipData,
} from './ai-cluster-stats';

/** Key 状态 Badge：密钥已配置 / 未配置密钥 / 无需鉴权。 */
export function ClusterKeyBadge({ ai }: { ai: ResourceAi | null | undefined }) {
  const tone = CLUSTER_KEY_TONE[clusterKeyStatus(ai)];
  return (
    <StatusChip
      tone={tone === 'success' ? 'success' : tone === 'warn' ? 'warn' : 'neutral'}
      className="shrink-0"
    >
      {clusterKeyText(ai)}
    </StatusChip>
  );
}

/** 类型分布 chips：最多 max 个 +N；title 给全量（按集群计数，含停用模型）。 */
export function ClusterTypeChips({
  ai,
  max = 3,
}: {
  ai: ResourceAi | null | undefined;
  max?: number;
}) {
  const data = clusterTypeChipData(ai, max);
  if (!data.items.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden" title={data.title}>
      {data.items.map((item) => (
        <span
          key={item.type}
          className="inline-flex shrink-0 items-center gap-1 rounded-xs border border-border-soft bg-surface-raised px-1.5 text-meta text-text-soft"
        >
          {item.short}
          <span className="font-mono text-meta text-muted num">{item.count}</span>
        </span>
      ))}
      {data.more ? (
        <span className="shrink-0 font-mono text-meta text-muted">+{data.more}</span>
      ) : null}
    </span>
  );
}

function ClusterCardHead({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  const toggling = handlers.togglingId === resource.id;
  const needsReconfig = ttsNeedsProviderReconfig(resource.ai).needsReconfig;
  const enableLocked = needsReconfig && !resource.enabled;
  return (
    <CardHead
      left={
        <>
          <TypeBadge code="ai_model" label="AI 模型" className="shrink-0 overflow-hidden" />
          <ClusterKeyBadge ai={resource.ai} />
        </>
      }
      right={
        <Switch
          hitArea="card"
          checked={resource.enabled}
          disabled={toggling || enableLocked}
          title={enableLocked ? '需先配置 TTS 上游供应商，保存后再启用' : undefined}
          aria-busy={toggling || undefined}
          aria-label={
            enableLocked
              ? `启用模型 ${resource.name}（需先配置 TTS 上游供应商）`
              : `${resource.enabled ? '停用' : '启用'}模型 ${resource.name}`
          }
          onCheckedChange={() => {
            if (enableLocked) return;
            handlers.onToggle(resource);
          }}
          data-testid={`action-toggle-${resource.id}`}
        />
      }
    />
  );
}

function ClusterCardDesc({ resource, query }: { resource: ResourceSummary; query: string }) {
  const line = clusterModelLine(resource.ai, query);
  const chipsTitle = clusterTypeChipData(resource.ai).title;
  return (
    <CardDescLines title={[chipsTitle, line.title].filter(Boolean).join('\n')}>
      <span className="flex h-[20px] items-center">
        <ClusterTypeChips ai={resource.ai} />
      </span>
      <span className={cn('block truncate', line.tone === 'warn' && 'text-warn')}>{line.text}</span>
    </CardDescLines>
  );
}

function ClusterCardMeta({ resource }: { resource: ResourceSummary }) {
  const meta = clusterMetaLine(resource);
  const needsReconfig = ttsNeedsProviderReconfig(resource.ai).needsReconfig;
  return (
    <CardMeta title={meta.title}>
      <StatusChip tone={resource.enabled ? 'success' : 'neutral'}>
        {resource.enabled ? '启用' : '停用'}
      </StatusChip>
      {needsReconfig ? (
        <StatusChip tone="warn" className="shrink-0" title="打开模型编辑器配置 TTS 上游供应商">
          需重新配置 provider
        </StatusChip>
      ) : null}
      {meta.allDisabled ? <span className="shrink-0 text-warn">全部模型停用</span> : null}
      <span className="truncate">{meta.text}</span>
    </CardMeta>
  );
}

function ClusterFacts({ resource }: { resource: ResourceSummary }) {
  const stats = clusterModelStats(resource.ai);
  return (
    <CardFacts
      testId={`card-facts-${resource.id}`}
      items={[
        { label: '模型', value: String(stats.modelCount) },
        { label: '端点', value: String(endpointUnionOfAi(resource.ai).length) },
        { label: '对外名', value: String(stats.mappingCount) },
      ]}
    />
  );
}

function ClusterCardLeftActions({
  resource,
  handlers,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
}) {
  return (
    <>
      <CardIconAction
        label={`查看可用性 ${resource.name}`}
        hint="可用性"
        icon={BarChart3}
        onClick={() => handlers.onAvailability(resource)}
        testId={`action-availability-${resource.id}`}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`更多操作：${resource.name}`}
            title="更多"
            data-testid={`action-more-cluster-${resource.id}`}
          >
            <MoreHorizontal aria-hidden className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => handlers.onDuplicate(resource)}>
            <Plus aria-hidden className="size-3.5" />
            创建副本
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function ClusterCardRightActions({
  resource,
  handlers,
  backState,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
  backState: ListBackState;
}) {
  return (
    <>
      <CardIconAction
        danger
        label={`删除模型 ${resource.name}`}
        icon={Trash2}
        onClick={() => handlers.onDelete(resource)}
        testId={`action-delete-${resource.id}`}
      />
      <CardIconAction
        label={`管理模型 ${resource.name}`}
        icon={Wrench}
        to={`/r/${resource.id}`}
        state={backState}
        variant="secondary"
        testId={`action-manage-cluster-${resource.id}`}
      />
    </>
  );
}

function AiClusterCardInner({
  resource,
  handlers,
  query,
  style,
}: {
  resource: ResourceSummary;
  handlers: ResourceCardHandlers;
  query: string;
  style?: CSSProperties;
}) {
  const host = clusterBaseHost(resource.ai);
  const backState = useListBackState();
  return (
    <CardShell
      label={`${resource.name} AI 模型`}
      testId={`ai-cluster-card-${resource.id}`}
      kind={resource.kind}
      style={style}
      container
    >
      <ClusterCardHead resource={resource} handlers={handlers} />
      <CardIdentity
        icon={<IconPod kind="ai" size={40} icon={Cpu} />}
        title={resource.name}
        path={host}
      />
      <ClusterCardDesc resource={resource} query={query} />
      <ClusterFacts resource={resource} />
      <ClusterCardMeta resource={resource} />
      <CardActions
        testId={`card-actions-${resource.id}`}
        left={<ClusterCardLeftActions resource={resource} handlers={handlers} />}
        right={
          <ClusterCardRightActions resource={resource} handlers={handlers} backState={backState} />
        }
      />
    </CardShell>
  );
}

export function AiClustersGrid({
  clusters,
  handlers,
  query,
}: {
  clusters: ResourceSummary[];
  handlers: ResourceCardHandlers;
  query: string;
}) {
  return (
    <ResourceCardGrid testId="ai-clusters-grid">
      {clusters.map((resource, index) => (
        <AiClusterCard
          key={resource.id}
          resource={resource}
          handlers={handlers}
          query={query}
          style={cardEntryStyle(index)}
        />
      ))}
    </ResourceCardGrid>
  );
}

/** 加载态：卡片视图 6 个骨架；表格视图用表格骨架，二者都带 aria-busy。 */
export function AiClustersLoading({ view }: { view: ResourceView }) {
  if (view === 'table') {
    return (
      <div data-testid="state-loading">
        <LoadingState variant="table" rows={6} label="正在加载 AI 模型" />
      </div>
    );
  }
  return <ResourceCardSkeletons label="正在加载 AI 模型" />;
}

export const AiClusterCard = memo(AiClusterCardInner);
