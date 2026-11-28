/*
 * AI 聚合卡片内容（02-ui §3.4）：仍由 aggregate-card.tsx 使用共享 CardShell，
 * 本文件只负责内容槽位、健康条与 AI 专属操作，不新造卡壳。
 * 健康为静态判定（资源/行启用 + 有可用密钥 + 目标可唯一定位），不伪造运行时冷却。
 */
import { KeyRound, Pencil, Trash2, Waypoints } from 'lucide-react';
import type { Aggregate, Resource } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusChip } from '@/components/common/status-chip';
import { IconPod } from '@/components/common/icon-pod';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import {
  CardActions,
  CardDesc,
  CardHead,
  CardMeta,
  CardPath,
  CardTitle,
} from '@/components/common/card-frame';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { aggregateUrl, withToken, type AggregateResourcesState } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import {
  aiAggregateSummary,
  aiHealthText,
  aiModeLabel,
  createAiTargets,
  resolveAiTargets,
} from './ai-aggregate-model';

export interface AiCardSummary {
  targets: number;
  /** null = 资源未就绪，展示 —。 */
  names: number | null;
  healthy: number | null;
  ready: boolean;
  mode: string;
  reason: string;
}

export interface AiCardContentProps {
  aggregate: Aggregate;
  resources?: Resource[] | null;
  resourcesState?: AggregateResourcesState;
  onAccess: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onEdit: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  toggling?: boolean;
}

function resourcesReady(resources?: Resource[] | null, state?: AggregateResourcesState): boolean {
  if (state && (state.loading || state.error)) return false;
  return Boolean(resources);
}

export function aiCardSummary(
  aggregate: Aggregate,
  resources?: Resource[] | null,
  state?: AggregateResourcesState,
): AiCardSummary {
  const list = createAiTargets(aggregate.config);
  const ready = resourcesReady(resources, state);
  const reason = state?.error ? '模型资源加载失败' : '模型资源加载中';
  if (!ready) {
    return {
      targets: list.length,
      names: null,
      healthy: null,
      ready: false,
      mode: aiModeLabel(aggregate.config?.mode),
      reason,
    };
  }
  const summary = aiAggregateSummary(resolveAiTargets(list, resources));
  return {
    targets: list.length,
    names: summary.names,
    healthy: summary.healthy,
    ready: true,
    mode: aiModeLabel(aggregate.config?.mode),
    reason: '',
  };
}

function aiCardHealthText(summary: AiCardSummary): string {
  if (!summary.ready || summary.healthy === null) return '—';
  return aiHealthText({ targets: summary.targets, healthy: summary.healthy });
}

interface AiCardStatus {
  tone: 'success' | 'warn' | 'danger' | 'neutral';
  label: string;
  note: string;
  noteTone: string;
}

function aiCardStatus(aggregate: Aggregate, summary: AiCardSummary): AiCardStatus {
  if (!aggregate.enabled) {
    return { tone: 'neutral', label: '已停用', note: '链接不可用', noteTone: 'text-muted' };
  }
  if (summary.ready && summary.targets === 0) {
    return { tone: 'warn', label: '已发布', note: '无可用目标', noteTone: 'text-warn' };
  }
  if (summary.ready && summary.healthy === 0) {
    return { tone: 'danger', label: '已发布', note: '无可用目标', noteTone: 'text-danger' };
  }
  if (summary.ready && summary.healthy !== null && summary.healthy < summary.targets) {
    return { tone: 'warn', label: '已发布', note: '', noteTone: '' };
  }
  return { tone: 'success', label: '已发布', note: '', noteTone: '' };
}

function descriptionText(summary: AiCardSummary): string {
  const names = summary.ready ? `${summary.names} 个对外名` : '对外名 —';
  return `${summary.targets} 个目标 · ${names} · ${summary.mode} · 健康 ${aiCardHealthText(summary)}`;
}

function descriptionTitle(summary: AiCardSummary): string {
  const base = descriptionText(summary);
  return summary.ready ? base : `${base} · ${summary.reason}`;
}

function AiHealthBar({ summary, id }: { summary: AiCardSummary; id: number }) {
  if (!summary.ready || summary.healthy === null || summary.targets === 0) return null;
  const filled = Math.max(0, Math.min(6, Math.round((summary.healthy / summary.targets) * 6)));
  return (
    <span
      aria-hidden
      data-testid={`ai-card-health-${id}`}
      className="inline-flex h-2 w-full max-w-[96px] shrink-0 gap-0.5 overflow-hidden rounded-full bg-surface-active"
    >
      {Array.from({ length: 6 }).map((_, index) => (
        <span
          key={index}
          className={`h-full flex-1 rounded-[2px] ${index < filled ? 'bg-success' : 'bg-transparent'}`}
        />
      ))}
    </span>
  );
}

function AiCardTags({ aggregate }: { aggregate: Aggregate }) {
  return (
    <>
      <TypeBadge code="ai" />
      {aggregateHasStoredToken(aggregate) ? (
        <Badge tone="success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
    </>
  );
}

function factValue(summary: AiCardSummary, value: number | null): string {
  return summary.ready && value !== null ? String(value) : '—';
}

/** 2×2 事实（02-ui §5.6）：模式/目标/对外名/健康；0 目标不显示健康条。 */
function AiCardFacts({ aggregate, summary }: { aggregate: Aggregate; summary: AiCardSummary }) {
  const health = aiCardHealthText(summary);
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-3" data-testid={`card-facts-${aggregate.id}`}>
      <div className="min-w-0">
        <dt className="truncate text-hint text-dim">模式</dt>
        <dd className="mt-0.5 truncate text-[14px] font-semibold text-text">{summary.mode}</dd>
      </div>
      <div className="min-w-0">
        <dt className="truncate text-hint text-dim">目标</dt>
        <dd className="mt-0.5 truncate font-mono text-[14px] font-semibold text-text">
          {summary.targets}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="truncate text-hint text-dim">对外名</dt>
        <dd className="mt-0.5 truncate font-mono text-[14px] font-semibold text-text">
          {factValue(summary, summary.names)}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="truncate text-hint text-dim">健康</dt>
        <dd className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[14px] font-semibold text-text">
          <span className="truncate">{health}</span>
          <AiHealthBar summary={summary} id={aggregate.id} />
        </dd>
      </div>
    </dl>
  );
}

function AiCardMeta({ aggregate, summary }: { aggregate: Aggregate; summary: AiCardSummary }) {
  const status = aiCardStatus(aggregate, summary);
  const updated = `更新于 ${formatRelative(aggregate.updatedAt)}`;
  const title = [status.label, status.note, updated].filter(Boolean).join(' · ');
  return (
    <CardMeta title={title}>
      <StatusChip tone={status.tone}>{status.label}</StatusChip>
      {status.note ? <span className={cn('shrink-0', status.noteTone)}>{status.note}</span> : null}
      <span className="truncate">{updated}</span>
    </CardMeta>
  );
}

function useAiCardCopy(aggregate: Aggregate) {
  const key = aggregateSecretKey(aggregate.id);
  return useProtectedCopy({
    objectKey: key,
    getToken: () => secretVault.get(key),
    refresh: async () => {
      await api.aggregate(aggregate.id);
    },
    buildUrl: (token) => withToken(aggregateUrl(aggregate.publicPath), token),
    hasToken: aggregateHasStoredToken(aggregate),
  });
}

function AiCardLeftActions({
  aggregate,
  onAccess,
}: Pick<AiCardContentProps, 'aggregate' | 'onAccess'>) {
  const copy = useAiCardCopy(aggregate);
  return (
    <>
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel={aggregate.name}
        iconOnly
        hideReason
        variant="ghost"
        size="icon-sm"
        data-testid={`action-copy-${aggregate.id}`}
      />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`查看接入信息 ${aggregate.name}`}
        title="接入信息"
        onClick={() => onAccess(aggregate)}
        data-testid={`action-access-ai-${aggregate.id}`}
      >
        <Waypoints aria-hidden className="size-4" />
      </Button>
    </>
  );
}

function AiCardDangerActions({
  aggregate,
  onDelete,
  onEdit,
}: Pick<AiCardContentProps, 'aggregate' | 'onDelete' | 'onEdit'>) {
  return (
    <>
      <Button
        variant="danger-outline"
        size="icon-sm"
        aria-label={`删除聚合 ${aggregate.name}`}
        title={`删除聚合 ${aggregate.name}`}
        onClick={() => onDelete(aggregate)}
        data-testid={`action-delete-${aggregate.id}`}
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="max-lg:w-10 max-lg:px-0"
        aria-label={`编辑聚合 ${aggregate.name}`}
        title={`编辑聚合 ${aggregate.name}`}
        onClick={() => onEdit(aggregate)}
        data-testid={`action-edit-${aggregate.id}`}
      >
        <Pencil aria-hidden className="size-3.5" />
        <span className="max-lg:sr-only">编辑</span>
      </Button>
    </>
  );
}

export function AiCardContent({
  aggregate,
  resources,
  resourcesState,
  onAccess,
  onDelete,
  onEdit,
  onToggle,
  toggling,
}: AiCardContentProps) {
  const summary = aiCardSummary(aggregate, resources, resourcesState);
  return (
    <>
      <CardHead
        left={<AiCardTags aggregate={aggregate} />}
        right={
          <Switch
            hitArea="card"
            checked={aggregate.enabled}
            disabled={toggling}
            aria-label={`${aggregate.enabled ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
            onCheckedChange={(checked) => onToggle(aggregate, checked === true)}
          />
        }
      />
      <div className="flex min-w-0 items-start gap-3">
        <IconPod kind="ai" size={40} icon={Waypoints} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <CardTitle title={aggregate.name}>{aggregate.name}</CardTitle>
          <CardPath title={aggregate.publicPath || '暂无公开路径'}>
            {aggregate.publicPath || '暂无公开路径'}
          </CardPath>
        </div>
      </div>
      <CardDesc title={descriptionTitle(summary)}>{descriptionText(summary)}</CardDesc>
      <AiCardFacts aggregate={aggregate} summary={summary} />
      <AiCardMeta aggregate={aggregate} summary={summary} />
      <CardActions
        testId={`card-actions-${aggregate.id}`}
        left={<AiCardLeftActions aggregate={aggregate} onAccess={onAccess} />}
        right={<AiCardDangerActions aggregate={aggregate} onDelete={onDelete} onEdit={onEdit} />}
      />
    </>
  );
}
