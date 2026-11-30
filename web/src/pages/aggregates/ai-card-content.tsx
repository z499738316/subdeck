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
import { CardFacts } from '@/components/common/card-facts';
import {
  CardActions,
  CardDescLines,
  CardHead,
  CardIdentity,
  CardMeta,
} from '@/components/common/card-frame';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { aggregateUrl, withToken, type AggregateResourcesState } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';
import { effectiveEnabled, expiryBadgeView, ExpiryBadge } from './aggregate-expiry';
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
  /** 页面统一的到期时钟；缺省取渲染时刻。 */
  now?: number;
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

/** AI 卡状态行沿用其健康逻辑（AC-20：不因有效期改写健康派生）；到期只在第一行与开关表达。 */
function aiCardStatus(aggregate: Aggregate, summary: AiCardSummary): AiCardStatus {
  if (!aggregate.enabled) {
    return { tone: 'neutral', label: '停用', note: '链接不可用', noteTone: 'text-muted' };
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

/** 健康进度条 tone：全可用 success、部分可用 warn、全不可用 danger。 */
function aiHealthTone(summary: AiCardSummary): 'success' | 'warn' | 'danger' {
  if (summary.healthy === null) return 'warn';
  if (summary.targets > 0 && summary.healthy >= summary.targets) return 'success';
  return summary.healthy > 0 ? 'warn' : 'danger';
}

function aiCardDescription(aggregate: Aggregate): string {
  // Aggregate 类型暂无 description 字段（后端未下发时始终走兜底文案）。
  const raw = (aggregate as { description?: unknown }).description;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text || '暂无描述';
}

function AiCardTags({ aggregate, now }: { aggregate: Aggregate; now: number }) {
  const protectedToken = aggregateHasStoredToken(aggregate);
  const expiryVisible = expiryBadgeView(aggregate.expiresAt, aggregate.enabled, now) !== null;
  return (
    <>
      <TypeBadge
        code="ai"
        icon={expiryVisible && protectedToken ? KeyRound : undefined}
        iconLabel={expiryVisible && protectedToken ? '受保护' : undefined}
      />
      {expiryVisible ? (
        <ExpiryBadge
          id={aggregate.id}
          expiresAt={aggregate.expiresAt}
          enabled={aggregate.enabled}
          now={now}
        />
      ) : protectedToken ? (
        <Badge tone="success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
    </>
  );
}

/** 数据区（统一骨架 ④）：目标 / 对外名 / 健康，1 行 3 格；健康格底 2px 进度条。 */
function AiCardFacts({ aggregate, summary }: { aggregate: Aggregate; summary: AiCardSummary }) {
  const health = aiCardHealthText(summary);
  const progress =
    summary.ready && summary.healthy !== null && summary.targets > 0
      ? { value: summary.healthy / summary.targets, tone: aiHealthTone(summary) }
      : undefined;
  return (
    <CardFacts
      testId={`card-facts-${aggregate.id}`}
      items={[
        { label: '目标', value: String(summary.targets) },
        {
          label: '对外名',
          value: summary.ready && summary.names !== null ? String(summary.names) : '—',
        },
        { label: '健康', value: health, title: health, progress },
      ]}
    />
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
  now = Date.now(),
  onAccess,
  onDelete,
  onEdit,
  onToggle,
  toggling,
}: AiCardContentProps) {
  const summary = aiCardSummary(aggregate, resources, resourcesState);
  const description = aiCardDescription(aggregate);
  const descTitle = [description, summary.mode, summary.ready ? '' : summary.reason]
    .filter(Boolean)
    .join('\n');
  const checked = effectiveEnabled(aggregate.enabled, aggregate.expiresAt, now);
  return (
    <>
      <CardHead
        left={<AiCardTags aggregate={aggregate} now={now} />}
        right={
          <Switch
            hitArea="card"
            checked={checked}
            disabled={toggling}
            aria-label={`${checked ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
            onCheckedChange={(next) => onToggle(aggregate, next === true)}
          />
        }
      />
      <CardIdentity
        icon={<IconPod kind="ai" size={40} icon={Waypoints} />}
        title={aggregate.name}
        path={aggregate.publicPath || '暂无公开路径'}
        pathTitle={aggregate.publicPath || '暂无公开路径'}
      />
      <CardDescLines title={descTitle}>
        <span>{description}</span>
        <span>{summary.mode}</span>
      </CardDescLines>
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
