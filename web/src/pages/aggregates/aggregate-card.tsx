import { Link } from 'react-router-dom';
import { Blocks, Copy, KeyRound, Pencil, Radar, ScrollText, Sparkles, Trash2 } from 'lucide-react';
import type { Aggregate } from '@/lib/api-types';
import { api } from '@/lib/api';
import { aggregateSecretKey, secretVault } from '@/lib/secret-vault';
import { Badge } from '@/components/ui/badge';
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

/** 标签行顺序固定：类型 → 受保护 → 未发布 → 规则子类型（最窄屏被裁也不影响关键徽标）。 */
function CardTags({ aggregate }: { aggregate: Aggregate }) {
  const title = ruleTypeText(aggregate);
  return (
    <>
      <TypeBadge code={aggregate.kind} />
      {aggregateHasStoredToken(aggregate) ? (
        <Badge tone="success">
          <KeyRound aria-hidden className="size-3" />
          受保护
        </Badge>
      ) : null}
      {!aggregate.enabled ? <Badge tone="neutral">未发布</Badge> : null}
      {title ? <span className="text-meta text-muted">{title}</span> : null}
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
    <div className="min-w-0 flex-1">
      <div className="flex max-h-12 flex-wrap items-center gap-1.5 overflow-hidden">
        <CardTags aggregate={aggregate} />
      </div>
      <h2 className="mt-1.5 truncate text-title-sm font-semibold text-text" title={aggregate.name}>
        {aggregate.name}
      </h2>
      <p
        className="mt-0.5 truncate font-mono text-meta text-text-soft"
        title={aggregate.publicPath}
      >
        {aggregate.publicPath}
      </p>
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
    <div
      data-testid={`card-actions-${aggregate.id}`}
      className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-border-soft pt-3"
    >
      <ProtectedCopyButton
        copy={copy}
        protectedLabel="复制受保护链接"
        publicLabel="复制链接"
        objectLabel={`：${aggregate.name}`}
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
        className="md:ml-auto"
        onClick={() => onEdit(aggregate)}
      >
        <Pencil aria-hidden className="size-3.5" />
        编辑
      </Button>
    </div>
  );
}

/** 唯一标准卡：所有类型同一解剖、同内边距，操作区贴底，同排由网格拉伸等高。 */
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
  const status = aggregateStatus(aggregate);
  const meta = aggregateMeta(aggregate).join(' · ');
  return (
    <article
      data-testid={`card-${aggregate.kind}-${aggregate.id}`}
      data-sd-spotlight=""
      className="sd-card-paper sd-hover-line flex min-h-[180px] min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4 shadow-panel hover:border-border-control md:min-h-[200px]"
      aria-label={`${aggregate.name} 聚合`}
    >
      <div className="flex items-start justify-between gap-2">
        <CardHeading aggregate={aggregate} />
        <label className="flex min-h-10 shrink-0 items-center gap-2 text-meta text-muted">
          <Switch
            checked={aggregate.enabled}
            disabled={toggling}
            aria-label={`${aggregate.enabled ? '停用聚合' : '启用聚合'} ${aggregate.name}`}
            onCheckedChange={(checked) => onToggle(aggregate, checked === true)}
          />
          {aggregate.enabled ? '已发布' : '已停用'}
        </label>
      </div>
      <p className="line-clamp-2 text-meta text-muted" title={meta}>
        {meta}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-meta text-dim">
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
