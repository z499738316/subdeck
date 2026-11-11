import { Link } from 'react-router-dom';
import { Blocks, Copy, KeyRound, Pencil, Radar, ScrollText, Sparkles, Trash2 } from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { TypeBadge } from '@/components/common/type-badge';
import { StatusLamp } from '@/components/common/status-lamp';
import { ProtectedCopyButton } from '@/components/common/copy-button';
import { useProtectedCopy } from '@/components/common/use-protected-copy';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { formatRelative } from '@/lib/format';
import { aggregateMeta, aggregateUrl, ruleTypeText, withToken } from './aggregate-model';
import { aggregateHasStoredToken } from './aggregate-token';

export interface AggregateCardProps {
  aggregate: Aggregate;
  onEdit: (aggregate: Aggregate) => void;
  onWizard: (aggregate: Aggregate) => void;
  onFormats: (aggregate: Aggregate) => void;
  onTvboxCheck: (aggregate: Aggregate) => void;
  onAiInfo: (aggregate: Aggregate) => void;
  onDelete: (aggregate: Aggregate) => void;
  onToggle: (aggregate: Aggregate, enabled: boolean) => void;
  toggling?: boolean;
}

function CardHeading({ aggregate }: { aggregate: Aggregate }) {
  const title = ruleTypeText(aggregate);
  const protectedLink = aggregateHasStoredToken(aggregate);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <TypeBadge code={aggregate.kind} />
        {title ? <span className="text-meta text-muted">{title}</span> : null}
        {protectedLink ? (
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
}: Omit<AggregateCardProps, 'onToggle' | 'toggling'>) {
  const copy = useCardCopy(aggregate);
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-3">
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

export function AggregateCard({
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
  return (
    <article
      data-testid={`card-${aggregate.kind}-${aggregate.id}`}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-surface p-4 shadow-panel"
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
        <StatusLamp
          status={!aggregate.enabled ? 'idle' : aggregate.cachedBytes ? 'ok' : 'warn'}
          label={
            !aggregate.enabled ? '链接不可用' : aggregate.cachedBytes ? '缓存正常' : '暂无缓存'
          }
        />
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
