import { Link } from 'react-router-dom';
import {
  Blocks,
  Copy,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Power,
  Radar,
  ScrollText,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusLamp } from '@/components/common/status-lamp';
import {
  ProtectedCopyButton,
  ProtectedCopyConfirm,
  ProtectedCopyReason,
} from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatRelative } from '@/lib/format';
import { aggregateMeta, aggregateUrl, ruleTypeText, withToken } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';

export interface AggregateCardProps {
  aggregate: Aggregate;
  /** 3 栅紧凑卡：编辑与「更多」主操作，其余操作收进菜单（02-ui §2.4）。 */
  compact?: boolean;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  toggling?: boolean;
}

function CardTags({ aggregate }: { aggregate: Aggregate }) {
  const title = ruleTypeText(aggregate);
  return (
    <>
      <TypeBadge code={aggregate.kind} />
      {title ? <span className="text-meta text-muted">{title}</span> : null}
      {aggregateHasStoredToken(aggregate) ? (
        <span className="inline-flex items-center gap-1 rounded-xs border border-success/40 bg-success-soft px-1.5 py-0.5 text-meta text-success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </span>
      ) : null}
      {!aggregate.enabled ? (
        <span className="rounded-xs border border-border-strong px-1.5 py-0.5 text-meta text-muted">
          未发布
        </span>
      ) : null}
    </>
  );
}

function aggregateStatus(aggregate: Aggregate): {
  status: 'ok' | 'warn' | 'idle';
  label: string;
} {
  if (!aggregate.enabled) return { status: 'idle', label: '链接不可用' };
  if (aggregate.cachedBytes) return { status: 'ok', label: '缓存正常' };
  return { status: 'warn', label: '暂无缓存' };
}

function CardHeading({ aggregate }: { aggregate: Aggregate }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <CardTags aggregate={aggregate} />
      </div>
      <h2 className="mt-1 truncate text-title-sm font-semibold text-text">{aggregate.name}</h2>
      <p className="mt-0.5 break-all font-mono text-meta text-muted">{aggregate.publicPath}</p>
    </div>
  );
}

function useCardCopy(aggregate: Aggregate) {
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

function CardActions({
  aggregate,
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
}: Omit<AggregateCardProps, 'onToggle' | 'toggling' | 'compact'>) {
  const copy = useCardCopy(aggregate);
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border-soft pt-3">
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        variant="secondary"
        size="sm"
      />
      <Button variant="ghost" size="sm" onClick={() => onWizard(aggregate)}>
        <Blocks aria-hidden className="size-3.5" />
        接入
      </Button>
      {aggregate.kind === 'profile' ? (
        <Button asChild variant="ghost" size="sm">
          <Link to={`/profile/${aggregate.id}`}>
            <Pencil aria-hidden className="size-3.5" />
            编辑器
          </Link>
        </Button>
      ) : null}
      {aggregate.kind === 'substore' ? (
        <Button variant="ghost" size="sm" onClick={() => onFormats(aggregate)}>
          <Copy aria-hidden className="size-3.5" />
          格式
        </Button>
      ) : null}
      {aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy' ? (
        <Button variant="ghost" size="sm" onClick={() => onFormats(aggregate)}>
          <ScrollText aria-hidden className="size-3.5" />
          规则格式
        </Button>
      ) : null}
      {aggregate.kind === 'tvbox' ? (
        <Button variant="ghost" size="sm" onClick={() => onTvboxCheck(aggregate)}>
          <Radar aria-hidden className="size-3.5" />
          体检
        </Button>
      ) : null}
      {aggregate.kind === 'ai' ? (
        <Button variant="ghost" size="sm" onClick={() => onAiInfo(aggregate)}>
          <Sparkles aria-hidden className="size-3.5" />
          网关信息
        </Button>
      ) : null}
      <Button
        variant="danger-outline"
        size="sm"
        aria-label={`删除聚合 ${aggregate.name}`}
        onClick={() => onDelete(aggregate)}
      >
        <Trash2 aria-hidden className="size-3.5" />
        删除
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="sm:ml-auto"
        onClick={() => onEdit(aggregate)}
      >
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
    </div>
  );
}

function AggregateKindMenuItems({
  aggregate,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
}: {
  aggregate: Aggregate;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
}) {
  return (
    <>
      <DropdownMenuItem onSelect={() => onWizard(aggregate)}>
        <Blocks aria-hidden className="size-3.5" />
        接入
      </DropdownMenuItem>
      {aggregate.kind === 'profile' ? (
        <DropdownMenuItem asChild>
          <Link to={`/profile/${aggregate.id}`}>
            <Pencil aria-hidden className="size-3.5" />
            编辑器
          </Link>
        </DropdownMenuItem>
      ) : null}
      {aggregate.kind === 'substore' ? (
        <DropdownMenuItem onSelect={() => onFormats(aggregate)}>
          <Copy aria-hidden className="size-3.5" />
          格式
        </DropdownMenuItem>
      ) : null}
      {aggregate.kind === 'rules' && aggregate.config?.ruleType === 'proxy' ? (
        <DropdownMenuItem onSelect={() => onFormats(aggregate)}>
          <ScrollText aria-hidden className="size-3.5" />
          规则格式
        </DropdownMenuItem>
      ) : null}
      {aggregate.kind === 'tvbox' ? (
        <DropdownMenuItem onSelect={() => onTvboxCheck(aggregate)}>
          <Radar aria-hidden className="size-3.5" />
          体检
        </DropdownMenuItem>
      ) : null}
      {aggregate.kind === 'ai' ? (
        <DropdownMenuItem onSelect={() => onAiInfo(aggregate)}>
          <Sparkles aria-hidden className="size-3.5" />
          网关信息
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function CompactCardMenu({
  aggregate,
  copy,
  toggling,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
}: {
  aggregate: Aggregate;
  copy: ReturnType<typeof useCardCopy>;
  toggling?: boolean;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`更多操作：${aggregate.name}`}
          data-testid={`action-more-aggregate-${aggregate.id}`}
        >
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={copy.disabled} onSelect={() => copy.requestCopy()}>
          <Copy aria-hidden className="size-3.5" />
          {copy.protectedMode ? '复制受保护链接' : '复制链接'}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={toggling}
          onSelect={() => onToggle(aggregate, !aggregate.enabled)}
        >
          <Power aria-hidden className="size-3.5" />
          {aggregate.enabled ? '停用聚合' : '启用聚合'}
        </DropdownMenuItem>
        <AggregateKindMenuItems
          aggregate={aggregate}
          onWizard={onWizard}
          onFormats={onFormats}
          onTvboxCheck={onTvboxCheck}
          onAiInfo={onAiInfo}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          aria-label={`删除聚合 ${aggregate.name}`}
          onSelect={() => onDelete(aggregate)}
        >
          <Trash2 aria-hidden className="size-3.5" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompactAggregateCard({
  aggregate,
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
  toggling,
}: AggregateCardProps) {
  const copy = useCardCopy(aggregate);
  const status = aggregateStatus(aggregate);
  const meta = aggregateMeta(aggregate).join(' · ');
  return (
    <article
      data-testid={`card-${aggregate.kind}-${aggregate.id}`}
      data-sd-spotlight=""
      className="sd-card-paper flex h-full min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3 shadow-panel hover:border-border-control"
      aria-label={`${aggregate.name} 聚合`}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <CardTags aggregate={aggregate} />
          </div>
          <h2 className="mt-1 truncate text-title-sm font-semibold text-text">{aggregate.name}</h2>
          <p className="mt-0.5 truncate text-meta text-muted" title={meta}>
            {meta}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => onEdit(aggregate)}>
            <Pencil aria-hidden className="size-3.5" />
            编辑
          </Button>
          <CompactCardMenu
            aggregate={aggregate}
            copy={copy}
            toggling={toggling}
            onWizard={onWizard}
            onFormats={onFormats}
            onTvboxCheck={onTvboxCheck}
            onAiInfo={onAiInfo}
            onDelete={onDelete}
            onToggle={onToggle}
          />
        </div>
      </div>
      <div className="mt-auto flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-border-soft pt-2 text-meta text-dim">
        <span className="min-w-0 flex-1 truncate font-mono text-muted">{aggregate.publicPath}</span>
        <span className="flex shrink-0 items-center gap-2">
          <StatusLamp status={status.status} label={status.label} />
          <span>更新于 {formatRelative(aggregate.updatedAt)}</span>
        </span>
      </div>
      {copy.disabledReason ? (
        <ProtectedCopyReason
          id={copy.reasonId}
          text={copy.disabledReason}
          tone={copy.reasonTone}
          onRetry={copy.error ? copy.retry : undefined}
        />
      ) : null}
      <ProtectedCopyConfirm
        open={copy.confirmOpen}
        onOpenChange={copy.setConfirmOpen}
        onConfirm={copy.confirmCopy}
      />
    </article>
  );
}

function StandardAggregateCard({
  aggregate,
  onEdit,
  onWizard,
  onFormats,
  onTvboxCheck,
  onAiInfo,
  onDelete,
  onToggle,
  toggling,
}: AggregateCardProps) {
  const status = aggregateStatus(aggregate);
  return (
    <article
      data-testid={`card-${aggregate.kind}-${aggregate.id}`}
      data-sd-spotlight=""
      className="sd-card-paper flex h-full min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4 shadow-panel hover:border-border-control"
      aria-label={`${aggregate.name} 聚合`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardHeading aggregate={aggregate} />
        <label className="flex min-h-10 items-center gap-2 text-meta text-muted">
          <Switch
            checked={aggregate.enabled}
            disabled={toggling}
            aria-label={aggregate.enabled ? '停用聚合' : '启用聚合'}
            onCheckedChange={(checked) => onToggle(aggregate, checked === true)}
          />
          {aggregate.enabled ? '已发布' : '已停用'}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
        {aggregateMeta(aggregate).map((item, index) => (
          <span key={`${item}-${index}`} className="inline-flex items-center gap-1">
            {index > 0 ? <span aria-hidden>·</span> : null}
            {item}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-dim">
        <span>更新于 {formatRelative(aggregate.updatedAt)}</span>
        <StatusLamp status={status.status} label={status.label} />
      </div>
      <CardActions
        aggregate={aggregate}
        onEdit={onEdit}
        onWizard={onWizard}
        onFormats={onFormats}
        onTvboxCheck={onTvboxCheck}
        onAiInfo={onAiInfo}
        onDelete={onDelete}
      />
    </article>
  );
}

export function AggregateCard({ compact = false, ...props }: AggregateCardProps) {
  return compact ? <CompactAggregateCard {...props} /> : <StandardAggregateCard {...props} />;
}
